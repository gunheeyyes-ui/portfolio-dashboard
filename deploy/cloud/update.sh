#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${DASHBOARD_APP_DIR:-/opt/portfolio-dashboard}"
BRANCH="${DASHBOARD_GIT_BRANCH:-main}"
HEALTH_URL="${DASHBOARD_HEALTH_URL:-http://127.0.0.1:5177/api/health}"
LOCK_FILE="${DASHBOARD_DEPLOY_LOCK:-/run/lock/portfolio-dashboard-update.lock}"
BACKUP_DIR="${DASHBOARD_BACKUP_DIR:-/var/backups/portfolio-dashboard}"
FAILED_SHA_FILE="${DASHBOARD_FAILED_SHA_FILE:-/var/lib/portfolio-dashboard/auto-deploy-failed-sha}"
GITHUB_REPOSITORY="${DASHBOARD_GITHUB_REPOSITORY:-gunheeyyes-ui/portfolio-dashboard}"
GITHUB_WORKFLOW_NAME="${DASHBOARD_GITHUB_WORKFLOW_NAME:-test}"
GITHUB_API_BASE="${DASHBOARD_GITHUB_API_BASE:-https://api.github.com}"
REQUIRE_GITHUB_CI="${DASHBOARD_REQUIRE_GITHUB_CI:-1}"
SERVICE_USER="${DASHBOARD_SERVICE_USER:-portfolio-dashboard}"
SERVICE_GROUP="${DASHBOARD_SERVICE_GROUP:-portfolio-dashboard}"
DATA_DIR="${DASHBOARD_DATA_DIR:-/var/lib/portfolio-dashboard}"

health_commit_matches() {
  local expected="$1"
  local payload actual
  if ! payload="$(curl -fsS --connect-timeout 3 --max-time 10 "$HEALTH_URL")"; then
    return 1
  fi
  if ! actual="$(printf '%s' "$payload" | node -e '
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => input += chunk);
    process.stdin.on("end", () => {
      try {
        const data = JSON.parse(input);
        process.stdout.write(String(data.startupGitCommit || ""));
      } catch {
        process.exitCode = 1;
      }
    });
  ')"; then
    return 1
  fi
  [ "$actual" = "$expected" ]
}

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run this updater as root (sudo)." >&2
  exit 1
fi

install -d -m 0755 "$(dirname "$LOCK_FILE")"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "Another portfolio-dashboard deployment is already running; skipping."
  exit 0
fi

cd "$APP_DIR"

if [ ! -d .git ]; then
  echo "$APP_DIR is not a git checkout. Run deploy/cloud/bootstrap-auto-deploy.sh once first." >&2
  exit 1
fi
if ! git remote get-url origin >/dev/null 2>&1; then
  echo "No origin remote is configured in $APP_DIR." >&2
  exit 1
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Tracked files in $APP_DIR have local modifications; refusing automatic deployment." >&2
  git status --short --untracked-files=no >&2
  exit 1
fi

previous="$(git rev-parse HEAD)"
git fetch --prune origin "$BRANCH"
target="$(git rev-parse "origin/$BRANCH")"

if [ "$previous" = "$target" ]; then
  rm -f "$FAILED_SHA_FILE"
  echo "Already up to date at $previous"
  exit 0
fi

if [ -f "$FAILED_SHA_FILE" ] && [ "$(cat "$FAILED_SHA_FILE" 2>/dev/null || true)" = "$target" ]; then
  echo "Skipping previously failed deployment $target; waiting for a newer main commit."
  exit 0
fi
# A newer target gets one fresh attempt.
rm -f "$FAILED_SHA_FILE"

if ! git merge-base --is-ancestor "$previous" "$target"; then
  echo "origin/$BRANCH is not a fast-forward from $previous; refusing automatic deployment." >&2
  exit 1
fi

# Production must not race ahead of GitHub CI. A direct push to main is still
# harmless to OCI until the exact target SHA has a successful push-triggered
# workflow named `test`. Missing/pending/failed API states are fail-closed by
# deferring deployment; the timer will check again later.
if [ "$REQUIRE_GITHUB_CI" != "0" ]; then
  ci_url="$GITHUB_API_BASE/repos/$GITHUB_REPOSITORY/actions/runs?head_sha=$target&event=push&per_page=20"
  if ! ci_payload="$(curl -fsSL --connect-timeout 5 --max-time 20 \
    -H "Accept: application/vnd.github+json" \
    -H "User-Agent: portfolio-dashboard-autodeploy" \
    "$ci_url")"; then
    echo "GitHub CI status unavailable for $target; deployment deferred."
    exit 0
  fi
  if ! ci_status="$(printf '%s' "$ci_payload" | node "$APP_DIR/deploy/cloud/github-ci-gate.mjs" "$target" "$GITHUB_WORKFLOW_NAME")"; then
    echo "GitHub CI status could not be parsed for $target; deployment deferred."
    exit 0
  fi
  if [ "$ci_status" != "SUCCESS" ]; then
    echo "GitHub CI is $ci_status for $target; deployment deferred until CI is green."
    exit 0
  fi
  echo "GitHub CI passed for $target"
fi

if [ -f "$APP_DIR/deploy/cloud/backup.sh" ]; then
  backup_path="$(bash "$APP_DIR/deploy/cloud/backup.sh" "$BACKUP_DIR")"
  echo "Persistent-data backup: $backup_path"
fi

# The running service starts its child processes from $APP_DIR, so code that has not
# passed the tests on this machine must not appear there: it could write to the
# production history. It is checked in a temporary worktree first.
CHECK_DIR="$(mktemp -d /var/tmp/portfolio-dashboard-check.XXXXXX)"
remove_check_dir() {
  cd "$APP_DIR"
  git worktree remove --force "$CHECK_DIR" >/dev/null 2>&1 || true
  rm -rf "$CHECK_DIR"
  git worktree prune || true
}
trap remove_check_dir EXIT

check_target() (
  cd "$CHECK_DIR" || exit 1
  for script in server.mjs cloud-dashboard-runtime.js deploy/cloud/oos-quality-cleanup.mjs \
    public/simulator.js public/simulator-strategy-candidates.js public/strategy-candidate-engine.js \
    public/simulation-category.js public/strategy-oos-registry.js public/strategy-validation.js; do
    if [ -f "$script" ] && ! node --check "$script"; then exit 1; fi
  done
  npm test
)

git worktree add --quiet --detach "$CHECK_DIR" "$target"
if ! check_target; then
  install -d -m 0755 "$(dirname "$FAILED_SHA_FILE")"
  printf '%s\n' "$target" > "$FAILED_SHA_FILE"
  echo "Checks failed for $target; $previous keeps running untouched." >&2
  exit 1
fi

rollback() {
  install -d -m 0755 "$(dirname "$FAILED_SHA_FILE")"
  printf '%s\n' "$target" > "$FAILED_SHA_FILE"
  echo "Deployment failed; rolling tracked code back to $previous" >&2
  git reset --hard "$previous" >/dev/null 2>&1 || true
  systemctl restart portfolio-dashboard || true
  for _ in $(seq 1 20); do
    if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
      echo "Rollback health check passed at $previous" >&2
      return
    fi
    sleep 1
  done
  echo "Rollback completed but health check is still failing." >&2
}

if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
  git checkout -q "$BRANCH"
else
  git checkout -q -b "$BRANCH" --track "origin/$BRANCH"
fi

git merge --ff-only "origin/$BRANCH"

# The 2026-09-15 refresh exposed a historical ordering bug where an incomplete
# market payload could be frozen into OOS before the cloud quality gate rejected
# the refresh. The new recorder guard prevents recurrence. This migration only
# removes that date when the persisted diagnostics themselves prove that one or
# both markets were below the same minimum-row threshold. It is idempotent and
# makes its own per-file backup in addition to the deployment backup above.
if [ -f deploy/cloud/oos-quality-cleanup.mjs ]; then
  if ! systemctl stop portfolio-dashboard; then
    rollback
    exit 1
  fi

  # Persistent runtime data must stay writable by the unprivileged service.
  # Older privileged cleanup runs could replace atomic files as root:root,
  # which later made the EOD OOS recorder fail with EACCES.
  if ! chown -R "$SERVICE_USER:$SERVICE_GROUP" "$DATA_DIR"; then
    rollback
    exit 1
  fi
  if ! runuser -u "$SERVICE_USER" -- env \
    DASHBOARD_DATA_DIR="$DATA_DIR" \
    OOS_QUARANTINE_DATE="${OOS_QUARANTINE_DATE:-2026-09-15}" \
    /usr/bin/node deploy/cloud/oos-quality-cleanup.mjs; then
    rollback
    exit 1
  fi
  if ! systemctl start portfolio-dashboard; then
    rollback
    exit 1
  fi
else
  systemctl restart portfolio-dashboard
fi

for _ in $(seq 1 30); do
  if health_commit_matches "$target"; then
    rm -f "$FAILED_SHA_FILE"
    echo "Updated $previous -> $(git rev-parse HEAD); running process confirmed $target"
    exit 0
  fi
  sleep 1
done

echo "Health endpoint did not confirm running commit $target." >&2

rollback
exit 1

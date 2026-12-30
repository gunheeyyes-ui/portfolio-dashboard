import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deploymentCiDecision } from "./deploy/cloud/github-ci-gate.mjs";

const SHA = "a".repeat(40);

function payload(run = {}) {
  return {
    workflow_runs: [{
      id: 1,
      name: "test",
      head_sha: SHA,
      status: "completed",
      conclusion: "success",
      run_attempt: 1,
      created_at: "2026-08-21T00:00:00Z",
      ...run
    }]
  };
}

test("OCI deploy gate only allows the exact successful main SHA", () => {
  assert.equal(deploymentCiDecision(payload(), { sha: SHA }).status, "SUCCESS");
  assert.equal(deploymentCiDecision(payload({ status: "in_progress", conclusion: null }), { sha: SHA }).status, "PENDING");
  assert.equal(deploymentCiDecision(payload({ conclusion: "failure" }), { sha: SHA }).status, "FAILED");
  assert.equal(deploymentCiDecision(payload({ head_sha: "b".repeat(40) }), { sha: SHA }).status, "MISSING");
  assert.equal(deploymentCiDecision({ workflow_runs: [] }, { sha: SHA }).status, "MISSING");
});

test("a newer rerun for the same SHA can recover a previous CI failure", () => {
  const data = {
    workflow_runs: [
      { id: 1, name: "test", head_sha: SHA, status: "completed", conclusion: "failure", run_attempt: 1, created_at: "2026-08-21T00:00:00Z" },
      { id: 2, name: "test", head_sha: SHA, status: "completed", conclusion: "success", run_attempt: 2, created_at: "2026-08-21T00:10:00Z" }
    ]
  };
  assert.equal(deploymentCiDecision(data, { sha: SHA }).status, "SUCCESS");
});

test("deployment source requires CI before backup/merge and confirms the running OCI commit", () => {
  const update = readFileSync(new URL("./deploy/cloud/update.sh", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const ci = update.indexOf("GitHub CI passed for $target");
  const backup = update.indexOf("Persistent-data backup:");
  const merge = update.indexOf('git merge --ff-only "origin/$BRANCH"');
  assert.ok(ci >= 0 && backup > ci && merge > backup);
  // The running service forks its workers from the live directory: tests come before the merge.
  const worktree = update.indexOf('git worktree add --quiet --detach "$CHECK_DIR" "$target"');
  const checked = update.indexOf("if ! check_target; then");
  assert.ok(worktree > backup && checked > worktree && merge > checked);
  assert.ok(update.lastIndexOf("npm test") < merge);
  assert.match(update, /rollback\(\)/);
  assert.match(update, /npm test/);
  assert.match(update, /deployment deferred until CI is green/);
  assert.match(update, /health_commit_matches "\$target"/);
  assert.match(update, /running process confirmed \$target/);
  assert.match(update, /chown -R "\$SERVICE_USER:\$SERVICE_GROUP" "\$DATA_DIR"/);
  assert.match(update, /runuser -u "\$SERVICE_USER" -- env/);
  // The health answer itself (startupGitCommit, strategyOos) is checked in server-routes.test.mjs.
  assert.match(update, /startupGitCommit/);
});

test("on weekdays a deploy waits while the market opens and while the close is worked out", () => {
  const script = readFileSync(new URL("./deploy/cloud/auto-update.sh", import.meta.url), "utf8");
  const waits = [...script.matchAll(/if \[ "\$dow" -le 5 \] && \[ "\$minute_of_day" -ge (\d+) \] && \[ "\$minute_of_day" -lt (\d+) \]; then\n  echo .+\n  exit 0\nfi/g)];
  assert.deepEqual(waits.map(([, from, to]) => [Number(from), Number(to)]), [[8 * 60 + 30, 11 * 60], [15 * 60 + 20, 16 * 60 + 30]]);
  assert.ok(script.lastIndexOf("exit 0") < script.indexOf("update.sh"));
});

test("a child killed for memory does not stop the web server", () => {
  const unit = readFileSync(new URL("./deploy/cloud/portfolio-dashboard.service", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(unit, /^OOMPolicy=continue$/m);
  assert.match(unit, /^Restart=always$/m);
});

test("backup source has bounded age retention while preserving a newest-count floor", () => {
  const backup = readFileSync(new URL("./deploy/cloud/backup.sh", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(backup, /DASHBOARD_BACKUP_RETENTION_DAYS:-30/);
  assert.match(backup, /DASHBOARD_BACKUP_MIN_KEEP:-30/);
  assert.match(backup, /i=MIN_KEEP/);
  assert.match(backup, /-mtime "\+\$RETENTION_DAYS"/);
});

test("CI syntax-checks every tracked script and keeps the workflow name the deploy gate looks for", () => {
  const workflow = readFileSync(new URL("./.github/workflows/test.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(workflow, /^name: test$/m);
  assert.match(workflow, /git ls-files -z '\*\.js' '\*\.mjs' \| xargs -0 -n 1 node --check/);
  assert.match(workflow, /git ls-files -z '\*\.sh' \| xargs -0 -n 1 bash -n/);
  assert.match(workflow, /run: npm test/);
});

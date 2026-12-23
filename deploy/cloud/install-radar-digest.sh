#!/usr/bin/env bash
# Installs the Telegram digest timer. Safe to run again after every change to the units.
#   sudo bash deploy/cloud/install-radar-digest.sh           install and enable
#   sudo bash deploy/cloud/install-radar-digest.sh --check   dry run of both messages, changes nothing
set -euo pipefail

APP_DIR="${DASHBOARD_APP_DIR:-/opt/portfolio-dashboard}"
BOT_USER=gunhee-bot
SENDER="$APP_DIR/notify/send-radar-digest.mjs"
ENV_FILE=/etc/radar-digest.env

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run with sudo." >&2
  exit 1
fi
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--check" ]; }; then
  echo "Usage: install-radar-digest.sh [--check]" >&2
  exit 2
fi

id "$BOT_USER" >/dev/null 2>&1 || { echo "User $BOT_USER does not exist." >&2; exit 1; }
[ -x /usr/bin/node ] || { echo "/usr/bin/node is missing." >&2; exit 1; }
runuser -u "$BOT_USER" -- test -r "$SENDER" || { echo "$BOT_USER cannot read $SENDER." >&2; exit 1; }

dry_run() {
  (
    if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
    cd "$APP_DIR"
    runuser -u "$BOT_USER" -- /usr/bin/node "$SENDER" --dry-run --slot "$1"
  )
}

if [ "${1:-}" = "--check" ]; then
  status=0
  for slot in morning close; do
    echo "== $slot"
    dry_run "$slot" || status=1
  done
  systemctl list-timers radar-digest.timer --all --no-pager || true
  exit "$status"
fi

for unit in radar-digest.service radar-digest.timer; do
  install -o root -g root -m 0644 "$APP_DIR/deploy/cloud/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable radar-digest.timer
# restart, not start: an already running timer keeps its old schedule otherwise.
systemctl restart radar-digest.timer
systemctl list-timers radar-digest.timer --no-pager

# The timer stays installed either way; without this a wrong login or an unreadable
# Telegram config would only show in the first message, or in none.
if ! dry_run close >/dev/null; then
  echo "WARNING: the test run failed (reason above). No digest will arrive until it is fixed." >&2
  echo "Check $ENV_FILE (dashboard login) and that $BOT_USER can read the Telegram config, then run --check." >&2
fi

echo "Installed. Preview without sending: sudo bash deploy/cloud/install-radar-digest.sh --check"

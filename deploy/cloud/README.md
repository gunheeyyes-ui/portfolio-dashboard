# Always-on private cloud deployment

## Architecture

- Code: `/opt/portfolio-dashboard`
- Persistent snapshot/tracker data: `/var/lib/portfolio-dashboard`
- Runtime cache: `/var/cache/portfolio-dashboard`
- Secrets: `/etc/portfolio-dashboard.env` (`0640`, root-owned)
- Service: `portfolio-dashboard.service`
- Access: Tailscale Serve to `127.0.0.1:5177`; never public port 5177

The browser reads the last-known-good snapshot immediately. A refresh runs in one background single-flight job. Intraday refreshes update current quote fields while retaining the last full ranking; the full EOD job runs from 15:50 KST (20 minutes after the close on a day that ends later). On closed days nothing is refreshed: `server/alerts/krx-calendar.mjs` lists them, and the answer the broker gives once each morning (`market-open-days.json` next to the snapshot) goes before the list. A failed refresh does not replace the saved snapshot. Quotes always come from KRX.

## OCI Always Free preparation

Use the OCI home region and select only a shape explicitly marked **Always Free eligible** in the current tenancy console. Capacity and eligibility vary by tenancy and region. Do not select a paid fallback. Current official references:

- <https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm>
- <https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm>

The app has no native npm dependencies and supports Node.js 20 on both ARM64 and x86_64. Create an Ubuntu or Oracle Linux VM, add an SSH key, and allow SSH only for bootstrap. Do not open port 5177.

## First install

Clone the private repository into `/opt/portfolio-dashboard`, check out `cloud-dashboard`, and run:

```bash
cd /opt/portfolio-dashboard
sudo bash deploy/cloud/install.sh
sudoedit /etc/portfolio-dashboard.env
sudo systemctl start portfolio-dashboard
sudo systemctl status portfolio-dashboard --no-pager
curl -fsS http://127.0.0.1:5177/api/health
```

The environment file must contain the KIS keys and account configuration. Never commit that file. The install script creates only empty placeholders.

## Private phone access

```bash
sudo tailscale up
sudo tailscale serve --bg http://127.0.0.1:5177
tailscale serve status
```

Complete the displayed browser authentication step, sign in to Tailscale on the phone, and open the private HTTPS URL. See `tailscale-notes.md`.

Opened this way, the holdings need no password. While `DASHBOARD_PASSWORD` is empty, `/api/snapshot` and `/api/simulation` answer this computer and the visitors `tailscale serve` names in `Tailscale-User-Login`; everyone else gets 403. Serve removes a name the visitor made up, and gives none to traffic through Funnel or from a tagged device. Someone this machine is shared with in Tailscale is named as well and sees the holdings. Keep `HOST=127.0.0.1` and put nothing else in front of the app: a proxy or TCP forward that lets a made-up name through, or adds no `X-Forwarded-For`, would open them to anyone.

To ask for a password as well, set `DASHBOARD_USERNAME` and `DASHBOARD_PASSWORD` in `/etc/portfolio-dashboard.env`, restart `portfolio-dashboard`, and put the same two into `/etc/radar-digest.env`; otherwise the Telegram digest is refused.

## Operations

```bash
sudo systemctl status portfolio-dashboard --no-pager
sudo journalctl -u portfolio-dashboard -n 200 --no-pager
curl -fsS http://127.0.0.1:5177/api/health
curl -fsS http://127.0.0.1:5177/api/refresh-status
curl -fsS -X POST http://127.0.0.1:5177/api/refresh
```

Structured journal events include `REFRESH_START`, `REFRESH_SUCCESS`, `REFRESH_FAIL`, `REFRESH_SKIPPED_LOCK`, `SNAPSHOT_LOADED`, and `SNAPSHOT_WRITTEN`. Logs and APIs do not include KIS keys or account numbers.

`OOMPolicy=continue` in the unit keeps the web server running when the kernel kills one of its child processes for memory. `update.sh` does not install unit files, so on a machine installed before this line existed add it once:

```bash
sudo mkdir -p /etc/systemd/system/portfolio-dashboard.service.d
printf '[Service]\nOOMPolicy=continue\n' | sudo tee /etc/systemd/system/portfolio-dashboard.service.d/oom.conf
sudo systemctl daemon-reload
sudo systemctl restart portfolio-dashboard
systemctl show portfolio-dashboard -p OOMPolicy   # OOMPolicy=continue
```

`EOD_RECORD_INCOMPLETE` means the close was refreshed but not recorded; the refresh runs again after 20 minutes, until 18:00.

The validation and paper-trading pages are served from precomputed files in `/var/cache/portfolio-dashboard/derived` (about 80 MB, briefly double while a new set replaces the old one; safe to delete). A child process rebuilds them after the history files change and after every code update that touches the calculation. `DERIVED_COMPUTED` logs its duration (`ms`) and memory (`peakRssMb`); until the first one after such an update, those pages wait for it. The Ranking V2 and strategy records are written by another short-lived child process, never at the same time. `MARKET_STATUS_SNAPSHOT` logs the halt and warning flags, collected right after the close has been recorded and then checked every 30 minutes.

## Telegram digest

`radar-digest.timer` runs `notify/send-radar-digest.mjs` at 09:30 and 16:10 KST, Monday to Friday, as the user `gunhee-bot`. It asks `GET /api/radar-digest?slot=morning|close` on this machine and posts the text to the Telegram chat.

- Both start with what the followed method does next (`plan` of `/api/today`), then list the ten stocks of the market it follows; a market at rest is only named.
- 09:30: the list of the previous close, in home page order, with this morning's prices.
- 16:10: the list confirmed by the 15:50 refresh. The sender waits for it until 16:50, and for the plan made from it until 16:40; on a day that ends at 16:30 until 17:30 and 17:20.
- Holidays and weekends: nothing. `server/alerts/krx-calendar.mjs` lists the KRX closed days through 2027; add the next year when KRX publishes it (December). A holiday declared later comes from the broker's answer; without that it is recognised from quotes that did not move and costs one short notice at 10:25.
- Radar not refreshed or not answering: one short warning (09:50 or 16:50) instead of the list. A refused dashboard login is reported at once.
- Telegram not reachable: the unit starts again every 5 minutes (at most 6 starts) while the time window (09:00-12:00, 15:50-20:00) is open.
- On a day that opens at 10:00 the morning message leaves after the first refresh with real trades.

```bash
sudo bash deploy/cloud/install-radar-digest.sh           # install or update the units
sudo bash deploy/cloud/install-radar-digest.sh --check   # preview both messages, sends nothing
sudo journalctl -u radar-digest -n 50 --no-pager
sudo systemctl disable --now radar-digest.timer          # stop the messages
```

`auto-update.sh` updates the code but not files in `/etc/systemd/system`: run the installer again after changing a unit.

The link at the end of the message is `RADAR_PUBLIC_URL` in `/etc/portfolio-dashboard.env` (the HTTPS address shown by `tailscale serve status`); without it the message has no radar link. Restart `portfolio-dashboard` after changing it.

Bot token and chat id are read at run time from `/opt/gunhee-stock-ai/config.json` (`telegram_token`, `telegram_chat_id`); nothing is copied. Optional settings go into `/etc/radar-digest.env` (root, `0600`): `DASHBOARD_USERNAME` and `DASHBOARD_PASSWORD` when the dashboard asks for a login, `RADAR_DIGEST_TELEGRAM_CONFIG` for another config path.

Each date and slot is sent once. The record is `/var/lib/radar-digest/<date>-<slot>.json`; it is written before the request, so a crash or a Telegram timeout can cost a message but cannot repeat one (`"status": "uncertain"`). To send again on purpose:

```bash
sudo systemd-run --pipe --wait -p User=gunhee-bot -p StateDirectory=radar-digest \
  -p EnvironmentFile=-/etc/radar-digest.env \
  /usr/bin/node /opt/portfolio-dashboard/notify/send-radar-digest.mjs --slot close --force
```

## Update and rollback

```bash
cd /opt/portfolio-dashboard
sudo DASHBOARD_GIT_BRANCH=cloud-dashboard bash deploy/cloud/update.sh
```

The updater checks out the new commit in a temporary worktree and runs syntax checks and tests there, because the running service loads its child processes from the live directory. If they fail, nothing changes. Otherwise it fast-forwards the live checkout, restarts the service, and checks the intended local health endpoint. If that fails, it restores the previous commit and restarts. For a manual rollback:

```bash
cd /opt/portfolio-dashboard
sudo git checkout --detach <known-good-commit>
sudo systemctl restart portfolio-dashboard
```

## Backup and restore

```bash
sudo bash deploy/cloud/backup.sh
sudo systemctl stop portfolio-dashboard
sudo tar -C /var/lib/portfolio-dashboard -xzf /var/backups/portfolio-dashboard/<backup>.tar.gz
sudo chown -R portfolio-dashboard:portfolio-dashboard /var/lib/portfolio-dashboard
sudo systemctl start portfolio-dashboard
```

Deployment updates never remove `/var/lib/portfolio-dashboard`. Back up `latest-snapshot.json`, `ranking-live-history.jsonl`, and the strategy OOS files (`strategy-oos-history.jsonl`, `strategy-oos-selections.jsonl`, `strategy-oos-state.json`) regularly. `backup.sh` includes the strategy OOS and simulator files automatically once they exist.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  configFromEnv, createRecordStore, parseArgs, readCredentials, run, scrub, splitMessage, toPlainText
} from "./notify/send-radar-digest.mjs";

const TOKEN = "123456789:TEST-token_abcdefghijklmnopqrstuv";
const CHAT = "-100987654321";
const MORNING = "2026-12-24T00:30:00Z";
const CLOSE = "2026-12-24T07:10:00Z";

const digestBody = (slot, over = {}) => ({
  schemaVersion: "radar-digest-v1", slot, signalDate: "2026-12-24", deliver: true, action: "SEND", reason: null,
  waitUntil: null, text: `<b>${slot}</b> A&amp;B <a href="https://stock.naver.com/domestic/stock/000001/price">종목</a>`, items: [], ...over
});
const waiting = (slot, over = {}) => digestBody(slot, {
  deliver: false, action: "WAIT", reason: "CLOSE_NOT_CONFIRMED", waitUntil: "16:50", text: "아직 확정 전", ...over
});

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); } };
}

// radar / telegram: (requestNumber, request) => { status, body } | "hang" | "drop"
async function setup(t, { radar, telegram = () => ({ body: { ok: true, result: { message_id: 7 } } }), now = CLOSE, config = {} }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "radar-digest-"));
  const sent = [];
  const asked = [];
  const reply = (res, answer, req) => {
    if (answer === "hang") return;
    if (answer === "drop") { req.socket.destroy(); return; }
    res.writeHead(answer.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.body));
  };
  const radarServer = await listen((req, res) => {
    asked.push({ url: req.url, authorization: req.headers.authorization });
    reply(res, radar(asked.length, req), req);
  });
  const telegramServer = await listen((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      sent.push({ url: req.url, ...JSON.parse(raw) });
      reply(res, telegram(sent.length, sent.at(-1)), req);
    });
  });
  const credentialsFile = path.join(dir, "bot.json");
  writeFileSync(credentialsFile, JSON.stringify({ telegram_token: TOKEN, telegram_chat_id: CHAT, other: 1 }));
  t.after(async () => {
    await Promise.all([radarServer.close(), telegramServer.close()]);
    rmSync(dir, { recursive: true, force: true });
  });
  const state = { ms: Date.parse(now), sleeps: [], logs: [], printed: [] };
  const stateDir = path.join(dir, "state");
  const options = {
    config: {
      ...configFromEnv({}), dashboardUrl: radarServer.url, telegramApi: telegramServer.url, credentialsFile, stateDir,
      fetchTimeoutMs: 20_000, telegramTimeoutMs: 20_000, ...config
    },
    clock: () => new Date(state.ms),
    sleep: async (ms) => { state.sleeps.push(ms); state.ms += ms; },
    log: (line) => state.logs.push(line),
    print: (line) => state.printed.push(line)
  };
  return {
    sent, asked, state, stateDir, credentialsFile, options,
    go: (argv = [], over = {}) => run({ argv, ...options, ...over }),
    record: (slot, date = "2026-12-24") => createRecordStore(stateDir).read(date, slot),
    assertNoSecrets: () => {
      const text = [...state.logs, ...state.printed].join("\n");
      assert.ok(!text.includes(TOKEN) && !text.includes(TOKEN.split(":")[1]) && !text.includes(CHAT), text);
    }
  };
}

test("sends the close digest once, as HTML, and records it", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }) });
  assert.equal((await env.go()).status, "sent");
  assert.equal(env.asked[0].url, "/api/radar-digest?slot=close");
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].url, `/bot${TOKEN}/sendMessage`);
  assert.equal(env.sent[0].chat_id, CHAT);
  assert.equal(env.sent[0].parse_mode, "HTML");
  assert.equal(env.sent[0].link_preview_options.is_disabled, true);
  assert.deepEqual([env.record("close").status, env.record("close").messageIds], ["sent", [7]]);

  assert.equal((await env.go()).status, "already-handled");
  assert.equal((await env.go(["--slot", "close"])).status, "already-handled");
  assert.equal(env.sent.length, 1);
  assert.equal(env.asked.length, 1, "a second run does not even ask the radar");
  assert.equal((await env.go(["--force"])).status, "sent");
  assert.equal(env.sent.length, 2);
  env.assertNoSecrets();
});

test("the slot follows the KST clock and each slot has its own record", async (t) => {
  const env = await setup(t, { now: MORNING, radar: (_, req) => ({ body: digestBody(req.url.endsWith("morning") ? "morning" : "close") }) });
  await env.go();
  env.state.ms = Date.parse(CLOSE);
  await env.go();
  assert.deepEqual(env.asked.map((item) => item.url.split("=")[1]), ["morning", "close"]);
  assert.equal(env.sent.length, 2);
});

test("two overlapping runs send one message", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }) });
  const results = await Promise.all([env.go(), env.go(), env.go()]);
  assert.deepEqual(results.map((item) => item.status).sort(), ["already-handled", "already-handled", "sent"]);
  assert.equal(env.sent.length, 1);
});

test("nothing is asked or sent on holidays, weekends and outside the window", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }) });
  for (const [now, status] of [
    ["2026-12-25T07:10:00Z", "closed"], ["2026-12-26T07:10:00Z", "closed"], ["2026-12-31T00:30:00Z", "closed"],
    ["2027-02-09T00:30:00Z", "closed"], ["2026-12-24T14:00:00Z", "outside-window"], ["2026-12-23T18:00:00Z", "outside-window"]
  ]) {
    env.state.ms = Date.parse(now);
    assert.equal((await env.go()).status, status, now);
  }
  assert.equal(env.asked.length + env.sent.length, 0);
});

test("waits for the confirmed close, then sends the digest", async (t) => {
  const env = await setup(t, { radar: (n) => ({ body: n < 4 ? waiting("close") : digestBody("close") }) });
  assert.deepEqual(await env.go(), { status: "sent", action: "SEND", reason: null });
  assert.equal(env.asked.length, 4);
  assert.deepEqual(env.state.sleeps, [30_000, 30_000, 30_000]);
  assert.equal(env.state.logs.filter((line) => line.startsWith("waiting")).length, 1, "the same state is logged once");
});

test("the wait is bounded and ends with one warning", async (t) => {
  const env = await setup(t, { radar: () => ({ body: waiting("close") }) });
  const result = await env.go();
  assert.deepEqual([result.status, result.action, result.reason], ["sent", "WARN", "CLOSE_NOT_CONFIRMED"]);
  assert.equal(new Date(env.state.ms).toISOString(), "2026-12-24T07:50:00.000Z");
  assert.deepEqual(env.sent.map((item) => item.text), ["아직 확정 전"]);
  assert.equal((await env.go()).status, "already-handled");
});

test("a WARN answer is sent at once and a SKIP answer is silent", async (t) => {
  const env = await setup(t, { radar: (n) => ({ body: digestBody("close", n === 1
    ? { deliver: false, action: "SKIP", reason: "MARKET_HOLIDAY:임시" }
    : { deliver: false, action: "WARN", reason: "NO_EOD_DATA_TODAY", text: "확인 필요" }) }) });
  assert.equal((await env.go()).status, "skipped");
  assert.equal(env.sent.length, 0);
  assert.equal((await env.go()).action, "WARN");
  assert.deepEqual([env.sent.length, env.state.sleeps.length], [1, 0]);
});

test("an unlisted holiday gives one notice for the whole day", async (t) => {
  const env = await setup(t, { now: MORNING, radar: (_, req) => ({ body: req.url.endsWith("morning")
    ? waiting("morning", { reason: "NO_TRADES_TODAY", waitUntil: "10:25", text: "휴장일로 보입니다" })
    : digestBody("close", { deliver: false, action: "WARN", reason: "NO_EOD_DATA_TODAY", text: "마감 시세 없음" }) }) });
  assert.equal((await env.go()).reason, "NO_TRADES_TODAY");
  assert.equal(new Date(env.state.ms).toISOString(), "2026-12-24T01:25:00.000Z");
  env.state.ms = Date.parse(CLOSE);
  assert.equal((await env.go()).status, "skipped");
  assert.equal(env.sent.length, 1);
});

test("a radar that is down, refuses or talks nonsense leads to one warning", async (t) => {
  for (const answer of [
    { status: 503, body: { error: "x" } }, { body: { hello: 1 } },
    { body: digestBody("morning") }, { body: digestBody("close", { deliver: false }) }, "drop"
  ]) {
    const env = await setup(t, { radar: () => answer, now: "2026-12-24T07:48:00Z" });
    assert.equal((await env.go()).reason, "RADAR_UNREACHABLE", JSON.stringify(answer));
    assert.equal(env.sent.length, 1);
    assert.match(env.sent[0].text, /12\/24\(목\) 마감[^]*레이더 서버가 응답하지 않아/);
  }
});

test("a start after the time limit gives a restarting radar two minutes", async (t) => {
  const env = await setup(t, { now: "2026-12-24T07:55:00Z", radar: (n) => (n < 4 ? "drop" : { body: digestBody("close") }) });
  assert.equal((await env.go()).action, "SEND");
  const down = await setup(t, { now: "2026-12-24T07:55:00Z", radar: () => "drop" });
  assert.equal((await down.go()).reason, "RADAR_UNREACHABLE");
  assert.equal(down.sent.length, 1);
});

test("a refused login is reported at once and by its own name", async (t) => {
  const env = await setup(t, { radar: () => ({ status: 401, body: {} }) });
  assert.equal((await env.go()).reason, "RADAR_LOGIN_FAILED");
  assert.deepEqual([env.asked.length, env.state.sleeps.length, env.sent.length], [1, 0, 1]);
  assert.match(env.sent[0].text, /레이더 로그인에 실패해/);
  assert.equal(configFromEnv({ DASHBOARD_PASSWORD: "pw" }).username, "gunhee", "the server's default");
});

test("a radar that recovers during the wait is used", async (t) => {
  const env = await setup(t, { now: MORNING, radar: (n) => (n < 3 ? { status: 502, body: {} } : { body: digestBody("morning") }) });
  assert.equal((await env.go()).action, "SEND");
});

test("Basic auth is sent only when a password is set", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }), config: { username: "me", password: "pw" } });
  await env.go(["--dry-run"]);
  assert.equal(env.asked[0].authorization, `Basic ${Buffer.from("me:pw").toString("base64")}`);
  await env.go(["--dry-run"], { config: { ...env.options.config, password: "" } });
  assert.equal(env.asked[1].authorization, undefined);
});

test("--dry-run prints, sends nothing and leaves no record", async (t) => {
  const env = await setup(t, { now: "2026-12-26T03:00:00Z", radar: () => ({ body: waiting("morning", { previewText: "<b>미리보기</b>" }) }) });
  assert.equal((await env.go(["--dry-run", "--slot=morning"])).status, "dry-run");
  assert.equal(env.sent.length, 0);
  assert.equal(existsSync(env.stateDir), false);
  assert.match(env.state.printed.join("\n"), /action=WAIT reason=CLOSE_NOT_CONFIRMED telegram config=ok\n아직 확정 전\n[^]*미리보기/);
  env.assertNoSecrets();
});

test("429 honours retry_after, 5xx is retried", async (t) => {
  const env = await setup(t, {
    radar: () => ({ body: digestBody("close") }),
    telegram: (n) => [
      { status: 429, body: { ok: false, description: "Too Many Requests", parameters: { retry_after: 17 } } },
      { status: 502, body: { ok: false, description: "Bad Gateway" } },
      { body: { ok: true, result: { message_id: 9 } } }
    ][n - 1]
  });
  assert.equal((await env.go()).status, "sent");
  assert.equal(env.state.sleeps[0], 18_000);
  assert.equal(env.sent.length, 3);
  assert.deepEqual(env.record("close").messageIds, [9]);
});

test("a definite failure is reported and can be sent later", async (t) => {
  let broken = true;
  const env = await setup(t, {
    radar: () => ({ body: digestBody("close") }),
    telegram: () => (broken ? { status: 500, body: { description: "oops" } } : { body: { ok: true, result: { message_id: 1 } } })
  });
  await assert.rejects(env.go(), /failed after 6 attempts/);
  assert.equal(env.sent.length, 6);
  assert.equal(env.record("close"), null);
  broken = false;
  assert.equal((await env.go()).status, "sent");
  broken = true;
  await assert.rejects(env.go(["--force"]), /failed after/);
  assert.equal(env.record("close").status, "sent", "a failed --force keeps the earlier record");
});

test("a refused message stops at once; an absurd retry_after is not waited for", async (t) => {
  for (const [answer, pattern] of [
    [{ status: 400, body: { description: "Bad Request: chat not found" } }, /chat not found/],
    [{ status: 401, body: { description: "Unauthorized" } }, /Unauthorized/],
    [{ status: 429, body: { parameters: { retry_after: 90_000 } } }, /wait too long/]
  ]) {
    const env = await setup(t, { radar: () => ({ body: digestBody("close") }), telegram: () => answer });
    await assert.rejects(env.go(), pattern);
    assert.equal(env.sent.length, 1);
  }
});

test("rejected HTML is sent again as plain text", async (t) => {
  const env = await setup(t, {
    radar: () => ({ body: digestBody("close") }),
    telegram: (n) => (n === 1 ? { status: 400, body: { description: "Bad Request: can't parse entities: ..." } } : { body: { ok: true, result: { message_id: 3 } } })
  });
  assert.equal((await env.go()).status, "sent");
  assert.equal(env.sent[1].parse_mode, undefined);
  assert.equal(env.sent[1].text, "close A&B 종목");
});

test("no answer after the request left: never sent twice", async (t) => {
  for (const answer of ["hang", "drop"]) {
    const env = await setup(t, { radar: () => ({ body: digestBody("close") }), telegram: () => answer, config: { telegramTimeoutMs: 2_000 } });
    await assert.rejects(env.go(), (error) => /may have arrived/.test(error.message) && !error.message.includes(TOKEN));
    assert.equal(env.record("close").status, "uncertain");
    assert.equal((await env.go()).status, "already-handled");
    assert.equal(env.sent.length, 1, answer);
  }
});

test("a run killed while sending is not repeated after a restart", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }) });
  createRecordStore(env.stateDir).claim("2026-12-24", "close", { status: "sending" });
  assert.equal((await env.go()).status, "already-handled");
  writeFileSync(path.join(env.stateDir, "2026-12-24-close.json"), "{broken");
  assert.equal((await env.go()).status, "already-handled");
  assert.equal(env.sent.length, 0);
});

test("a connection that was never made is retried", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }) });
  const closed = await listen(() => {});
  await closed.close();
  await assert.rejects(env.go([], { config: { ...env.options.config, telegramApi: closed.url } }), /failed after 6 attempts/);
  assert.equal(env.record("close"), null);
  env.assertNoSecrets();
  assert.equal((await env.go()).status, "sent");
});

test("an oversized text is split between lines and never repeated from the start", async (t) => {
  const text = Array.from({ length: 300 }, (_, i) => `<b>줄 ${i}</b> ${"가".repeat(20)}`).join("\n");
  const parts = splitMessage(text);
  assert.ok(parts.length > 1 && parts.every((part) => part.length <= 4096));
  assert.equal(parts.join("\n"), text);
  assert.ok(splitMessage("x".repeat(9000)).every((part) => part.length <= 4096));

  const env = await setup(t, { radar: () => ({ body: digestBody("close", { text }) }), telegram: (n) => (n === 1 ? { body: { ok: true, result: { message_id: 1 } } } : { status: 403, body: {} }) });
  await assert.rejects(env.go(), /not be sent again/);
  assert.equal(env.record("close").status, "uncertain");
});

test("old records are removed, recent ones stay", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }) });
  const store = createRecordStore(env.stateDir);
  store.claim("2026-09-01", "close", { status: "sent" });
  store.claim("2026-12-23", "close", { status: "sent" });
  await env.go();
  assert.deepEqual(readdirSync(env.stateDir).sort(), ["2026-12-23-close.json", "2026-12-24-close.json"]);
});

test("a broken Telegram config fails before the wait and does not quote the file", async (t) => {
  const env = await setup(t, { radar: () => ({ body: waiting("close") }) });
  writeFileSync(env.credentialsFile, `{"telegram_token": "${TOKEN}" oops`);
  await assert.rejects(env.go(), (error) => /unreadable/.test(error.message) && !error.message.includes("TEST-token"));
  assert.equal(env.asked.length, 0);
  writeFileSync(env.credentialsFile, JSON.stringify({ telegram_token: TOKEN }));
  assert.throws(() => readCredentials(env.credentialsFile), /missing/);
  assert.throws(() => readCredentials(path.join(env.stateDir, "none.json")), /ENOENT/);
});

test("helpers: scrub, plain text, arguments", () => {
  assert.equal(scrub(`POST https://api.telegram.org/bot${TOKEN}/sendMessage`), "POST https://api.telegram.org/bot***/sendMessage");
  assert.equal(scrub(`x ${encodeURIComponent(TOKEN)} ${CHAT}`, [TOKEN, CHAT]), "x *** ***");
  assert.equal(toPlainText('<i>a</i> &lt;b&gt; <a href="https://radar.example/?a=1&amp;b=2">레이더</a>'), "a <b> 레이더: https://radar.example/?a=1&b=2");
  assert.deepEqual(parseArgs(["--slot", "close", "--dry-run"]), { slot: "close", dryRun: true, force: false });
  assert.throws(() => parseArgs(["--slot", "noon"]));
  assert.throws(() => parseArgs(["--sned"]));
});

test("as a program: dry run works from env settings, a failure exits 1 without the token", async (t) => {
  const env = await setup(t, { radar: () => ({ body: digestBody("close") }) });
  const script = fileURLToPath(new URL("./notify/send-radar-digest.mjs", import.meta.url));
  const start = (extra) => new Promise((resolve) => {
    execFile(process.execPath, [script, "--dry-run", "--slot", "close"], {
      env: { ...process.env, RADAR_DIGEST_DASHBOARD_URL: env.options.config.dashboardUrl, RADAR_DIGEST_TELEGRAM_CONFIG: env.credentialsFile, ...extra }
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
  const good = await start({});
  assert.equal(good.code, 0, good.stderr);
  assert.match(good.stdout, /action=SEND[^]*close A&B 종목/);
  const bad = await start({ RADAR_DIGEST_DASHBOARD_URL: "http://127.0.0.1:9" });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /FAILED/);
  for (const text of [good.stdout, good.stderr, bad.stdout, bad.stderr]) assert.ok(!text.includes(TOKEN));
});

test("deployment units: KST weekdays only, no catch-up, hardened, no secrets", () => {
  const read = (name) => readFileSync(new URL(`./deploy/cloud/${name}`, import.meta.url), "utf8");
  const timer = read("radar-digest.timer");
  assert.deepEqual([...timer.matchAll(/^OnCalendar=(.*)$/gm)].map((match) => match[1].trim()), [
    "Mon..Fri *-*-* 09:30:00 Asia/Seoul", "Mon..Fri *-*-* 16:10:00 Asia/Seoul"
  ]);
  assert.match(timer, /^Persistent=false\r?$/m);
  const service = read("radar-digest.service");
  for (const line of ["User=gunhee-bot", "Type=oneshot", "StateDirectory=radar-digest", "NoNewPrivileges=true", "ProtectSystem=strict", "ProtectHome=true", "PrivateTmp=true", "MemoryMax=128M", "TimeoutStartSec=90min", "Restart=on-failure", "RestartSec=5min", "StartLimitIntervalSec=4h", "StartLimitBurst=6"]) {
    assert.match(service, new RegExp(`^${line}\\r?$`, "m"));
  }
  assert.doesNotMatch(service, /portfolio-dashboard\.env/, "the KIS keys are not for the bot user");
  const installer = read("install-radar-digest.sh");
  assert.doesNotMatch(installer, /\r/);
  assert.match(installer, /--dry-run/);
  assert.match(installer, /systemctl restart radar-digest\.timer[^]*if ! dry_run close[^]*WARNING[^]*echo "Installed/, "a broken login shows at installation");
  for (const text of [timer, service, installer]) assert.doesNotMatch(text, /\d{6,}:[A-Za-z0-9_-]{20,}/);
});

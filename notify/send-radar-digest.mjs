#!/usr/bin/env node
// Sends the stock radar digest to Telegram. Run by radar-digest.timer at 09:30 and 16:10 KST.
//
//   node notify/send-radar-digest.mjs [--slot morning|close] [--dry-run] [--force]
//
// --dry-run  ask the radar once, print the message, send and record nothing
// --force    ignore the "already sent" record and the time window (never the default)
//
// The bot token is part of the Bot API URL, so every string that can reach a log goes
// through scrub().
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { closedReason, kstDateTime } from "../server/alerts/krx-calendar.mjs";
import { defaultWaitUntil, digestWarning } from "../server/alerts/radar-digest.mjs";

const WINDOW = { morning: ["09:00", "12:00"], close: ["15:50", "20:00"] };
const TELEGRAM_LIMIT = 4096;
const KEEP_RECORD_DAYS = 60;
// A start after the time limit (systemd retry) may meet a radar that is just restarting.
const MIN_FAILED_POLLS = 5;
const ACTIONS = ["SEND", "WAIT", "WARN", "SKIP"];

export function configFromEnv(env = process.env) {
  return {
    dashboardUrl: (env.RADAR_DIGEST_DASHBOARD_URL || "http://127.0.0.1:5177").replace(/\/+$/, ""),
    username: env.DASHBOARD_USERNAME || "gunhee", // same default as the server (server/http.mjs)
    password: env.DASHBOARD_PASSWORD || "",
    credentialsFile: env.RADAR_DIGEST_TELEGRAM_CONFIG || "/opt/gunhee-stock-ai/config.json",
    telegramApi: (env.RADAR_DIGEST_TELEGRAM_API || "https://api.telegram.org").replace(/\/+$/, ""),
    stateDir: env.RADAR_DIGEST_STATE_DIR || env.STATE_DIRECTORY || "/var/lib/radar-digest",
    pollMs: 30_000,
    fetchTimeoutMs: 60_000,
    telegramTimeoutMs: 30_000,
    maxAttempts: 6,
    maxRetryAfterSeconds: 600
  };
}

export function readCredentials(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    // A JSON parse error message quotes the file content, which holds the token.
    throw new Error(`Telegram config unreadable: ${error?.code ?? "not valid JSON"} (${file})`);
  }
  const token = String(parsed?.telegram_token ?? "").trim();
  const chatId = String(parsed?.telegram_chat_id ?? "").trim();
  if (!token || !chatId) throw new Error(`telegram_token or telegram_chat_id is missing in ${file}`);
  return { token, chatId };
}

export function scrub(text, secrets = []) {
  let result = String(text ?? "");
  for (const secret of secrets) {
    if (!secret) continue;
    for (const form of new Set([secret, encodeURIComponent(secret)])) result = result.split(form).join("***");
  }
  return result.replace(/\d{6,}:[A-Za-z0-9_-]{20,}/g, "***");
}

function describe(error) {
  return [error?.message ?? String(error), error?.cause?.code ?? error?.cause?.message].filter(Boolean).join(": ");
}

// ---- text helpers -------------------------------------------------------------------

export function toPlainText(html) {
  return html
    .replace(/<a href="([^"]*)">(.*?)<\/a>/g, (_, url, label) => (url.includes("stock.naver.com") ? label : `${label}: ${url}`))
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

// Every tag in a digest opens and closes on the same line, so a cut between lines is safe.
export function splitMessage(text, limit = TELEGRAM_LIMIT) {
  if (text.length <= limit) return [text];
  const parts = [];
  let current = "";
  for (const line of text.split("\n")) {
    const piece = line.length > limit ? toPlainText(line).replace(/[<>&]/g, " ").slice(0, limit) : line;
    if (current && current.length + 1 + piece.length > limit) {
      parts.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

// ---- once-only record: one file per date+slot ---------------------------------------

export function createRecordStore(stateDir) {
  const fileFor = (date, slot) => path.join(stateDir, `${date}-${slot}.json`);
  return {
    read(date, slot) {
      try {
        return JSON.parse(readFileSync(fileFor(date, slot), "utf8"));
      } catch (error) {
        // An existing but damaged record still means "someone was here": never send again.
        return error?.code === "ENOENT" ? null : { status: "unreadable" };
      }
    },
    // Exclusive create, so two overlapping runs cannot both send.
    claim(date, slot, record, { overwrite = false } = {}) {
      mkdirSync(stateDir, { recursive: true });
      try {
        writeFileSync(fileFor(date, slot), JSON.stringify(record), { flag: overwrite ? "w" : "wx", mode: 0o600 });
        return true;
      } catch (error) {
        if (error?.code === "EEXIST") return false;
        throw error;
      }
    },
    update(date, slot, record) {
      const temp = `${fileFor(date, slot)}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
      renameSync(temp, fileFor(date, slot));
    },
    release(date, slot) {
      unlinkSync(fileFor(date, slot));
    },
    prune(today) {
      const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_RECORD_DAYS * 86_400_000).toISOString().slice(0, 10);
      for (const name of readdirSync(stateDir)) {
        if (/^\d{4}-\d{2}-\d{2}-(morning|close)\.json/.test(name) && name.slice(0, 10) < oldest) unlinkSync(path.join(stateDir, name));
      }
    }
  };
}

// ---- radar ---------------------------------------------------------------------------

async function fetchDigest({ config, slot }) {
  const headers = { accept: "application/json" };
  if (config.password) {
    headers.authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;
  }
  const response = await fetch(`${config.dashboardUrl}/api/radar-digest?slot=${slot}`, {
    headers, signal: AbortSignal.timeout(config.fetchTimeoutMs)
  });
  if (!response.ok) throw Object.assign(new Error(`radar answered HTTP ${response.status}`), { status: response.status });
  const digest = await response.json();
  if (digest?.slot !== slot || typeof digest.text !== "string" || !digest.text.trim()
    || !ACTIONS.includes(digest.action) || (digest.action === "SEND") !== (digest.deliver === true)) {
    throw new Error("radar answered with an unknown digest format");
  }
  return digest;
}

// ---- Telegram ------------------------------------------------------------------------

// Errors raised before a connection exists: the message cannot have been accepted.
const NOT_CONNECTED = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"
]);

export class DeliveryError extends Error {
  constructor(message, { uncertain = false } = {}) {
    super(message);
    this.uncertain = uncertain;
  }
}

async function sendPart({ config, credentials, html, sleep, log }) {
  const url = `${config.telegramApi}/bot${credentials.token}/sendMessage`;
  let plain = false;
  let lastProblem = "";
  for (let attempt = 1; attempt <= config.maxAttempts; attempt += 1) {
    let response;
    let body;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: credentials.chatId,
          text: plain ? toPlainText(html) : html,
          ...(plain ? {} : { parse_mode: "HTML" }),
          link_preview_options: { is_disabled: true }
        }),
        signal: AbortSignal.timeout(config.telegramTimeoutMs)
      });
      body = await response.json().catch(() => null);
    } catch (error) {
      lastProblem = scrub(describe(error), [credentials.token]);
      const causes = [error?.cause, ...(error?.cause?.errors ?? [])];
      if (!causes.some((cause) => NOT_CONNECTED.has(cause?.code) || cause?.syscall === "connect")) {
        // The request left this machine and no answer came back. One missing digest is
        // better than the same digest twice, so this is not retried.
        throw new DeliveryError(`no answer from Telegram (${lastProblem})`, { uncertain: true });
      }
      log(`Telegram unreachable, attempt ${attempt}/${config.maxAttempts}: ${lastProblem}`);
      if (attempt < config.maxAttempts) await sleep(Math.min(60_000, 2_000 * 2 ** attempt));
      continue;
    }

    if (response.ok) return { messageId: body?.result?.message_id ?? null, plain };
    const description = scrub(body?.description ?? "", [credentials.token, credentials.chatId]).slice(0, 200);
    lastProblem = `HTTP ${response.status} ${description}`.trim();
    if (response.status === 429) {
      const seconds = Number(body?.parameters?.retry_after ?? response.headers.get("retry-after") ?? 5);
      if (!(seconds <= config.maxRetryAfterSeconds)) throw new DeliveryError(`Telegram asks to wait too long (${seconds}s)`);
      log(`Telegram rate limit, waiting ${seconds}s`);
      if (attempt < config.maxAttempts) await sleep((Math.max(0, seconds) + 1) * 1000);
    } else if (response.status >= 500) {
      log(`Telegram ${lastProblem}, attempt ${attempt}/${config.maxAttempts}`);
      if (attempt < config.maxAttempts) await sleep(Math.min(60_000, 2_000 * 2 ** attempt));
    } else if (response.status === 400 && !plain && /pars|entit|tag/i.test(description)) {
      log(`Telegram rejected the HTML, sending plain text: ${description}`);
      plain = true;
    } else {
      throw new DeliveryError(`Telegram refused the message: ${lastProblem}`);
    }
  }
  throw new DeliveryError(`Telegram delivery failed after ${config.maxAttempts} attempts: ${lastProblem}`);
}

async function deliver({ config, credentials, text, sleep, log }) {
  const messageIds = [];
  for (const html of splitMessage(text)) {
    try {
      messageIds.push((await sendPart({ config, credentials, html, sleep, log })).messageId);
    } catch (error) {
      // Part of it is already in the chat, so a retry from the start would repeat it.
      if (messageIds.length) error.uncertain = true;
      throw error;
    }
  }
  return messageIds;
}

// ---- run -----------------------------------------------------------------------------

export function parseArgs(argv) {
  const options = { slot: null, dryRun: false, force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--force") options.force = true;
    else if (arg === "--slot") options.slot = argv[i += 1];
    else if (arg.startsWith("--slot=")) options.slot = arg.slice(7);
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (options.slot !== null && !WINDOW[options.slot]) throw new Error("--slot must be morning or close");
  return options;
}

async function waitForDigest({ config, slot, today, clock, sleep, log }) {
  const warning = (reason, message) => ({ slot, action: "WARN", reason, items: [], text: digestWarning({ slot, today, message }) });
  let last = null;
  let noted = "";
  let failedPolls = 0;
  for (;;) {
    let note;
    try {
      last = await fetchDigest({ config, slot });
      if (last.action !== "WAIT") return last;
      note = `waiting: ${last.reason}`;
    } catch (error) {
      failedPolls += 1;
      note = `radar not usable: ${describe(error)}`;
      if (error.status === 401) {
        // Waiting does not fix a wrong or missing password.
        log(note);
        return warning("RADAR_LOGIN_FAILED", "레이더 로그인에 실패해 종목을 보내지 못했습니다. 서버의 /etc/radar-digest.env 설정 확인이 필요합니다.");
      }
    }
    if (note !== noted) log(note);
    noted = note;

    const now = kstDateTime(clock());
    const until = last?.waitUntil ?? defaultWaitUntil(slot, today);
    const unreachable = noted.startsWith("radar not usable");
    if (now.date !== today || (now.time >= until && !(unreachable && failedPolls < MIN_FAILED_POLLS))) break;
    await sleep(config.pollMs);
  }
  if (last && noted.startsWith("waiting")) return { ...last, action: "WARN" };
  return warning("RADAR_UNREACHABLE", "레이더 서버가 응답하지 않아 종목을 보내지 못했습니다. 레이더 점검이 필요합니다.");
}

export async function run({
  argv = [], config = configFromEnv(), clock = () => new Date(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = (line) => console.error(`[radar-digest] ${line}`), print = (line) => console.log(line)
} = {}) {
  const options = parseArgs(argv);
  const { date: today, time } = kstDateTime(clock());
  const slot = options.slot ?? (time < "13:00" ? "morning" : "close");

  if (options.dryRun) {
    const { token, chatId } = readCredentials(config.credentialsFile);
    const digest = await fetchDigest({ config, slot });
    print(`[dry run] ${today} ${time} slot=${slot} action=${digest.action} reason=${digest.reason ?? "-"} telegram config=${token && chatId ? "ok" : "missing"}`);
    print(toPlainText(digest.text));
    if (digest.previewText) print(`\n[dry run] what the current data would say:\n${toPlainText(digest.previewText)}`);
    return { status: "dry-run", digest };
  }

  const closed = closedReason(today);
  if (closed) {
    log(`${today} is closed (${closed}); nothing to send`);
    return { status: "closed" };
  }
  const [from, to] = WINDOW[slot];
  if (!options.force && (time < from || time > to)) {
    log(`${time} is outside the ${slot} window ${from}-${to}; nothing sent`);
    return { status: "outside-window" };
  }
  const store = createRecordStore(config.stateDir);
  const earlier = store.read(today, slot);
  if (earlier && !options.force) {
    log(`${today} ${slot} was already handled (${earlier.status}); nothing sent`);
    return { status: "already-handled" };
  }
  // Read before the long wait so that a broken config fails at once.
  const credentials = readCredentials(config.credentialsFile);

  const digest = await waitForDigest({ config, slot, today, clock, sleep, log });
  const record = { date: today, slot, action: digest.action, reason: digest.reason ?? null, signalDate: digest.signalDate ?? null };
  // The morning message already said that today looks like a holiday.
  const saidClosed = digest.reason === "NO_EOD_DATA_TODAY" && store.read(today, "morning")?.reason === "NO_TRADES_TODAY";
  if (digest.action === "SKIP" || saidClosed) {
    log(`nothing to send: ${digest.reason}`);
    return { status: "skipped", reason: digest.reason };
  }

  if (!store.claim(today, slot, { ...record, status: "sending", at: clock().toISOString() }, { overwrite: options.force })) {
    log(`${today} ${slot} is being sent by another run`);
    return { status: "already-handled" };
  }
  try {
    const messageIds = await deliver({ config, credentials, text: digest.text, sleep, log });
    store.update(today, slot, { ...record, status: "sent", at: clock().toISOString(), messageIds });
    log(`sent ${today} ${slot} (${digest.action}${digest.reason ? ` ${digest.reason}` : ""})`);
    store.prune(today);
    return { status: "sent", action: digest.action, reason: digest.reason ?? null };
  } catch (error) {
    if (error?.uncertain) {
      store.update(today, slot, { ...record, status: "uncertain", at: clock().toISOString() });
      throw new Error(`${error.message}; it may have arrived, so it will not be sent again (use --force to resend)`);
    }
    if (error instanceof DeliveryError) {
      if (earlier) store.update(today, slot, earlier);
      else store.release(today, slot);
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run({ argv: process.argv.slice(2) }).catch((error) => {
    console.error(`[radar-digest] FAILED: ${scrub(describe(error))}`);
    process.exitCode = 1;
  });
}

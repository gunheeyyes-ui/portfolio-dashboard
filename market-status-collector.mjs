// Records the exchange status (halt, managed issue, reference price break) of
// the paper candidates once per signal date, before their entry.
//
//   startMarketStatusCollector({ derived })  first check after 30 s, then every
//                                            30 minutes; returns { check, stop }
//
// Importing this module starts nothing. The candidate list comes from the
// derived store, so a check with nothing to do never opens the history files.
import path from "node:path";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { buildMarketStatusFromKisQuote, marketStatusKey } from "./market-integrity.js";
import { scanJsonl } from "./server/derived/jsonl.mjs";
import { createStatusCandidateCollector } from "./server/derived/status-candidates.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIRST_CHECK_MS = 30_000;
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const EOD_MINUTE = 15 * 60 + 35;
const OPEN_MINUTE = 9 * 60;
const HISTORY_FILES = ["strategy-oos-history.jsonl", "strategy-oos-selections.jsonl"];
const STATUS_FILE_NAME = "market-status-history.jsonl";

function kstParts(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short"
  }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minuteOfDay: Number(parts.hour) * 60 + Number(parts.minute),
    weekday: parts.weekday
  };
}

function isWeekend(now) {
  return ["Sat", "Sun"].includes(now.weekday);
}

/** null means the entry of `signalDate` has already happened (or is not near). */
export function phaseFor(signalDate, now = kstParts()) {
  if (signalDate === now.date && now.minuteOfDay >= EOD_MINUTE) return "EOD_PREENTRY";
  if (signalDate < now.date && isWeekend(now)) return "WEEKEND_PREENTRY";
  if (signalDate < now.date && now.minuteOfDay < OPEN_MINUTE) return "PREOPEN";
  return null;
}

// True when no signal date at all could be in a pre-entry phase.
function outsideEveryWindow(now) {
  return !isWeekend(now) && now.minuteOfDay >= OPEN_MINUTE && now.minuteOfDay < EOD_MINUTE;
}

/** The same list the derived store precomputes, straight from the files. */
export async function readStatusCandidates(dataDir) {
  const collector = createStatusCandidateCollector();
  await scanJsonl(path.join(dataDir, HISTORY_FILES[0]), (row) => collector.addRecord(row));
  await scanJsonl(path.join(dataDir, HISTORY_FILES[1]), (row) => collector.addSelection(row));
  return collector.result();
}

async function recordedKeys(statusFile, signalDate) {
  const keys = new Set();
  await scanJsonl(statusFile, (row) => {
    if (row?.signalDate === signalDate) keys.add(marketStatusKey(row.signalDate, row.market, row.code));
  });
  return keys;
}

function fileStamp(file) {
  try {
    const stat = statSync(file, { bigint: true });
    return `${stat.size}:${stat.mtimeNs}`;
  } catch {
    return "missing";
  }
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function createKisQuotes({ cacheDir }) {
  const TOKEN_FILE = path.join(cacheDir, "kis-token-server.json");
  const KIS_BASE_URL = process.env.KIS_BASE_URL || "https://openapi.koreainvestment.com:9443";
  let memoryToken = null;

  function cachedToken() {
    if (memoryToken?.token && Date.now() - memoryToken.at < 45 * 60 * 1000) return memoryToken.token;
    if (!existsSync(TOKEN_FILE)) return null;
    try {
      const data = JSON.parse(readFileSync(TOKEN_FILE, "utf8"));
      const age = Date.now() - new Date(data.cachedAt ?? 0).getTime();
      if (data.access_token && Number.isFinite(age) && age < 45 * 60 * 1000) {
        memoryToken = { token: data.access_token, at: Date.now() - Math.max(0, age) };
        return data.access_token;
      }
    } catch { /* ignore */ }
    return null;
  }

  async function kisToken() {
    const cached = cachedToken();
    if (cached) return cached;
    const appkey = process.env.KIS_APP_KEY;
    const appsecret = process.env.KIS_APP_SECRET;
    if (!appkey || !appsecret) throw new Error("KIS credentials unavailable");
    const response = await fetch(`${KIS_BASE_URL}/oauth2/tokenP`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ grant_type: "client_credentials", appkey, appsecret }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json();
    if (!response.ok || !data.access_token) throw new Error(data.msg1 || data.error_description || "KIS token failed");
    memoryToken = { token: data.access_token, at: Date.now() };
    try { writeFileSync(TOKEN_FILE, JSON.stringify({ ...data, cachedAt: new Date().toISOString() }, null, 2), "utf8"); } catch { /* convenience only */ }
    return data.access_token;
  }

  async function inquirePrice(code) {
    const token = await kisToken();
    const appkey = process.env.KIS_APP_KEY;
    const appsecret = process.env.KIS_APP_SECRET;
    const url = new URL("/uapi/domestic-stock/v1/quotations/inquire-price", KIS_BASE_URL);
    url.searchParams.set("FID_COND_MRKT_DIV_CODE", "J");
    url.searchParams.set("FID_INPUT_ISCD", code);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, appkey, appsecret, tr_id: "FHKST01010100", custtype: "P" },
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json();
    if (!response.ok || (data.rt_cd && data.rt_cd !== "0")) throw new Error(data.msg1 || `KIS quote ${response.status}`);
    return data.output ?? {};
  }

  return inquirePrice;
}

/**
 * `derived` (optional) is the derived store; `inquirePrice(code)`, `now()` and
 * `delayMs` can be replaced in tests.
 */
export function createMarketStatusCollector({
  dataDir = path.resolve(process.env.DASHBOARD_DATA_DIR || path.join(__dirname, "data")),
  cacheDir = path.resolve(process.env.DASHBOARD_CACHE_DIR || path.join(__dirname, "backtest-cache")),
  derived = null,
  inquirePrice = createKisQuotes({ cacheDir }),
  now = () => new Date(),
  delayMs = 280
} = {}) {
  const statusFile = path.join(dataDir, STATUS_FILE_NAME);
  const inputs = [...HISTORY_FILES, STATUS_FILE_NAME].map((file) => path.join(dataDir, file));
  let running = false;
  // Input stamps for which every candidate was already recorded.
  let settled = null;

  // Flags missed before an entry cannot be added later, so a failing worker must not cost them.
  async function statusCandidates() {
    if (!derived) return readStatusCandidates(dataDir);
    try {
      return await derived.getObject("status-candidates");
    } catch (error) {
      console.error(`[market-integrity] reading the files directly: ${error?.message ?? error}`);
      return readStatusCandidates(dataDir);
    }
  }

  async function check() {
    if (!existsSync(inputs[0])) return { skipped: "NO_SIGNAL" };
    if (outsideEveryWindow(kstParts(now()))) return { skipped: "NOT_PREENTRY_WINDOW" };
    const stamps = inputs.map(fileStamp).join("|");
    if (settled === stamps) return { skipped: "NOTHING_PENDING" };

    const { signalDate, rows } = await statusCandidates();
    const phase = signalDate ? phaseFor(signalDate, kstParts(now())) : null;
    if (!signalDate || !phase || !rows.length) return { skipped: !signalDate ? "NO_SIGNAL" : !phase ? "NOT_PREENTRY_WINDOW" : "NO_CANDIDATES" };
    if (!process.env.KIS_APP_KEY || !process.env.KIS_APP_SECRET) return { skipped: "NO_KIS_CREDENTIALS" };

    const existing = await recordedKeys(statusFile, signalDate);
    const pending = rows.filter((row) => !existing.has(marketStatusKey(row.signalDate, row.market, row.code)));
    let recorded = 0;
    let failed = 0;
    for (const row of pending) {
      try {
        const output = await inquirePrice(row.code);
        const status = buildMarketStatusFromKisQuote(output, {
          signalDate, phase, market: row.market, code: row.code, name: row.name, checkedAt: now().toISOString()
        });
        appendFileSync(statusFile, `${JSON.stringify(status)}\n`, "utf8");
        recorded += 1;
      } catch (error) {
        failed += 1;
        console.error(`[market-integrity] ${row.code} ${error?.message ?? error}`);
      }
      await sleep(delayMs);
    }
    if (!pending.length) settled = stamps;
    const result = { signalDate, phase, candidates: rows.length, pending: pending.length, recorded, failed };
    console.log(JSON.stringify({ time: new Date().toISOString(), event: "MARKET_STATUS_SNAPSHOT", ...result }));
    // The paper views depend on the new rows; do not make a visitor wait.
    if (recorded) await derived?.warm("market-status");
    return result;
  }

  return {
    async collect() {
      if (running) return { skipped: "RUNNING" };
      running = true;
      try {
        return await check();
      } finally {
        running = false;
      }
    }
  };
}

export function startMarketStatusCollector(options) {
  const collector = createMarketStatusCollector(options);
  const run = () => collector.collect().catch((error) => console.error(`[market-integrity] ${error?.stack ?? error}`));
  const first = setTimeout(run, FIRST_CHECK_MS);
  const timer = setInterval(run, CHECK_INTERVAL_MS);
  first.unref();
  timer.unref();
  return {
    // Extra check, for example as soon as a new signal date has been recorded.
    check: run,
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    }
  };
}

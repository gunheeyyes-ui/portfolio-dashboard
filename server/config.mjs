import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PUBLIC_DIR = path.join(ROOT_DIR, "public");

function readStartupGitCommit() {
  const explicit = String(process.env.DASHBOARD_GIT_COMMIT || "").trim();
  if (/^[0-9a-f]{40}$/i.test(explicit)) return explicit.toLowerCase();
  try {
    const gitDir = path.join(ROOT_DIR, ".git");
    const head = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (/^[0-9a-f]{40}$/i.test(head)) return head.toLowerCase();
    const match = head.match(/^ref:\s+(.+)$/);
    if (!match) return null;
    const refPath = path.join(gitDir, match[1]);
    if (existsSync(refPath)) {
      const sha = readFileSync(refPath, "utf8").trim();
      return /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null;
    }
    const packed = path.join(gitDir, "packed-refs");
    if (!existsSync(packed)) return null;
    for (const line of readFileSync(packed, "utf8").split(/\r?\n/)) {
      if (!line || line.startsWith("#") || line.startsWith("^")) continue;
      const [sha, ref] = line.trim().split(/\s+/);
      if (ref === match[1] && /^[0-9a-f]{40}$/i.test(sha)) return sha.toLowerCase();
    }
  } catch {
    // Health remains available even if this is not a git checkout.
  }
  return null;
}

function loadDotEnv() {
  const envPath = process.env.DASHBOARD_ENV_FILE || path.join(ROOT_DIR, ".env");
  if (!existsSync(envPath)) return;
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = value;
  }
}

function loadFreeFloatRates() {
  const filePath = path.join(ROOT_DIR, "free-float.json");
  if (!existsSync(filePath)) return {};
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
}

export const STARTUP_GIT_COMMIT = readStartupGitCommit();

// Every constant below reads process.env, so .env has to be applied first.
loadDotEnv();

export const PORT = Number(process.env.PORT || 5177);
export const APP_VERSION = "0.2.0-cloud";
export const CLOUD_MODE = process.env.DASHBOARD_RUNTIME_MODE === "cloud" || process.env.CLOUD_DASHBOARD === "1";
export const HOST = process.env.HOST || (CLOUD_MODE ? "127.0.0.1" : "0.0.0.0");
export const KIS_BASE_URL = process.env.KIS_BASE_URL || "https://openapi.koreainvestment.com:9443";
// J is KRX. Asked at midnight its price, high, low, volume and turnover are still those of the
// official daily candle; NX moves on in the evening and is 0 for a stock NXT does not trade.
export const QUOTE_MARKET = "J";
export const USER_AGENT = "Mozilla/5.0 PortfolioSignalDashboard/0.2";
export const FREE_FLOAT_RATES = loadFreeFloatRates();
export const SIM_TRADE_AMOUNT = Number(process.env.SIM_TRADE_AMOUNT || 1_000_000);

export const DASHBOARD_CACHE_DIR = path.resolve(process.env.DASHBOARD_CACHE_DIR || path.join(ROOT_DIR, "backtest-cache"));
export const KIS_TOKEN_FILE = path.join(DASHBOARD_CACHE_DIR, "kis-token-server.json");
// Persistent state never lives next to the code: the cloud unit runs with
// ProtectSystem=strict and only /var/lib and /var/cache are writable.
export const DASHBOARD_DATA_DIR = path.resolve(process.env.DASHBOARD_DATA_DIR || path.join(ROOT_DIR, "data"));
export const SIMULATION_FILE = path.join(DASHBOARD_DATA_DIR, "simulation-ledger.json");
export const RANKING_LIVE_HISTORY_FILE = path.join(DASHBOARD_DATA_DIR, "ranking-live-history.jsonl");
export const RANKING_LIVE_SUMMARY_FILE = path.join(DASHBOARD_DATA_DIR, "ranking-live-summary.json");
export const STRATEGY_OOS_HISTORY_FILE = path.join(DASHBOARD_DATA_DIR, "strategy-oos-history.jsonl");
export const STRATEGY_OOS_SELECTION_FILE = path.join(DASHBOARD_DATA_DIR, "strategy-oos-selections.jsonl");
export const STRATEGY_OOS_SUMMARY_FILE = path.join(DASHBOARD_DATA_DIR, "strategy-oos-summary.json");
export const STRATEGY_OOS_STATE_FILE = path.join(DASHBOARD_DATA_DIR, "strategy-oos-state.json");
export const MARKET_INDEX_HISTORY_FILE = path.join(DASHBOARD_DATA_DIR, "market-index-history.json");
export const MARKET_STATUS_FILE = path.join(DASHBOARD_DATA_DIR, "market-status-history.jsonl");
export const OPEN_DAYS_FILE = path.join(DASHBOARD_DATA_DIR, "market-open-days.json");

export function hasKisKeys() {
  return Boolean(process.env.KIS_APP_KEY && process.env.KIS_APP_SECRET);
}

export function kisAccountConfig() {
  const combined = process.env.KIS_ACCOUNT_NO || process.env.KIS_ACCOUNT || "";
  const match = String(combined).trim().match(/^(\d{8})[-\s]?(\d{2})$/);
  const cano = process.env.KIS_CANO || process.env.KIS_ACCOUNT_CANO || match?.[1] || "";
  const product = process.env.KIS_ACNT_PRDT_CD || process.env.KIS_ACCOUNT_PRODUCT_CODE || match?.[2] || "01";
  return {
    cano: String(cano).trim(),
    product: String(product).trim(),
    trId: process.env.KIS_BALANCE_TR_ID || (process.env.KIS_VIRTUAL === "1" ? "VTTC8434R" : "TTTC8434R")
  };
}

export function hasKisAccountConfig() {
  const account = kisAccountConfig();
  return /^\d{8}$/.test(account.cano) && /^\d{2}$/.test(account.product);
}

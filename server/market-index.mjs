// KOSPI/KOSDAQ index candles used as the Simulation V2 regime and benchmark.
import { toNumber } from "../signals.js";
import { createMarketIndexTracker, MARKET_INDEX_CODES } from "../market-index-tracker.js";
import { closedReason, closeState } from "./alerts/krx-calendar.mjs";
import { MARKET_INDEX_HISTORY_FILE, hasKisKeys } from "./config.mjs";
import { kisGet } from "./kis-client.mjs";
import { openDays } from "./open-days.mjs";
import { cacheGet, cacheSet } from "./ttl-cache.mjs";
import { parseYmd, structuredLog, withRetry, yyyymmdd } from "./util.mjs";

const SEEDED_BARS = 400;
const marketIndexTracker = createMarketIndexTracker({ file: MARKET_INDEX_HISTORY_FILE });
let marketIndexMaintenanceRunning = false;
let forcedMeanwhile = null;
let retryTimer = null;
// What to do next is decided on the index close of the day, so it is asked for until it is
// here: up to the last minute at which the evening message still waits for it.
const RETRY_MS = 120_000;
const RETRIES = 20;
let mergedSeries = [];

async function fetchMarketIndexHistory(market, force = false) {
  const code = MARKET_INDEX_CODES[market];
  if (!code) return [];
  const cacheKey = `market-index-history:${market}`;
  const cached = force ? null : cacheGet(cacheKey, 1000 * 60 * 60 * 6);
  if (cached) return cached;
  const end = new Date();
  const start = new Date();
  const existingCount = marketIndexTracker.read().markets?.[market]?.length ?? 0;
  // Until there is a multi-year seed (120-day averages, regimes, benchmarks) ask for all of
  // it. After that the recent window is enough; mergeMany keeps the older bars forever.
  start.setDate(end.getDate() - (existingCount >= SEEDED_BARS ? 90 : 365 * 5));
  const startDate = yyyymmdd(start);
  let cursorEnd = yyyymmdd(end);
  const byDate = new Map();
  let reached = null;
  for (let page = 0; page < 15; page += 1) {
    const data = await kisGet(
      "/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice",
      {
        FID_COND_MRKT_DIV_CODE: "U",
        FID_INPUT_ISCD: code,
        FID_INPUT_DATE_1: startDate,
        FID_INPUT_DATE_2: cursorEnd,
        FID_PERIOD_DIV_CODE: "D"
      },
      "FHKUP03500100"
    );
    const chunk = data.output2 ?? [];
    if (!chunk.length) break;
    for (const row of chunk) {
      const date = String(row.stck_bsop_date ?? "");
      if (!/^\d{8}$/.test(date)) continue;
      const close = toNumber(row.bstp_nmix_prpr);
      if (!Number.isFinite(close)) continue;
      byDate.set(date, {
        date,
        open: toNumber(row.bstp_nmix_oprc),
        high: toNumber(row.bstp_nmix_hgpr),
        low: toNumber(row.bstp_nmix_lwpr),
        close,
        volume: toNumber(row.acml_vol)
      });
    }
    // An answer can hold fewer bars than the range asks for: a short page is not the end.
    const oldest = chunk.reduce((min, row) => (/^\d{8}$/.test(row.stck_bsop_date ?? "") && row.stck_bsop_date < min ? row.stck_bsop_date : min), cursorEnd);
    if (oldest <= startDate || oldest === reached) break;
    reached = oldest;
    const parsed = parseYmd(oldest);
    if (!parsed) break;
    // Midnight in Seoul is still the day before in UTC, which yyyymmdd() prints.
    cursorEnd = yyyymmdd(parsed);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** The day both answers must reach: the last one on file, or today once its close is final. */
function dayToReach(stored, now) {
  const { date, final } = closeState(now);
  const today = final && !closedReason(date, openDays.days()) ? date.replaceAll("-", "") : "";
  return [today, ...Object.values(stored.markets).map((bars) => bars.at(-1)?.date ?? "")].sort().at(-1);
}

export function scheduleMarketIndexMaintenance({ force = false, retries = RETRIES, retryMs = RETRY_MS, now = () => new Date() } = {}) {
  if (!hasKisKeys()) return;
  if (marketIndexMaintenanceRunning) {
    if (force && retries > (forcedMeanwhile?.retries ?? 0)) forcedMeanwhile = { force, retries, retryMs, now };
    return;
  }
  marketIndexMaintenanceRunning = true;
  setTimeout(async () => {
    try {
      const KOSPI = await withRetry(() => fetchMarketIndexHistory("KOSPI", force), 2);
      const KOSDAQ = await withRetry(() => fetchMarketIndexHistory("KOSDAQ", force), 2);
      // Every view of the simulation page asks for this; a cached series is on disk already.
      if (KOSPI === mergedSeries[0] && KOSDAQ === mergedSeries[1]) return;
      const stored = marketIndexTracker.read();
      const expected = dayToReach(stored, now());
      const complete = [KOSPI, KOSDAQ].every((bars) => bars.length && bars.at(-1).date >= expected);
      // The time of the file says whether its newest bar is a close. Merging an answer without
      // that bar would move the time on and make a close of a value from before the close.
      const merged = complete || !stored.updatedAt ? marketIndexTracker.mergeMany({ KOSPI, KOSDAQ }) : null;
      if (!complete) throw new Error(`INDEX_BAR_MISSING ${expected}`);
      mergedSeries = [KOSPI, KOSDAQ];
      cacheSet("market-index-history:KOSPI", KOSPI);
      cacheSet("market-index-history:KOSDAQ", KOSDAQ);
      if (force) clearTimeout(retryTimer);
      structuredLog("MARKET_INDEX_UPDATED", {
        kospi: merged.markets.KOSPI.length,
        kosdaq: merged.markets.KOSDAQ.length,
        updatedAt: merged.updatedAt
      });
    } catch (error) {
      structuredLog("MARKET_INDEX_UPDATE_FAILED", { message: error?.message ?? String(error) });
      if (force && retries > 0) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(scheduleMarketIndexMaintenance, retryMs, { force, retries: retries - 1, retryMs, now });
        retryTimer.unref();
      }
    } finally {
      marketIndexMaintenanceRunning = false;
      const next = forcedMeanwhile;
      forcedMeanwhile = null;
      if (next) scheduleMarketIndexMaintenance(next);
    }
  }, 0);
}

// KOSPI/KOSDAQ index candles used as the Simulation V2 regime and benchmark.
import { toNumber } from "../signals.js";
import { createMarketIndexTracker, MARKET_INDEX_CODES } from "../market-index-tracker.js";
import { MARKET_INDEX_HISTORY_FILE, hasKisKeys } from "./config.mjs";
import { kisGet } from "./kis-client.mjs";
import { cacheGet, cacheSet } from "./ttl-cache.mjs";
import { addDays, parseYmd, structuredLog, withRetry, yyyymmdd } from "./util.mjs";

const marketIndexTracker = createMarketIndexTracker({ file: MARKET_INDEX_HISTORY_FILE });
let marketIndexMaintenanceRunning = false;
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
  // First bootstrap pulls a multi-year regime/benchmark seed. Daily EOD refreshes
  // only need the recent window; mergeMany keeps the older persisted bars forever.
  start.setDate(end.getDate() - (existingCount ? 220 : 365 * 5));
  const startDate = yyyymmdd(start);
  let cursorEnd = yyyymmdd(end);
  const byDate = new Map();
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
    const oldest = chunk.at(-1)?.stck_bsop_date;
    if (!oldest || oldest <= startDate || chunk.length < 100) break;
    const parsed = parseYmd(oldest);
    if (!parsed) break;
    cursorEnd = yyyymmdd(addDays(parsed, -1));
  }
  return cacheSet(cacheKey, [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)));
}

export function scheduleMarketIndexMaintenance({ force = false } = {}) {
  if (marketIndexMaintenanceRunning || !hasKisKeys()) return;
  marketIndexMaintenanceRunning = true;
  setTimeout(async () => {
    try {
      const KOSPI = await withRetry(() => fetchMarketIndexHistory("KOSPI", force), 2);
      const KOSDAQ = await withRetry(() => fetchMarketIndexHistory("KOSDAQ", force), 2);
      // Every view of the simulation page asks for this; a cached series is on disk already.
      if (KOSPI === mergedSeries[0] && KOSDAQ === mergedSeries[1]) return;
      const merged = marketIndexTracker.mergeMany({ KOSPI, KOSDAQ });
      mergedSeries = [KOSPI, KOSDAQ];
      structuredLog("MARKET_INDEX_UPDATED", {
        kospi: merged.markets.KOSPI.length,
        kosdaq: merged.markets.KOSDAQ.length,
        updatedAt: merged.updatedAt
      });
    } catch (error) {
      structuredLog("MARKET_INDEX_UPDATE_FAILED", { message: error?.message ?? String(error) });
    } finally {
      marketIndexMaintenanceRunning = false;
    }
  }, 0);
}

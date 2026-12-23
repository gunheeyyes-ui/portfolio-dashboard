// Gathers the inputs of buildRadarDigest for GET /api/radar-digest?slot=morning|close.
//
//   const digest = await collectRadarDigest({ slot, screener, getFreshness, getMarketStatuses, radarUrl });
//
// screener           the ALL-market /api/market-screener payload object
// getFreshness       ({ signalDate, candidates }) => candidate-freshness object
// getMarketStatuses  ({ signalDate }) => rows of market-status-history.jsonl (or a Map of them)
//                    for that signal date; when that date has none yet, the date before it
//
// A failing source never fails the digest: the text says what is missing instead.
import { buildHomeEntryCandidates } from "../../public/home-candidates.js";
import { buildRadarDigest, HOME_LIST_LIMIT } from "./radar-digest.mjs";

// candidate-freshness answers at most 32 stocks per call.
const FRESHNESS_BATCH = 32;

// Candidates first, then every other ranked stock: that is how a stock that was on the
// list yesterday and is not today can be recognised.
export function freshnessBatches(screener) {
  const candidates = buildHomeEntryCandidates(screener).slice(0, HOME_LIST_LIMIT)
    .map(({ code, market, leaderRank }) => ({ code, market, leaderRank }));
  const listed = new Set(candidates.map((row) => `${row.market}|${row.code}`));
  const others = ["KOSPI", "KOSDAQ"].flatMap((market) => (screener?.rows?.[market] ?? [])
    .map((row) => ({ code: String(row.code), market, leaderRank: row.leader?.rank ?? null })))
    .filter((row) => /^\d{6}$/.test(row.code) && !listed.has(`${row.market}|${row.code}`));
  const all = [...candidates, ...others];
  const batches = [];
  for (let start = 0; start < all.length; start += FRESHNESS_BATCH) batches.push(all.slice(start, start + FRESHNESS_BATCH));
  return batches;
}

async function collectFreshness(screener, getFreshness, log) {
  const signalDate = screener?.marketDataAsOf;
  if (!signalDate || !getFreshness) return null;
  let merged = null;
  try {
    for (const candidates of freshnessBatches(screener)) {
      const part = await getFreshness({ signalDate, candidates });
      merged = merged ? { ...merged, rows: [...merged.rows, ...part.rows] } : { ...part, rows: [...part.rows] };
    }
  } catch (error) {
    log(`freshness unavailable: ${error?.message ?? error}`);
  }
  return merged;
}

export async function collectRadarDigest({
  slot, screener, getFreshness, getMarketStatuses, now = new Date(), radarUrl = null, log = () => {}
}) {
  const freshness = await collectFreshness(screener, getFreshness, log);
  let marketStatuses = null;
  try {
    marketStatuses = await getMarketStatuses?.({ signalDate: screener?.marketDataAsOf ?? null }) ?? null;
  } catch (error) {
    log(`market statuses unavailable: ${error?.message ?? error}`);
  }
  return buildRadarDigest({ slot, screener, freshness, marketStatuses, now, radarUrl });
}

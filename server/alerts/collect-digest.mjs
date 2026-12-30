// Gathers the inputs of buildRadarDigest for GET /api/radar-digest?slot=morning|close.
//
//   const digest = await collectRadarDigest({ slot, screener, getFreshness, getPreviousCandidates, getMarketStatuses, radarUrl });
//
// screener               the ALL-market /api/market-screener payload object
// getFreshness           ({ signalDate, candidates }) => candidate-freshness object
// getPreviousCandidates  ({ signalDate }) => { signalDate, previousSignalDate, rows } with every
//                        candidate of the recorded day before, ranked today or not
// getMarketStatuses      ({ signalDate }) => rows of market-status-history.jsonl (or a Map of them)
//                        for that signal date; when that date has none yet, the date before it
// getMarketTrend         () => marketTrend() of strategy-scoreboard.js: is each index above its average
//
// A failing source never fails the digest: the text says what is missing instead.
import { buildHomeEntryCandidates } from "../../public/home-candidates.js";
import { buildRadarDigest } from "./radar-digest.mjs";

// candidate-freshness answers at most 32 stocks per call; the longest list so far had 20.
const FRESHNESS_LIMIT = 32;

export async function collectRadarDigest({
  slot, screener, getFreshness, getPreviousCandidates, getMarketStatuses, getMarketTrend, now = new Date(), radarUrl = null, log = () => {}
}) {
  const signalDate = screener?.marketDataAsOf ?? null;
  const load = async (label, source, params) => {
    try {
      return await source?.(params) ?? null;
    } catch (error) {
      log(`${label} unavailable: ${error?.message ?? error}`);
      return null;
    }
  };
  const candidates = buildHomeEntryCandidates(screener).slice(0, FRESHNESS_LIMIT)
    .map(({ code, market, leaderRank }) => ({ code, market, leaderRank }));
  const freshness = signalDate && await load("freshness", getFreshness, { signalDate, candidates });
  const previousCandidates = signalDate && await load("previous candidates", getPreviousCandidates, { signalDate });
  const marketStatuses = await load("market statuses", getMarketStatuses, { signalDate });
  const marketTrend = await load("market trend", getMarketTrend);
  return buildRadarDigest({ slot, screener, freshness, previousCandidates, marketStatuses, marketTrend, now, radarUrl });
}

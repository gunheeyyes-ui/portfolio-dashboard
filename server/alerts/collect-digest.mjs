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
// getToday               () => { plan, trend } of strategy-scoreboard.js: what the method does next, and
//                        whether each index is above its average
// openDays               what the broker said about open days, for the calendar
//
// A failing source never fails the digest: the text says what is missing instead.
import { buildHomeCandidates } from "../../public/home-candidates.js";
import { buildRadarDigest } from "./radar-digest.mjs";

export async function collectRadarDigest({
  slot, screener, getFreshness, getPreviousCandidates, getMarketStatuses, getToday, openDays, now = new Date(), radarUrl = null, log = () => {}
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
  const candidates = buildHomeCandidates(screener)
    .map(({ code, market, leaderRank }) => ({ code, market, leaderRank }));
  const freshness = signalDate && await load("freshness", getFreshness, { signalDate, candidates });
  const previousCandidates = signalDate && await load("previous candidates", getPreviousCandidates, { signalDate });
  const marketStatuses = await load("market statuses", getMarketStatuses, { signalDate });
  const { plan = null, planFailed = false, trend: marketTrend = null } = await load("plan", getToday) ?? { planFailed: Boolean(getToday) };
  return buildRadarDigest({ slot, screener, freshness, previousCandidates, marketStatuses, plan, planFailed, marketTrend, openDays, now, radarUrl });
}

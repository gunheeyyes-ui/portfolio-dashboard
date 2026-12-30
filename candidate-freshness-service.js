import { followList } from "./follow-account.js";

function finite(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function numberOrNull(value) {
  return finite(value) ? Number(value) : null;
}

function cleanCandidate(candidate = {}) {
  const code = String(candidate.code ?? "").trim();
  const market = String(candidate.market ?? "").trim().toUpperCase();
  if (!/^\d[0-9A-Z]{5}$/.test(code)) throw new Error(`INVALID_CANDIDATE_CODE:${code || "EMPTY"}`);
  if (!["KOSPI", "KOSDAQ"].includes(market)) throw new Error(`INVALID_CANDIDATE_MARKET:${market || "EMPTY"}`);
  return {
    code,
    market,
    leaderRank: numberOrNull(candidate.leaderRank)
  };
}

function freshnessBucket(streak) {
  if (streak <= 1) return "DAY_1";
  if (streak <= 3) return "DAY_2_3";
  if (streak <= 10) return "DAY_4_10";
  return "DAY_11_PLUS";
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The few fields of a record that decide whether it was on the home list. */
export function rankedRow({ signalDate, market, code, name, factors }) {
  return { signalDate, market, code, name, factors: { leaderRank: factors?.leaderRank, rs20: factors?.rs20, overheated: factors?.overheated } };
}

/**
 * Everything a freshness answer needs, small enough to keep precomputed: the recorded days,
 * and for every stock the days it was on the home list (public/home-candidates.js).
 */
export function buildFreshnessIndex(selections = [], ranked = []) {
  const membership = {};
  const names = {};
  const days = new Map();
  for (const row of ranked) {
    const key = `${row.signalDate}|${row.market}`;
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(row);
  }
  for (const rows of days.values()) for (const row of followList(rows, rows[0].market)) {
    const key = `${row.market}|${row.code}`;
    (membership[key] ??= []).push(String(row.signalDate));
    names[key] = row.name ?? names[key];
  }
  const dates = [...new Set((selections ?? []).map((row) => String(row?.signalDate ?? "")).filter((value) => DATE.test(value)))].sort();
  return { dates, membership, names };
}

/** Throws the request errors (bad date, code or market) before any lookup. */
export function parseFreshnessRequest({ signalDate, candidates = [] } = {}) {
  const date = String(signalDate ?? "").trim();
  if (!DATE.test(date)) throw new Error("INVALID_CANDIDATE_FRESHNESS_SIGNAL_DATE");
  return { signalDate: date, candidates: candidates.slice(0, 32).map(cleanCandidate) };
}

export function previousDateOf(dates, date) {
  return dates.filter((value) => value < date).at(-1) ?? null;
}

/**
 * `request` comes from parseFreshnessRequest; `previousLeaderRank(market, code)`
 * returns the rank recorded on the previous signal date, or null.
 */
export function freshnessFromIndex({ dates, membership: datesByStock }, { signalDate: date, candidates }, previousLeaderRankOf) {
  const allSignalDates = dates;
  const previousSignalDate = previousDateOf(dates, date);
  const earliestSignalDate = allSignalDates[0] ?? null;
  const latestRecordedSignalDate = allSignalDates.at(-1) ?? null;

  const result = candidates.map((candidate) => {
    const stockKey = `${candidate.market}|${candidate.code}`;
    const membership = new Set(Object.hasOwn(datesByStock, stockKey) ? datesByStock[stockKey] : []);
    const historicalDates = [...membership].filter((value) => value < date).sort();
    const appearedBefore = historicalDates.length > 0;
    const wasPrevious = Boolean(previousSignalDate && membership.has(previousSignalDate));

    let status = "NEW";
    let streakTradingDays = 1;
    if (appearedBefore && wasPrevious) {
      status = "MAINTAIN";
      const priorCalendar = allSignalDates.filter((value) => value < date).reverse();
      for (const priorDate of priorCalendar) {
        if (!membership.has(priorDate)) break;
        streakTradingDays += 1;
      }
    } else if (appearedBefore) {
      status = "REENTRY";
    }

    const firstSeenDate = historicalDates[0] ?? date;
    const lastSeenBefore = historicalDates.at(-1) ?? null;
    const gapTradingDays = status === "REENTRY" && lastSeenBefore
      ? allSignalDates.filter((value) => value > lastSeenBefore && value < date).length
      : 0;

    const previousLeaderRank = previousSignalDate
      ? previousLeaderRankOf(candidate.market, candidate.code)
      : null;
    const leaderRankDelta = candidate.leaderRank !== null && previousLeaderRank !== null
      ? candidate.leaderRank - previousLeaderRank
      : null;

    return {
      code: candidate.code,
      market: candidate.market,
      status,
      statusLabel: status === "NEW" ? "신규" : status === "REENTRY" ? "재진입" : `유지 ${streakTradingDays}일`,
      streakTradingDays,
      freshnessBucket: freshnessBucket(streakTradingDays),
      firstSeenDate,
      lastSeenBefore,
      gapTradingDays,
      previousSignalDate,
      currentLeaderRank: candidate.leaderRank,
      previousLeaderRank,
      leaderRankDelta
    };
  });

  return {
    schemaVersion: "candidate-freshness-v1",
    signalDate: date,
    historyBasis: "strategy-oos-selections",
    earliestSignalDate,
    latestRecordedSignalDate,
    previousSignalDate,
    counts: {
      new: result.filter((row) => row.status === "NEW").length,
      maintain: result.filter((row) => row.status === "MAINTAIN").length,
      reentry: result.filter((row) => row.status === "REENTRY").length
    },
    rows: result
  };
}

export function buildCandidateFreshness({ records = [], selections = [], signalDate, candidates = [] } = {}) {
  const request = parseFreshnessRequest({ signalDate, candidates });
  const index = buildFreshnessIndex(selections, (records ?? []).map(rankedRow));
  const previousDate = previousDateOf(index.dates, request.signalDate);
  const ranks = new Map((records ?? [])
    .filter((row) => row.signalDate === previousDate)
    .map((row) => [`${row.market}|${row.code}`, numberOrNull(row.factors?.leaderRank)]));
  return freshnessFromIndex(index, request, (market, code) => ranks.get(`${market}|${code}`) ?? null);
}

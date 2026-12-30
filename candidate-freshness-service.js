function recordKey(signalDate, market, code) {
  return `${signalDate}|${market}|${code}`;
}

function memberKeys(selections, strategyId) {
  const keys = new Set();
  for (const selection of selections ?? []) {
    if (selection?.strategyId !== strategyId) continue;
    for (const member of selection.members ?? []) {
      if (!selection.signalDate || !selection.market || !member?.code) continue;
      keys.add(recordKey(String(selection.signalDate), String(selection.market), String(member.code)));
    }
  }
  return keys;
}

function intersect(left, right) {
  return new Set([...left].filter((key) => right.has(key)));
}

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

/** The key of a record outside the 100 largest companies (no rs20): never a 핵심 candidate. */
export function turnoverOnlyKey(row) {
  return finite(row.factors?.rs20) ? null : recordKey(row.signalDate, row.market, row.code);
}

/** Everything a freshness answer needs, small enough to keep precomputed. */
export function buildFreshnessIndex(selections = [], turnoverOnly = new Set()) {
  const coreKeys = [...intersect(
    memberKeys(selections, "LEADER_TOP10"),
    memberKeys(selections, "CONSENSUS_5S_3A")
  )].filter((key) => !turnoverOnly.has(key));
  const strongKeys = intersect(
    memberKeys(selections, "LEADER_A_AND_RS80"),
    memberKeys(selections, "CONSENSUS_AXIS_3_PLUS")
  );
  const membership = {};
  for (const key of new Set([...coreKeys, ...strongKeys])) {
    const [memberDate, market, code] = key.split("|");
    (membership[`${market}|${code}`] ??= []).push(memberDate);
  }
  const dates = [...new Set((selections ?? []).map((row) => String(row?.signalDate ?? "")).filter((value) => DATE.test(value)))].sort();
  return { dates, membership };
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
  const index = buildFreshnessIndex(selections, new Set((records ?? []).map(turnoverOnlyKey)));
  const previousDate = previousDateOf(index.dates, request.signalDate);
  const ranks = new Map((records ?? [])
    .filter((row) => row.signalDate === previousDate)
    .map((row) => [`${row.market}|${row.code}`, numberOrNull(row.factors?.leaderRank)]));
  return freshnessFromIndex(index, request, (market, code) => ranks.get(`${market}|${code}`) ?? null);
}

// The daily simulated-position ledger behind /api/simulation.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { simulationCategory } from "../simulation-category.js";
import { SIMULATION_FILE, SIM_TRADE_AMOUNT, hasKisKeys } from "./config.mjs";
import { fetchQuote } from "./market-data.mjs";
import { buildSnapshot } from "./portfolio.mjs";
import { buildMarketScreener } from "./screener.mjs";
import { kstDateKey, mapLimit, structuredLog, withRetry } from "./util.mjs";

function readSimulationLedger() {
  if (!existsSync(SIMULATION_FILE)) {
    return { version: 1, createdAt: new Date().toISOString(), updatedAt: null, runs: [], positions: [], closed: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(SIMULATION_FILE, "utf8"));
    return {
      version: parsed.version ?? 1,
      createdAt: parsed.createdAt ?? new Date().toISOString(),
      updatedAt: parsed.updatedAt ?? null,
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      positions: Array.isArray(parsed.positions) ? parsed.positions : [],
      closed: Array.isArray(parsed.closed) ? parsed.closed : []
    };
  } catch {
    return { version: 1, createdAt: new Date().toISOString(), updatedAt: null, runs: [], positions: [], closed: [] };
  }
}

function writeSimulationLedger(ledger) {
  const next = { ...ledger, updatedAt: new Date().toISOString() };
  writeFileSync(SIMULATION_FILE, JSON.stringify(next, null, 2), "utf8");
  return next;
}

function dateDiffDays(startDate, endDate) {
  const start = new Date(`${startDate}T00:00:00+09:00`);
  const end = new Date(`${endDate}T00:00:00+09:00`);
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

function simulationRank(row) {
  const supply = row.supply ?? {};
  return (row.strategy?.score ?? 0) * 10
    + (supply.liquidityScore ?? 0) * 4
    + Math.min(supply.foreignStreak ?? 0, 5) * 8
    + Math.min(supply.instStreak ?? 0, 5) * 8
    + Math.min(supply.tradingValueRatio20 ?? 0, 8) * 7
    + Math.max(supply.smartMoneyBodyPct ?? 0, 0) * 20;
}

function normalizeSimulationCandidate(row, source, leaderOverride = null) {
  const category = simulationCategory(row);
  const supply = row.supply ?? {};
  const leader = leaderOverride ?? row.leader ?? null;
  const scout = row.scout ?? null;
  const confirmation = row.confirmation ?? null;
  const price = row.price ?? row.quote?.price ?? 0;
  return {
    code: row.code,
    name: row.name,
    market: row.market ?? (source === "holding" ? "보유" : ""),
    source,
    sourceLabel: source === "holding" ? "내 보유" : row.market ?? "시장",
    price,
    changeRate: row.changeRate ?? row.quote?.changeRate ?? row.strategy?.dayChangePct ?? null,
    changeRate3d: row.changeRate3d ?? row.strategy?.change3dPct ?? null,
    action: row.action,
    category,
    score: row.strategy?.score ?? 0,
    rankScore: simulationRank(row),
    reasons: (row.reasons ?? []).slice(0, 6),
    judgement: row.judgement ?? "",
    liquidityScore: supply.liquidityScore ?? 0,
    bodyTurnoverPct: supply.bodyTurnoverPct ?? 0,
    tradingValueRatio20: supply.tradingValueRatio20 ?? 0,
    smartMoneyTradingSharePct: supply.smartMoneyTradingSharePct ?? 0,
    smartMoneyBodyPct: supply.smartMoneyBodyPct ?? 0,
    foreignStreak: supply.foreignStreak ?? 0,
    instStreak: supply.instStreak ?? 0,
    totalNetAmount: supply.totalNetAmount ?? 0,
    flags: row.strategy?.flags ?? {},
    riskPlan: row.riskPlan ?? null,
    leaderScore: Number.isFinite(leader?.score) ? leader.score : null,
    leaderGrade: leader?.grade ?? "계산불가",
    trendScore: Number.isFinite(leader?.trendScore) ? leader.trendScore : null,
    relativeStrengthScore: Number.isFinite(leader?.relativeStrengthScore) ? leader.relativeStrengthScore : null,
    highRetentionScore: Number.isFinite(leader?.highRetentionScore) ? leader.highRetentionScore : null,
    persistenceScore: Number.isFinite(leader?.persistenceScore) ? leader.persistenceScore : null,
    combinedScore: Number.isFinite(row.combined?.score) ? row.combined.score : null,
    scoutStatus: scout?.status ?? null,
    scoutStabilizeScore: Number.isFinite(scout?.stabilizeScore) ? scout.stabilizeScore : null,
    scoutRiskScore: Number.isFinite(scout?.riskScore) ? scout.riskScore : null,
    drawdownFromHighPct: Number.isFinite(scout?.drawdownFromHighPct) ? scout.drawdownFromHighPct : null,
    cafePass: Boolean(confirmation?.cafePass),
    minerviniPass: Boolean(confirmation?.minerviniPass),
    leaderReboundPass: Boolean(confirmation?.leaderReboundPass)
  };
}

function dedupeSimulationCandidates(candidates) {
  const byCode = new Map();
  for (const candidate of candidates) {
    if (!candidate.code || !candidate.price) continue;
    const previous = byCode.get(candidate.code);
    if (!previous || candidate.source === "holding" || candidate.rankScore > previous.rankScore) {
      byCode.set(candidate.code, candidate);
    }
  }
  return [...byCode.values()].sort((a, b) => b.rankScore - a.rankScore);
}

async function collectSimulationCandidates({ force = false, limit = 100, cloudSnapshot = null } = {}) {
  const live = hasKisKeys();
  // In cloud mode the background refresh has already produced both halves.
  // Rebuilding them here made /api/simulation re-fetch the whole universe
  // from KIS on every request, which never finished inside a browser wait.
  const [snapshot, screener] = cloudSnapshot
    ? [cloudSnapshot.portfolio, cloudSnapshot.marketScreener]
    : await Promise.all([
      buildSnapshot(live, force),
      live ? buildMarketScreener(limit, force, "ALL") : Promise.resolve({ rows: { KOSPI: [], KOSDAQ: [] }, errors: [] })
    ]);
  const cloudMeta = cloudSnapshot
    ? { dataMode: cloudSnapshot.dataMode ?? null, marketDataAsOf: cloudSnapshot.marketDataAsOf ?? null, pricedAt: cloudSnapshot.generatedAt ?? null }
    : null;
  const marketRows = [
    ...(screener.rows?.KOSPI ?? []),
    ...(screener.rows?.KOSDAQ ?? [])
  ];
  const leaderByCode = new Map(marketRows.filter((row) => row.leader).map((row) => [row.code, row.leader]));
  // While the account does not answer, the holdings on hand may be earlier ones at the prices of then.
  // One without candles cannot be judged: signals.js would take its unknown 3-day change for 0%.
  const held = snapshot.errors?.some(({ type }) => type === "balance") ? []
    : (snapshot.rows ?? []).filter((row) => !row.indicators?.synthetic);
  const holdings = held.map((row) => normalizeSimulationCandidate(row, "holding", leaderByCode.get(row.code) ?? null));
  const market = marketRows.map((row) => normalizeSimulationCandidate(row, "market"));
  return {
    asOf: new Date().toISOString(),
    snapshot,
    screener,
    cloudMeta,
    candidates: dedupeSimulationCandidates([...holdings, ...market])
  };
}

function makeSimulationPosition(candidate, runDate) {
  const targetDays = candidate.category.targetDays || 5;
  const capital = SIM_TRADE_AMOUNT;
  const qty = candidate.price ? capital / candidate.price : 0;
  return {
    id: `${runDate}:${candidate.code}:${candidate.category.key}`,
    code: candidate.code,
    name: candidate.name,
    source: candidate.source,
    sourceLabel: candidate.sourceLabel,
    market: candidate.market,
    category: candidate.category.label,
    categoryKey: candidate.category.key,
    tone: candidate.category.tone,
    entryDate: runDate,
    entryPrice: candidate.price,
    lastDate: runDate,
    lastPrice: candidate.price,
    qty,
    capital,
    targetDays,
    heldDays: 0,
    status: "open",
    pnlPct: 0,
    pnlAmount: 0,
    maxPnlPct: 0,
    minPnlPct: 0,
    liquidityScore: candidate.liquidityScore,
    tradingValueRatio20: candidate.tradingValueRatio20,
    smartMoneyTradingSharePct: candidate.smartMoneyTradingSharePct,
    foreignStreak: candidate.foreignStreak,
    instStreak: candidate.instStreak,
    changeRate: candidate.changeRate,
    changeRate3d: candidate.changeRate3d,
    reasons: candidate.reasons,
    judgement: candidate.judgement,
    riskPlan: candidate.riskPlan,
    leaderScore: candidate.leaderScore,
    leaderGrade: candidate.leaderGrade,
    trendScore: candidate.trendScore,
    relativeStrengthScore: candidate.relativeStrengthScore,
    highRetentionScore: candidate.highRetentionScore,
    persistenceScore: candidate.persistenceScore,
    combinedScore: candidate.combinedScore,
    scoutStatus: candidate.scoutStatus,
    scoutStabilizeScore: candidate.scoutStabilizeScore,
    scoutRiskScore: candidate.scoutRiskScore,
    drawdownFromHighPct: candidate.drawdownFromHighPct,
    cafePass: candidate.cafePass,
    minerviniPass: candidate.minerviniPass,
    leaderReboundPass: candidate.leaderReboundPass
  };
}

async function quoteSimulationOpenPositions(positions, candidateByCode, runDate) {
  return mapLimit(positions, 4, async (position) => {
    const candidate = candidateByCode.get(position.code);
    let price = candidate?.price ?? position.lastPrice;
    let changeRate = candidate?.changeRate ?? null;
    try {
      if (!candidate?.price) {
        const quote = await withRetry(() => fetchQuote(position.code), 2);
        price = quote.price ?? price;
        changeRate = quote.changeRate ?? changeRate;
      }
    } catch {
      // Keep the last known price if the quote fails.
    }
    const pnlPct = position.entryPrice ? ((price / position.entryPrice) - 1) * 100 : 0;
    const pnlAmount = (price - position.entryPrice) * (position.qty ?? 0);
    const heldDays = dateDiffDays(position.entryDate, runDate);
    return {
      ...position,
      lastDate: runDate,
      lastPrice: price,
      changeRate,
      heldDays,
      pnlPct,
      pnlAmount,
      maxPnlPct: Math.max(position.maxPnlPct ?? pnlPct, pnlPct),
      minPnlPct: Math.min(position.minPnlPct ?? pnlPct, pnlPct)
    };
  });
}

function summarizeSimulation(ledger, todayCandidates) {
  const open = ledger.positions.filter((position) => position.status === "open");
  const closed = ledger.closed ?? [];
  const openPnlAmount = open.reduce((sum, item) => sum + (item.pnlAmount ?? 0), 0);
  const openCapital = open.reduce((sum, item) => sum + (item.capital ?? 0), 0);
  const realizedPnlAmount = closed.reduce((sum, item) => sum + (item.pnlAmount ?? 0), 0);
  const realizedCapital = closed.reduce((sum, item) => sum + (item.capital ?? 0), 0);
  const actionable = todayCandidates.filter((candidate) => candidate.category.actionable);
  return {
    openCount: open.length,
    closedCount: closed.length,
    runCount: ledger.runs.length,
    todayActionableCount: actionable.length,
    todayHoldingSignals: todayCandidates.filter((candidate) => candidate.source === "holding" && candidate.category.actionable).length,
    openPnlAmount,
    openPnlPct: openCapital ? (openPnlAmount / openCapital) * 100 : 0,
    realizedPnlAmount,
    realizedPnlPct: realizedCapital ? (realizedPnlAmount / realizedCapital) * 100 : 0,
    winRate: closed.length ? (closed.filter((item) => (item.pnlPct ?? 0) > 0).length / closed.length) * 100 : 0
  };
}

export async function buildSimulation({ record = false, force = false, limit = 100, cloudSnapshot = null } = {}) {
  const runDate = kstDateKey();
  let ledger = readSimulationLedger();
  const collected = await collectSimulationCandidates({ force, limit, cloudSnapshot });
  const candidateByCode = new Map(collected.candidates.map((candidate) => [candidate.code, candidate]));
  const openBefore = ledger.positions.filter((position) => position.status === "open");
  const updatedOpen = await quoteSimulationOpenPositions(openBefore, candidateByCode, runDate);
  const stillOpen = [];
  const newlyClosed = [];
  for (const position of updatedOpen) {
    if (position.heldDays >= position.targetDays) {
      newlyClosed.push({
        ...position,
        status: "closed",
        exitDate: runDate,
        exitPrice: position.lastPrice,
        exitReason: `${position.targetDays}일 관찰 종료`
      });
    } else {
      stillOpen.push(position);
    }
  }
  ledger.positions = stillOpen;
  ledger.closed = [...(ledger.closed ?? []), ...newlyClosed];

  const todayCandidates = collected.candidates.slice(0, 80);
  const actionableToday = collected.candidates
    .filter((candidate) => candidate.category.actionable)
    .sort((a, b) => b.rankScore - a.rankScore)
    .slice(0, 14);

  let opened = [];
  const alreadyRanToday = ledger.runs.some((run) => run.date === runDate);
  // Positions must be opened on the day's confirmed EOD judgement. An
  // intraday snapshot still carries the *previous* session's tier/risk/flags
  // with only prices refreshed, so recording mid-session would both lock in
  // yesterday's verdict and burn the once-per-day slot, silently skipping
  // the real EOD candidates.
  const eodConfirmed = !collected.cloudMeta
    || (collected.cloudMeta.dataMode === "EOD_FULL" && collected.cloudMeta.marketDataAsOf === runDate);
  const skippedReason = record && !alreadyRanToday && !eodConfirmed
    ? `당일 장마감 확정 데이터가 아직 없습니다 (현재 ${collected.cloudMeta?.dataMode ?? "?"} · 기준일 ${collected.cloudMeta?.marketDataAsOf ?? "?"}). 15:50 이후 EOD 갱신 뒤 자동 기록됩니다.`
    : null;
  if (record && !alreadyRanToday && eodConfirmed) {
    const openIds = new Set(ledger.positions.map((position) => `${position.code}:${position.categoryKey}`));
    opened = actionableToday
      .filter((candidate) => !openIds.has(`${candidate.code}:${candidate.category.key}`))
      .slice(0, 10)
      .map((candidate) => makeSimulationPosition(candidate, runDate));
    ledger.positions = [...ledger.positions, ...opened];
    ledger.runs = [
      ...ledger.runs,
      {
        date: runDate,
        asOf: collected.asOf,
        dataMode: collected.cloudMeta?.dataMode ?? "local",
        marketDataAsOf: collected.cloudMeta?.marketDataAsOf ?? null,
        opened: opened.length,
        candidates: actionableToday.length,
        holdingSignals: actionableToday.filter((candidate) => candidate.source === "holding").length
      }
    ];
  }
  ledger = writeSimulationLedger(ledger);
  const alreadyRanTodayAfter = ledger.runs.some((run) => run.date === runDate);
  const open = ledger.positions.filter((position) => position.status === "open").sort((a, b) => (b.pnlPct ?? 0) - (a.pnlPct ?? 0));
  const closed = [...(ledger.closed ?? [])].sort((a, b) => String(b.exitDate ?? "").localeCompare(String(a.exitDate ?? "")) || (b.pnlPct ?? 0) - (a.pnlPct ?? 0));

  return {
    asOf: collected.asOf,
    date: runDate,
    recordedToday: record && !alreadyRanToday && eodConfirmed,
    alreadyRanToday: alreadyRanTodayAfter,
    eodConfirmed,
    skippedReason,
    dataMode: collected.cloudMeta?.dataMode ?? "local",
    marketDataAsOf: collected.cloudMeta?.marketDataAsOf ?? null,
    pricedAt: collected.cloudMeta?.pricedAt ?? null,
    opened,
    summary: summarizeSimulation(ledger, todayCandidates),
    todayCandidates,
    actionableToday,
    open,
    closed: closed.slice(0, 80),
    runs: [...ledger.runs].slice(-30).reverse(),
    errors: [
      ...(collected.snapshot.errors ?? []),
      ...(collected.screener.errors ?? [])
    ].slice(0, 20)
  };
}

// Opens the day's simulated positions right after the EOD full refresh, so
// the ledger fills in without anyone opening the page. buildSimulation is
// idempotent per KST date (ledger.runs), so a manual "오늘 시뮬 기록" press or
// a second full refresh on the same day will not double-open. Fail-soft:
// a simulator problem must never disturb the refresh or the scheduler.
export function recordDailySimulation(reason, cloudSnapshot) {
  buildSimulation({ record: true, cloudSnapshot })
    .then((result) => {
      structuredLog("SIMULATION_RECORDED", {
        reason,
        date: result?.date ?? null,
        alreadyRanToday: result?.alreadyRanToday === true,
        opened: result?.opened?.length ?? 0,
        open: result?.open?.length ?? 0,
        closed: result?.closed?.length ?? 0
      });
    })
    .catch((error) => {
      structuredLog("SIMULATION_RECORD_FAILED", { reason, message: error?.message ?? String(error) });
    });
}

// Builds the KOSPI/KOSDAQ market screener from live data.
import { buildIndicators, classifyHolding } from "../signals.js";
import { buildLeaderDecision, calcLeaderBase, enrichLeaderScores } from "../leader.js";
import { buildStrategyConfirmation } from "../strategy-confirmation.js";
import { deriveSignalDate } from "../ranking-live-tracker.js";
import { buildRelativeStrength20 } from "../relative-strength.js";
import { createStockEasyCache } from "../stockeasy.js";
import { cloudFullDataMode, marketRefreshQualityIssue } from "../cloud-dashboard-runtime.js";
import { FREE_FLOAT_RATES } from "./config.mjs";
import {
  calcThreeDayChangePct,
  fetchHistory,
  fetchInvestorDailyStreak,
  fetchInvestorTrend,
  fetchJudalStreaks,
  fetchMarketCapCandidates,
  fetchQuote,
  fetchTwoYearHistory,
  fetchVolumeRankCandidates,
  mergeCandidates
} from "./market-data.mjs";
import { scheduleRankingLiveMaintenance, scheduleStrategyOosMaintenance } from "./live-trackers.mjs";
import { openDays } from "./open-days.mjs";
import { buildCombinedDecision, calcScoutBase, compareReboundCandidate, enrichScoutScores, scoutSortPriority } from "./scout.mjs";
import { cacheGet, cacheSet } from "./ttl-cache.mjs";
import { avgNumber, kstDateKey, mapLimit, structuredLog, withRetry } from "./util.mjs";

// Supplemental, display-only external-strategy badges. Fail-soft: a
// StockEasy outage must never affect KIS data, Ranking V2, or page render.
export const stockEasyCache = createStockEasyCache({
  log: (message) => structuredLog("STOCKEASY_LOG", { message })
});
let lastRsDiagnostics = { kospiCount: 0, kosdaqCount: 0, valid: 0, missing: 0, universeCodes: new Set() };

export function rsDiagnostics() {
  return lastRsDiagnostics;
}

async function attachScoutAndCombined(rows, limit, force, errors, historyByCode) {
  const analysisBases = await mapLimit(rows, 2, async (row) => {
    try {
      const history = await fetchTwoYearHistory(row.code, force, historyByCode.get(row.code));
      return {
        scout: calcScoutBase(row, history, row.quote),
        leader: calcLeaderBase(row, history, row.quote)
      };
    } catch (error) {
      errors.push({ code: row.code, name: row.name, type: "scout", message: error.message });
      return null;
    }
  });
  const validBases = analysisBases.filter(Boolean).map((item) => item.scout);
  const leaderByCode = new Map(enrichLeaderScores(analysisBases.filter(Boolean).map((item) => item.leader)).map((leader) => [leader.code, leader]));
  const marketStats = Object.fromEntries(["KOSPI", "KOSDAQ"].map((market) => {
    const bases = validBases.filter((row) => row.market === market && row.rankType === "시총" && (row.rank ?? limit + 1) <= limit);
    return [market, {
      avgRet5: avgNumber(bases.map((row) => row.ret5)),
      avgRet20: avgNumber(bases.map((row) => row.ret20)),
      avgDist120: avgNumber(bases.map((row) => row.dist120))
    }];
  }));
  const scoutByCode = new Map(validBases.map((base) => {
    const scout = enrichScoutScores(base, marketStats[base.market] ?? {});
    return [base.code, scout];
  }));

  // RS(20D): supplemental, display-only cross-sectional percentile of ret20
  // within the same per-market universe used for marketStats above. Never
  // read by rankMarketRowsV2 / buildCombinedDecision / tier or sort logic.
  const rs20Universe = ["KOSPI", "KOSDAQ"].flatMap((market) => validBases
    .filter((row) => row.market === market && row.rankType === "시총" && (row.rank ?? limit + 1) <= limit)
    .map((row) => ({ code: row.code, market: row.market, ret20: row.ret20 })));
  const rs20ByCode = buildRelativeStrength20(rs20Universe);
  lastRsDiagnostics = {
    kospiCount: rs20Universe.filter((row) => row.market === "KOSPI").length,
    kosdaqCount: rs20Universe.filter((row) => row.market === "KOSDAQ").length,
    valid: rs20ByCode.size,
    missing: rs20Universe.length - rs20ByCode.size,
    // Full tracked universe (not just the RS top-`limit`-by-market-cap subset)
    // so StockEasy "unmatched" diagnostics don't flag stocks we do track.
    universeCodes: new Set(rows.map((row) => row.code))
  };

  for (const market of ["KOSPI", "KOSDAQ"]) {
    const ranked = rows
      .filter((row) => row.market === market && row.rankType === "시총" && (row.rank ?? limit + 1) <= limit)
      .map((row) => scoutByCode.get(row.code))
      .filter(Boolean)
      .sort((a, b) => scoutSortPriority(b.status) - scoutSortPriority(a.status)
        || b.cheapScore - a.cheapScore
        || b.stabilizeScore - a.stabilizeScore
        || a.riskScore - b.riskScore);
    ranked.forEach((scout, index) => {
      scout.scoutRank = index + 1;
      scout.scoutTotal = ranked.length;
    });
  }

  const combined = rows.map((row) => {
    const scout = scoutByCode.get(row.code) ?? null;
    const leaderBase = leaderByCode.get(row.code) ?? null;
    const combinedDecision = buildCombinedDecision(row, scout);
    const enrichedRow = {
      ...row,
      scout: scout ? {
        rank: scout.scoutRank ?? null,
        total: scout.scoutTotal ?? null,
        status: scout.status,
        stage: scout.stage,
        tone: scout.tone,
        cheapScore: scout.cheapScore,
        stabilizeScore: scout.stabilizeScore,
        riskScore: scout.riskScore,
        riskReasons: scout.riskReasons,
        pricePositionPct: scout.pricePositionPct,
        drawdownFromHighPct: scout.drawdownFromHighPct,
        reboundFromLowPct: scout.reboundFromLowPct,
        high2y: scout.high2y,
        low2y: scout.low2y,
        dataDays: scout.dataDays,
        enoughData: scout.enoughData,
        daysSinceLow: scout.daysSinceLow,
        noNewLow5: scout.noNewLow5,
        slope5: scout.slope5,
        slope20: scout.slope20,
        ret5: scout.ret5,
        ret15: scout.ret15,
        ret20: scout.ret20,
        rs20: rs20ByCode.get(scout.code) ?? null,
        relative5: scout.relative5,
        relative20: scout.relative20,
        dist120: scout.dist120,
        ma120Stage: scout.ma120Stage,
        volumeImproving: scout.volumeImproving,
        reason: scout.reason
      } : null,
      combined: combinedDecision,
      leader: leaderBase ? {
        ...leaderBase,
        decision: buildLeaderDecision(leaderBase, combinedDecision, scout ?? {})
      } : null
    };
    return {
      ...enrichedRow,
      confirmation: buildStrategyConfirmation(enrichedRow),
      stockEasy: stockEasyCache.badgesFor(row.code)
    };
  });

  for (const market of ["KOSPI", "KOSDAQ"]) {
    const reboundRanked = combined
      .filter((row) => row.market === market && row.scout)
      .sort(compareReboundCandidate);
    reboundRanked.forEach((row, index) => {
      row.scout.reboundRank = index + 1;
      row.scout.reboundTotal = reboundRanked.length;
    });
    const ranked = combined
      .filter((row) => row.market === market && row.combined.rankable)
      .sort((a, b) => b.combined.tier - a.combined.tier
        || b.combined.score - a.combined.score
        || b.combined.mainScore - a.combined.mainScore
        || (a.scout?.rank ?? 9999) - (b.scout?.rank ?? 9999));
    ranked.forEach((row, index) => {
      row.combined.rank = index + 1;
      row.combined.total = ranked.length;
    });
    const leaderRanked = combined
      .filter((row) => row.market === market && Number.isFinite(row.leader?.score))
      .sort((a, b) => b.leader.score - a.leader.score
        || b.leader.relativeStrengthScore - a.leader.relativeStrengthScore
        || b.leader.trendScore - a.leader.trendScore);
    leaderRanked.forEach((row, index) => {
      row.leader.rank = index + 1;
      row.leader.total = leaderRanked.length;
    });
  }
  return combined;
}

function sortMarketCandidate(a, b) {
  return Number(Boolean(b.combined?.rankable)) - Number(Boolean(a.combined?.rankable))
    || (b.combined?.tier ?? 0) - (a.combined?.tier ?? 0)
    || (b.combined?.score ?? 0) - (a.combined?.score ?? 0)
    || (b.strategy?.score ?? 0) - (a.strategy?.score ?? 0)
    || b.supply.liquidityScore - a.supply.liquidityScore
    || streakPower(b) - streakPower(a)
    || (b.supply.tradingValueRatio20 ?? 0) - (a.supply.tradingValueRatio20 ?? 0)
    || (b.tradingValue ?? 0) - (a.tradingValue ?? 0);
}

function streakPower(row) {
  const foreign = Math.min(row.supply.foreignStreak ?? 0, 5);
  const inst = Math.min(row.supply.instStreak ?? 0, 5);
  const combo = foreign > 0 && inst > 0 ? 3 : 0;
  return foreign + inst + combo;
}

function summarizeMarketRows(rows) {
  return {
    count: rows.length,
    combinedRanked: rows.filter((row) => row.combined?.rankable).length,
    combinedBuy: rows.filter((row) => (row.combined?.tier ?? 0) >= 4).length,
    f2: rows.filter((row) => row.strategy?.flags?.F2).length,
    f: rows.filter((row) => row.strategy?.flags?.F).length,
    h3: rows.filter((row) => row.strategy?.flags?.H3).length,
    h2: rows.filter((row) => row.strategy?.flags?.H2).length,
    strongLiquidity: rows.filter((row) => row.supply.liquidityScore >= 70).length,
    highTurnover: rows.filter((row) => row.supply.bodyTurnoverPct >= 5).length,
    explosion: rows.filter((row) => (row.supply.tradingValueRatio20 ?? 0) >= 3).length,
    smartMoney: rows.filter((row) => row.supply.smartMoneyBodyPct >= 0.3 || row.supply.smartMoneyTradingSharePct >= 10).length,
    streak: rows.filter((row) => (row.supply.foreignStreak ?? 0) >= 2 || (row.supply.instStreak ?? 0) >= 2).length,
    comboStreak: rows.filter((row) => (row.supply.foreignStreak ?? 0) >= 2 && (row.supply.instStreak ?? 0) >= 2).length
  };
}

export async function buildMarketScreener(limit = 100, force = false, marketFilter = "ALL") {
  const normalizedMarket = ["KOSPI", "KOSDAQ"].includes(marketFilter) ? marketFilter : "ALL";
  const cacheKey = `market-screener:${normalizedMarket}:${limit}`;
  const cached = force ? null : cacheGet(cacheKey, 1000 * 60 * 30);
  if (cached) {
    if (normalizedMarket === "ALL") scheduleRankingLiveMaintenance();
    if (normalizedMarket === "ALL") scheduleStrategyOosMaintenance();
    return cached;
  }
  if (!force && normalizedMarket !== "ALL") {
    const allCached = cacheGet(`market-screener:ALL:${limit}`, 1000 * 60 * 30);
    if (allCached) {
      const marketRows = allCached.rows?.[normalizedMarket] ?? [];
      return cacheSet(cacheKey, {
        ...allCached,
        market: normalizedMarket,
        rows: {
          KOSPI: normalizedMarket === "KOSPI" ? marketRows : [],
          KOSDAQ: normalizedMarket === "KOSDAQ" ? marketRows : []
        },
        summary: {
          kospi: summarizeMarketRows(normalizedMarket === "KOSPI" ? marketRows : []),
          kosdaq: summarizeMarketRows(normalizedMarket === "KOSDAQ" ? marketRows : [])
        }
      });
    }
  }
  const startedAt = new Date();
  const errors = [];
  const judal = await fetchJudalStreaks();
  const markets = normalizedMarket === "ALL" ? ["KOSPI", "KOSDAQ"] : [normalizedMarket];
  const candidateGroups = await Promise.all(markets.map(async (market) => {
    const volumeExtra = Math.min(30, limit);
    const [marketCap, volume] = await Promise.all([
      fetchMarketCapCandidates(market, limit),
      fetchVolumeRankCandidates(market, limit)
    ]);
    return mergeCandidates(marketCap, volume, limit + volumeExtra);
  }));
  const candidates = candidateGroups.flat();
  const historyByCode = new Map();

  const screenerConcurrency = Math.min(5, Math.max(1, Number(process.env.SCREENER_CONCURRENCY || 5)));
  const rows = await mapLimit(candidates, screenerConcurrency, async (candidate) => {
    let quote = null;
    let history = null;
    let investor = null;
    try {
      quote = await withRetry(() => fetchQuote(candidate.code, force));
    } catch (error) {
      errors.push({ code: candidate.code, name: candidate.name, type: "quote", message: error.message });
    }
    if (quote?.price) {
      try {
        history = await withRetry(() => fetchHistory(candidate.code, force));
        historyByCode.set(candidate.code, history);
      } catch (error) {
        errors.push({ code: candidate.code, name: candidate.name, type: "history", message: error.message });
      }
      try {
        investor = await withRetry(() => fetchInvestorTrend(candidate.code, quote.price, quote));
      } catch (error) {
        errors.push({ code: candidate.code, name: candidate.name, type: "investor", message: error.message });
      }
      try {
        const streak = await withRetry(() => fetchInvestorDailyStreak(candidate.code, quote.price, investor ?? {}));
        investor = {
          ...(investor ?? {}),
          ...streak,
          foreignStreak: Math.max(streak.foreignStreak ?? 0, judal.foreign?.[candidate.code] ?? 0),
          instStreak: Math.max(streak.instStreak ?? 0, judal.fund?.[candidate.code] ?? 0)
        };
      } catch (error) {
        const expectedTimeLimit = /TIME LIMIT/i.test(error.message);
        investor = {
          ...(investor ?? {}),
          foreignStreak: judal.foreign?.[candidate.code] ?? 0,
          instStreak: judal.fund?.[candidate.code] ?? 0,
          investorAmountSource: investor?.available ? "estimate" : "judal-fallback",
          available: Boolean(investor?.available || judal.foreign?.[candidate.code] || judal.fund?.[candidate.code])
        };
        if (!expectedTimeLimit) {
          errors.push({ code: candidate.code, name: candidate.name, type: "investor-streak", message: error.message });
        }
      }
    }

    const price = quote?.price ?? 0;
    const indicators = { ...buildIndicators(history ?? []), synthetic: !history };
    const changeRate3d = calcThreeDayChangePct(history ?? [], price);
    const analyzed = classifyHolding({
      name: candidate.name,
      code: candidate.code,
      qty: 0,
      avgPrice: price,
      fallbackPrice: price,
      freeFloatRate: FREE_FLOAT_RATES[candidate.code] ?? null,
      price,
      changeRate3d,
      quote,
      investor,
      program: null,
      execution: null,
      judal: null,
      indicators,
      live: Boolean(quote?.price)
    }, 1, { mode: "중립" });
    return {
      market: candidate.market,
      rank: candidate.rank,
      rankType: candidate.rankType,
      code: candidate.code,
      name: candidate.name,
      price,
      quote,
      live: Boolean(quote?.price),
      changeRate: quote?.changeRate ?? null,
      changeRate3d,
      tradingValue: quote?.tradingValue ?? null,
      marketCap: quote?.marketCap ?? null,
      indicators,
      supply: analyzed.supply,
      investor,
      nakju: analyzed.nakju,
      strategy: analyzed.strategy,
      riskPlan: analyzed.riskPlan,
      judgement: analyzed.judgement,
      action: analyzed.action,
      tone: analyzed.tone,
      reasons: analyzed.reasons
    };
  });

  const combinedRows = await attachScoutAndCombined(rows, limit, force, errors, historyByCode);
  const byMarket = {
    KOSPI: combinedRows.filter((row) => row.market === "KOSPI").sort(sortMarketCandidate),
    KOSDAQ: combinedRows.filter((row) => row.market === "KOSDAQ").sort(sortMarketCandidate)
  };
  const signalDate = deriveSignalDate(historyByCode);
  const payload = {
    asOf: new Date().toISOString(),
    marketDataAsOf: signalDate,
    limit,
    market: normalizedMarket,
    errors,
    rows: byMarket,
    summary: {
      kospi: summarizeMarketRows(byMarket.KOSPI),
      kosdaq: summarizeMarketRows(byMarket.KOSDAQ)
    }
  };
  const cachedPayload = cacheSet(cacheKey, payload);
  if (normalizedMarket === "ALL") {
    const qualityIssue = marketRefreshQualityIssue(payload, {
      minMarketRows: process.env.CLOUD_MIN_MARKET_ROWS || 80,
      minLiveRatio: process.env.CLOUD_MIN_LIVE_RATIO || 0.9,
      minRankedRows: 50
    });
    // A refresh on a closed day also ends in an official close, but only today's may be recorded.
    const eodConfirmed = signalDate === kstDateKey(startedAt)
      && cloudFullDataMode({ tradingDate: signalDate, date: startedAt, openDays: openDays.days() }) === "EOD_FULL";
    if (qualityIssue) {
      structuredLog("OOS_SNAPSHOT_SKIPPED_QUALITY", { reason: qualityIssue, signalDate });
      scheduleRankingLiveMaintenance();
      scheduleStrategyOosMaintenance();
    } else if (eodConfirmed) {
      scheduleRankingLiveMaintenance({ payload, historyByCode, record: true });
      scheduleStrategyOosMaintenance({ payload, historyByCode, record: true });
    } else {
      structuredLog("OOS_SNAPSHOT_SKIPPED_INTRADAY", { signalDate });
      scheduleRankingLiveMaintenance();
      scheduleStrategyOosMaintenance();
    }
  }
  return cachedPayload;
}

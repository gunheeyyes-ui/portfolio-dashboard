// Rebound ("scout") and combined scoring. Pure functions, no I/O.
import { avgNumber, clamp, hasPositiveQuoteValue, medianNumber } from "./util.mjs";

function screenerOverheat(row) {
  const dayChange = row.changeRate ?? row.strategy?.dayChangePct ?? 0;
  const change3d = row.changeRate3d ?? row.strategy?.change3dPct ?? 0;
  return Boolean(row.strategy?.overheat) || dayChange >= 10 || change3d >= 12;
}

export function scoutSortPriority(status) {
  return {
    "1차 매수 검토": 5,
    "하락 정지 확인": 4,
    "정찰병 1주": 3,
    "관찰 목록": 2,
    "추가매수 금지": 1
  }[status] ?? 0;
}

function reboundRiskBand(riskScore) {
  const risk = Number(riskScore ?? 100);
  if (risk <= 35) return 0;
  if (risk <= 50) return 1;
  if (risk < 65) return 2;
  return 3;
}

export function compareReboundCandidate(a, b) {
  const aScout = a.scout ?? a;
  const bScout = b.scout ?? b;
  const leaderPower = { A: 4, B: 3, C: 2, D: 1, "계산불가": 0 };
  const boundedDrawdown = (value) => Math.min(Math.max(Math.abs(Math.min(Number(value ?? 0), 0)), 0), 40);
  return reboundRiskBand(aScout.riskScore) - reboundRiskBand(bScout.riskScore)
    || Number(bScout.stabilizeScore ?? 0) - Number(aScout.stabilizeScore ?? 0)
    || (leaderPower[b.leader?.grade] ?? 0) - (leaderPower[a.leader?.grade] ?? 0)
    || boundedDrawdown(bScout.drawdownFromHighPct) - boundedDrawdown(aScout.drawdownFromHighPct)
    || Number(b.supply?.liquidityScore ?? 0) - Number(a.supply?.liquidityScore ?? 0)
    || Number(aScout.riskScore ?? 100) - Number(bScout.riskScore ?? 100);
}

export function buildCombinedDecision(row, scout) {
  const flags = row.strategy?.flags ?? {};
  const supply = row.supply ?? {};
  const completeData = hasPositiveQuoteValue(row.price)
    && hasPositiveQuoteValue(supply.tradingValue)
    && hasPositiveQuoteValue(supply.marketCap);
  const overheat = screenerOverheat(row);
  const scoutRisk = scout?.riskScore ?? 50;
  const blocked = !completeData || Boolean(flags.I) || overheat || scoutRisk >= 65;
  const strategySignal = Boolean(flags.R || flags.F || flags.F2 || flags.B || flags.C || flags.H3);

  let strategyPoints = 0;
  if (flags.R) strategyPoints = 25;
  else if (flags.F2) strategyPoints = 22;
  else if (flags.F) strategyPoints = 18;
  else if (flags.B && (supply.liquidityScore ?? 0) >= 50) strategyPoints = 13;
  else if (flags.H3) strategyPoints = 11;
  else if (flags.C) strategyPoints = 8;

  const liquidityPoints = clamp((supply.liquidityScore ?? 0) / 100, 0, 1) * 20;
  let supplyPoints = 0;
  if ((supply.totalNetAmount ?? 0) > 0) supplyPoints += 4;
  supplyPoints += clamp((supply.foreignStreak ?? 0) / 3, 0, 1) * 4;
  supplyPoints += clamp((supply.instStreak ?? 0) / 3, 0, 1) * 4;
  if ((supply.smartMoneyBodyPct ?? 0) >= 0.3 || (supply.smartMoneyTradingSharePct ?? 0) >= 10) supplyPoints += 3;

  let technicalPoints = 0;
  if (row.strategy?.vwapRecovered ?? row.nakju?.vwapRecovered) technicalPoints += 4;
  const change3d = row.changeRate3d ?? row.strategy?.change3dPct ?? 0;
  if (change3d >= -8 && change3d <= 5) technicalPoints += 3;
  if (row.nakju?.bullishTurn) technicalPoints += 3;

  const mainScore = Math.round(clamp(strategyPoints + liquidityPoints + supplyPoints + technicalPoints, 0, 70));
  const scoutScore = scout
    ? Math.round(clamp((scout.stabilizeScore ?? 0) * 0.15 + (100 - scoutRisk) * 0.10 + (scout.cheapScore ?? 0) * 0.05, 0, 30))
    : 0;
  const score = Math.round(clamp(mainScore + scoutScore, 0, 100));
  const rankable = !blocked && (strategySignal || score >= 40);

  let label = "관망";
  let tone = "hold";
  let tier = 1;
  let reason = "종합 매수조건 부족";
  if (!completeData) {
    label = "계산불가";
    tone = "danger";
    tier = 0;
    reason = "시세·거래 데이터 부족";
  } else if (flags.I || scoutRisk >= 65) {
    label = "매수보류";
    tone = "danger";
    tier = 0;
    reason = flags.I ? "급락 미회복" : "정찰병 위험 높음";
  } else if (overheat) {
    label = "추격주의";
    tone = "danger";
    tier = 0;
    reason = "당일 또는 3일 급등";
  } else if (flags.R && score >= 60) {
    label = "종합 최우선";
    tone = "buy";
    tier = 5;
    reason = "엄격 눌림·수급·정찰 조건";
  } else if ((flags.F2 || flags.F) && score >= 50) {
    label = "종합 분할후보";
    tone = "buy";
    tier = 4;
    reason = flags.F2 ? "눌림과 연속수급 확인" : "눌림과 순매수 확인";
  } else if (flags.H3) {
    label = "단기 특수";
    tone = "hold";
    tier = 3;
    reason = "강수급 낙주, 단기만";
  } else if (rankable) {
    label = "관심 관찰";
    tone = "hold";
    tier = 2;
    reason = "일부 조건만 충족";
  }

  return {
    score,
    mainScore,
    scoutScore,
    strategyPoints: Math.round(strategyPoints),
    liquidityPoints: Math.round(liquidityPoints),
    supplyPoints: Math.round(supplyPoints),
    technicalPoints: Math.round(technicalPoints),
    label,
    tone,
    tier,
    rankable,
    blocked,
    reason
  };
}

function maAt(closes, period, endExclusive = closes.length) {
  if (endExclusive < period) return null;
  return avgNumber(closes.slice(endExclusive - period, endExclusive));
}

function slopePct(closes, period, lag = 5) {
  const now = maAt(closes, period);
  const prev = maAt(closes, period, closes.length - lag);
  return now && prev ? ((now / prev) - 1) * 100 : null;
}

function returnPctFrom(closes, days) {
  if (closes.length <= days) return null;
  const base = closes.at(-1 - days);
  const latest = closes.at(-1);
  return base && latest ? ((latest / base) - 1) * 100 : null;
}

function countDaysSinceLatestLow(rows) {
  if (!rows.length) return null;
  let low = Infinity;
  let lowIndex = -1;
  rows.forEach((row, index) => {
    if (Number.isFinite(row.close) && row.close <= low) {
      low = row.close;
      lowIndex = index;
    }
  });
  return lowIndex >= 0 ? rows.length - 1 - lowIndex : null;
}

function volumeProfile(rows) {
  const recent = rows.slice(-20);
  const up = [];
  const down = [];
  for (let i = 1; i < recent.length; i += 1) {
    const prev = recent[i - 1];
    const row = recent[i];
    if (!Number.isFinite(row.volume) || !Number.isFinite(row.close) || !Number.isFinite(prev.close)) continue;
    if (row.close >= prev.close) up.push(row.volume);
    else down.push(row.volume);
  }
  return {
    upAvg: avgNumber(up),
    downAvg: avgNumber(down),
    improving: avgNumber(up) !== null && avgNumber(down) !== null ? avgNumber(up) > avgNumber(down) : false
  };
}

function maStage(dist120) {
  if (!Number.isFinite(dist120)) return "데이터 부족";
  if (dist120 <= -25) return "장기선 크게 아래";
  if (dist120 <= -15) return "장기선 아래";
  if (dist120 <= -5) return "하락 둔화 구간";
  if (dist120 <= 5) return "장기선 회복 근처";
  return "장기선 위";
}

export function calcScoutBase(candidate, history, quote) {
  const rows = history.filter((row) => Number.isFinite(row.close));
  const closes = rows.map((row) => row.close);
  const quotedPrice = Number(quote?.price);
  const latest = quotedPrice > 0 ? quotedPrice : (closes.at(-1) ?? 0);
  const high2y = Math.max(...closes);
  const low2y = Math.min(...closes);
  const median2y = medianNumber(closes);
  const rawPricePositionPct = high2y > low2y ? ((latest - low2y) / (high2y - low2y)) * 100 : null;
  const pricePositionPct = Number.isFinite(rawPricePositionPct) ? clamp(rawPricePositionPct, 0, 100) : null;
  const drawdownFromHighPct = high2y ? ((latest / high2y) - 1) * 100 : null;
  const reboundFromLowPct = low2y ? ((latest / low2y) - 1) * 100 : null;
  const medianGapPct = median2y ? ((latest / median2y) - 1) * 100 : null;
  const ma5 = maAt(closes, 5);
  const ma20 = maAt(closes, 20);
  const ma60 = maAt(closes, 60);
  const ma120 = maAt(closes, 120);
  const dist5 = ma5 ? ((latest / ma5) - 1) * 100 : null;
  const dist20 = ma20 ? ((latest / ma20) - 1) * 100 : null;
  const dist60 = ma60 ? ((latest / ma60) - 1) * 100 : null;
  const dist120 = ma120 ? ((latest / ma120) - 1) * 100 : null;
  const slope5 = slopePct(closes, 5);
  const slope20 = slopePct(closes, 20);
  const slope60 = slopePct(closes, 60);
  const slope120 = slopePct(closes, 120);
  const daysSinceLow = countDaysSinceLatestLow(rows);
  const vol = volumeProfile(rows);
  const ret5 = returnPctFrom(closes, 5);
  const ret15 = returnPctFrom(closes, 15);
  const ret20 = returnPctFrom(closes, 20);
  const volatility20 = (() => {
    const rets = [];
    for (let i = Math.max(1, closes.length - 20); i < closes.length; i += 1) {
      if (closes[i - 1]) rets.push(((closes[i] / closes[i - 1]) - 1) * 100);
    }
    const mean = avgNumber(rets) ?? 0;
    return rets.length ? Math.sqrt(avgNumber(rets.map((value) => (value - mean) ** 2)) ?? 0) : null;
  })();

  return {
    market: candidate.market,
    rank: candidate.rank,
    rankType: candidate.rankType,
    code: candidate.code,
    name: candidate.name,
    price: latest,
    changeRate: quote?.changeRate ?? null,
    marketCap: quote?.marketCap ?? null,
    dataDays: rows.length,
    enoughData: rows.length >= 360,
    high2y,
    low2y,
    median2y,
    pricePositionPct,
    drawdownFromHighPct,
    reboundFromLowPct,
    medianGapPct,
    ma5,
    ma20,
    ma60,
    ma120,
    dist5,
    dist20,
    dist60,
    dist120,
    slope5,
    slope20,
    slope60,
    slope120,
    daysSinceLow,
    noNewLow5: Number.isFinite(daysSinceLow) ? daysSinceLow >= 5 : false,
    ret5,
    ret15,
    ret20,
    volumeUpDownRatio: vol.upAvg && vol.downAvg ? vol.upAvg / vol.downAvg : null,
    volumeImproving: vol.improving,
    volatility20
  };
}

export function enrichScoutScores(row, marketStats) {
  const relative5 = Number.isFinite(row.ret5) && Number.isFinite(marketStats.avgRet5) ? row.ret5 - marketStats.avgRet5 : null;
  const relative20 = Number.isFinite(row.ret20) && Number.isFinite(marketStats.avgRet20) ? row.ret20 - marketStats.avgRet20 : null;
  const relativeDist120 = Number.isFinite(row.dist120) && Number.isFinite(marketStats.avgDist120) ? row.dist120 - marketStats.avgDist120 : null;
  const lowPriceScore = clamp((30 - (row.pricePositionPct ?? 100)) / 30, 0, 1) * 40;
  const drawdownScore = clamp((Math.abs(row.drawdownFromHighPct ?? 0) - 15) / 35, 0, 1) * 30;
  const medianGapScore = clamp(Math.abs(Math.min(row.medianGapPct ?? 0, 0)) / 35, 0, 1) * 15;
  const dataScore = row.enoughData ? 15 : 5;
  const cheapScore = Math.round(lowPriceScore + drawdownScore + medianGapScore + dataScore);

  const noLowScore = clamp((row.daysSinceLow ?? 0) / 20, 0, 1) * 25;
  const slope5Score = (row.slope5 ?? -1) > 0 ? 20 : clamp((row.slope5 ?? -5) + 5, 0, 5) / 5 * 8;
  const slope20Score = (row.slope20 ?? -1) > 0 ? 20 : clamp((row.slope20 ?? -5) + 5, 0, 5) / 5 * 8;
  const relativeScore = clamp(((relative20 ?? -10) + 8) / 16, 0, 1) * 20;
  const volumeScore = row.volumeImproving ? 15 : clamp(((row.volumeUpDownRatio ?? 0) - 0.8) / 0.7, 0, 1) * 8;
  const stabilizeScore = Math.round(noLowScore + slope5Score + slope20Score + relativeScore + volumeScore);

  let riskScore = 15;
  const riskReasons = ["하락 원인 미확인"];
  if (Number.isFinite(relativeDist120) && relativeDist120 <= -12) {
    riskScore += 15;
    riskReasons.push("시장 대비 120일선 괴리 과도");
  }
  if (Number.isFinite(relative20) && relative20 <= -8) {
    riskScore += 15;
    riskReasons.push("20일 시장 대비 약세");
  }
  if ((row.volatility20 ?? 0) >= 5) {
    riskScore += 10;
    riskReasons.push("변동성 급증");
  }
  if ((row.daysSinceLow ?? 0) < 3) {
    riskScore += 15;
    riskReasons.push("최근 신저가 반복");
  }
  if (!row.enoughData) {
    riskScore += 15;
    riskReasons.push("2년 데이터 부족");
  }
  riskScore = Math.round(clamp(riskScore, 0, 100));

  let status = "관찰 목록";
  let stage = 0;
  let tone = "hold";
  const scoutCheap = (row.pricePositionPct ?? 100) <= 30 && (row.drawdownFromHighPct ?? 0) <= -20;
  const watchCheap = (row.pricePositionPct ?? 100) <= 40 && (row.drawdownFromHighPct ?? 0) <= -15;

  if (riskScore >= 65) {
    status = "추가매수 금지";
    stage = 5;
    tone = "danger";
  } else if (scoutCheap && stabilizeScore >= 65 && riskScore <= 35) {
    status = "1차 매수 검토";
    stage = 3;
    tone = "buy";
  } else if (scoutCheap && stabilizeScore >= 45 && riskScore <= 50) {
    status = "하락 정지 확인";
    stage = 2;
    tone = "watch";
  } else if (scoutCheap && riskScore <= 60) {
    status = "정찰병 1주";
    stage = 1;
    tone = "buy";
  } else if (watchCheap) {
    status = "관찰 목록";
    stage = 0;
    tone = "hold";
  }

  const reason = [
    `2년 위치 하위 ${Math.round(row.pricePositionPct ?? 0)}%`,
    `고점 대비 ${Math.round((row.drawdownFromHighPct ?? 0) * 10) / 10}%`,
    row.noNewLow5 ? "5일 신저가 미갱신" : "저점 확인 필요",
    Number.isFinite(relative20) ? `시장대비 20일 ${Math.round(relative20 * 10) / 10}%p` : null
  ].filter(Boolean);

  return {
    ...row,
    relative5,
    relative20,
    relativeDist120,
    cheapScore,
    stabilizeScore,
    riskScore,
    riskReasons,
    status,
    stage,
    tone,
    ma120Stage: maStage(row.dist120),
    scoutQty: row.price > 0 ? 1 : 0,
    scoutAmount: row.price,
    reason
  };
}

export function summarizeScoutRows(rows) {
  return {
    count: rows.length,
    scout: rows.filter((row) => row.status === "정찰병 1주").length,
    add: rows.filter((row) => row.status === "1차 매수 검토").length,
    stabilize: rows.filter((row) => row.status === "하락 정지 확인").length,
    avoid: rows.filter((row) => row.status === "추가매수 금지").length,
    avgCheap: avgNumber(rows.map((row) => row.cheapScore)) ?? 0,
    avgStabilize: avgNumber(rows.map((row) => row.stabilizeScore)) ?? 0,
    avgRisk: avgNumber(rows.map((row) => row.riskScore)) ?? 0
  };
}

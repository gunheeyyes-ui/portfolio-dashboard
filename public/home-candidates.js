// Home shortlist (🔥 핵심 / ⭐ 강한). Pure: no DOM, no fetch. The server's radar
// digest imports this file too, so browser-only code must stay out of it.
import { buildStrategyCandidates } from "./strategy-candidate-engine.js";
import {
  buildEntryReviewCandidates,
  mergeEntryCandidates
} from "./entry-review-candidates.js";
import { numberOrNull } from "./lib/num.js";

function actualRow(item) {
  const feature = item.feature ?? {};
  const row = item.row ?? {};
  if (feature.actionable !== true) return null;
  return {
    code: String(feature.code ?? ""),
    name: feature.name ?? "",
    market: feature.market ?? "",
    source: "market",
    sourceLabel: feature.market ?? "시장",
    price: numberOrNull(feature.signalPrice),
    changeRate: numberOrNull(row.changeRate ?? row.quote?.changeRate ?? row.strategy?.dayChangePct),
    changeRate3d: numberOrNull(row.changeRate3d ?? row.strategy?.change3dPct),
    drawdownFromHighPct: numberOrNull(feature.drawdownPct),
    liquidityScore: numberOrNull(feature.liquidityScore),
    foreignStreak: numberOrNull(feature.foreignStreak),
    instStreak: numberOrNull(feature.institutionStreak),
    leaderScore: numberOrNull(feature.leaderScore),
    leaderGrade: feature.leaderGrade ?? null,
    leaderRank: numberOrNull(feature.leaderRank),
    timingScore: numberOrNull(feature.combinedScore),
    rs20: numberOrNull(feature.rs20),
    scoutRiskScore: numberOrNull(feature.riskScore),
    scoutStabilizeScore: numberOrNull(feature.stabilizeScore),
    strategyCount: item.matches?.length ?? 0,
    axisCount: item.axesAll?.length ?? 0,
    axisLabels: (item.axesAll ?? []).map((axis) => axis.label),
    cafePass: feature.cafe === true,
    minerviniPass: feature.mtt === true,
    leaderReboundPass: feature.leaderRebound === true,
    judgement: row.judgement ?? "",
    reasons: Array.isArray(row.reasons) ? row.reasons.slice(0, 6) : [],
    category: {
      key: feature.simCategory ?? "actual",
      label: feature.simCategoryLabel ?? "실제진입",
      actionable: true
    }
  };
}

function enrichHomeCandidate(row, item) {
  const sourceRow = item?.row ?? {};
  const feature = item?.feature ?? {};
  const stockEasy = sourceRow.stockEasy ?? {};
  return {
    ...row,
    rankingV2Tier: numberOrNull(feature.rankingV2Tier),
    rankingV2Rank: numberOrNull(feature.rankingV2Rank),
    scoutRank: numberOrNull(feature.scoutRank),
    reboundLabel: sourceRow.confirmation?.reboundState?.label ?? feature.scoutStatus ?? null,
    seMomentum: stockEasy.seMomentum === true,
    sePeak: stockEasy.sePeak === true,
    seValue: stockEasy.seValue === true
  };
}

export function buildHomeEntryCandidates(payload) {
  const items = buildStrategyCandidates(payload);
  const actual = items.map(actualRow).filter(Boolean);
  const review = buildEntryReviewCandidates(items);
  const itemByCode = new Map(items.map((item) => [String(item.feature?.code ?? ""), item]));
  return mergeEntryCandidates(actual, review)
    .map((row) => enrichHomeCandidate(row, itemByCode.get(String(row.code))))
    .filter((row) => row.coreCandidate || row.strongCandidate);
}

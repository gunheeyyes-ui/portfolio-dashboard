// Independent AI review of the home shortlist. Display only: it never changes
// the candidate order or any score.
import { fetchJson, postJson } from "./lib/api.js";
import { escapeHtml, numberOrNull as num } from "./lib/format.js";
import { allRows, signalDateOf } from "./lib/market-data.js";

const VERDICT_LABELS = {
  STRONG_POSITIVE: "강한 긍정",
  POSITIVE: "긍정",
  NEUTRAL: "중립",
  NEGATIVE: "부정",
  REJECT: "제외"
};
const CAUTION_VERDICTS = new Set(["NEGATIVE", "REJECT"]);

const state = {
  status: null,
  requestedKey: null,
  reviews: new Map(),
  meta: null,
  inFlight: false,
  // Arguments of the newest call that came in while a review was running.
  queued: null,
  failed: false
};

export function aiReviewDisabled() {
  return state.status !== null && !state.status.enabled;
}

function reviewedCount() {
  return state.status?.maxCandidates ?? 5;
}

function verdictLabel(review) {
  return escapeHtml(VERDICT_LABELS[review.verdict] ?? review.verdict);
}

export function aiReviewModel() {
  return state.meta?.model ?? "";
}

export function reviewBadgeHtml(code, index) {
  if (aiReviewDisabled() || index >= reviewedCount()) return "";
  const review = state.reviews.get(code);
  if (review) return `AI ${verdictLabel(review)}`;
  return state.inFlight ? "AI 검토 중" : state.failed ? "AI 검토 실패" : "AI 대기";
}

function missingReviewText(index) {
  if (aiReviewDisabled()) return "AI 검토가 꺼져 있습니다. 서버에 API 키를 넣으면 켜집니다.";
  if (index >= reviewedCount()) return `AI는 위에서 ${reviewedCount()}번째 종목까지만 검토합니다.`;
  if (state.inFlight) return "AI가 검토하고 있습니다. 1분쯤 걸릴 수 있습니다.";
  if (state.failed) return "AI 검토를 받지 못했습니다. 화면을 다시 열면 한 번 더 요청합니다.";
  return "AI 검토를 기다리고 있습니다.";
}

export function reviewDetailHtml(code, index) {
  const review = state.reviews.get(code);
  if (!review) return `<h3>AI 검토</h3><p class="muted">${missingReviewText(index)}</p>`;
  const risks = (review.key_risks ?? []).map(escapeHtml).join(", ") || "따로 짚은 위험이 없습니다.";
  return `
    <h3>AI 검토 <span class="chip ${CAUTION_VERDICTS.has(review.verdict) ? "caution" : ""}">${verdictLabel(review)}</span> <small>확신 ${escapeHtml(review.confidence)}</small></h3>
    <p>${escapeHtml(review.summary)}</p>
    <dl class="detail-ai">
      <dt>좋게 보는 이유</dt><dd>${escapeHtml(review.bull_case)}</dd>
      <dt>나쁘게 보는 이유</dt><dd>${escapeHtml(review.bear_case)}</dd>
      <dt>위험</dt><dd>${risks}</dd>
      <dt>이러면 틀린 판단</dt><dd>${escapeHtml(review.invalidation)}</dd>
    </dl>
    <p class="muted"><small>AI의 별도 의견입니다. 확신은 0~100이고, 순위와 점수에는 반영되지 않습니다.</small></p>`;
}

function candidateFromSource(source, row) {
  return {
    code: String(source.code ?? ""),
    name: source.name ?? "",
    market: source.market ?? null,
    candidateLabel: row.coreCandidate ? "core" : "strong",
    candidateDisplay: row.coreCandidate ? "🔥핵심" : "⭐강한",
    price: num(source.price ?? source.quote?.price),
    changeRate: num(source.changeRate ?? source.quote?.changeRate ?? source.strategy?.dayChangePct),
    changeRate3d: num(source.changeRate3d ?? source.strategy?.change3dPct),
    drawdownFromHighPct: num(source.scout?.drawdownFromHighPct),
    leader: {
      grade: source.leader?.grade ?? null,
      score: num(source.leader?.score),
      rank: num(source.leader?.rank)
    },
    timing: {
      score: num(source.combined?.score),
      label: source.combined?.label ?? null
    },
    rs20: num(source.scout?.rs20),
    strategyConsensus: `${row.strategyCount}전략·${row.axisCount}계열`,
    rebound: `T${row.rankingV2Tier ?? "-"}우${row.rankingV2Rank ?? "-"}후${row.scoutRank ?? "-"}`,
    risk: num(source.scout?.riskScore),
    stabilize: num(source.scout?.stabilizeScore),
    supply: {
      liquidityScore: num(source.supply?.liquidityScore),
      foreignStreak: num(source.supply?.foreignStreak),
      institutionStreak: num(source.supply?.instStreak),
      totalNetAmount: num(source.supply?.totalNetAmount),
      smartMoneyTradingSharePct: num(source.supply?.smartMoneyTradingSharePct)
    },
    confirmations: {
      cafe: source.confirmation?.cafePass === true,
      mtt: source.confirmation?.minerviniPass === true,
      leaderRebound: source.confirmation?.leaderReboundPass === true
    },
    judgement: source.judgement ?? "",
    reasons: Array.isArray(source.reasons) ? source.reasons.slice(0, 6) : []
  };
}

// onUpdate runs whenever the badges need repainting.
export async function reviewCandidates(rows, payload, onUpdate) {
  let status;
  try {
    status = state.status ??= await fetchJson("/api/ai-review/status", { timeoutMs: 8000 });
  } catch {
    return onUpdate();
  }
  if (!status.enabled) return onUpdate();

  const signalDate = signalDateOf(payload);
  const selected = rows.slice(0, status.maxCandidates ?? 5);
  // The server caches one review set per date + code order, so the same key costs nothing.
  const requestedKey = `${signalDate}|${selected.map((row) => row.code).join(",")}`;
  if (state.inFlight) {
    state.queued = [rows, payload, onUpdate];
    return onUpdate();
  }
  if (!selected.length || state.requestedKey === requestedKey) return onUpdate();

  state.requestedKey = requestedKey;
  state.inFlight = true;
  state.failed = false;
  state.reviews = new Map();
  onUpdate();
  try {
    const byCode = new Map(allRows(payload).map((row) => [String(row.code ?? ""), row]));
    const candidates = selected
      .filter((row) => byCode.has(row.code))
      .map((row) => candidateFromSource(byCode.get(row.code), row));
    if (!candidates.length) throw new Error("AI 검토 대상 데이터를 찾지 못했습니다.");
    const result = await postJson("/api/ai-review", {
      signalDate,
      marketDataAsOf: payload.marketDataAsOf || signalDate,
      dataMode: payload.dataMode || payload.cloud?.dataMode || null,
      candidates
    }, { timeoutMs: 70000, errorText: "AI 검토 실패" });
    state.reviews = new Map((result.reviews ?? []).map((review) => [review.code, review]));
    state.meta = result;
  } catch (error) {
    console.warn("[home-ai-review]", error);
    state.failed = true;
  } finally {
    state.inFlight = false;
    onUpdate();
  }
  const { queued } = state;
  state.queued = null;
  if (queued) await reviewCandidates(...queued);
}

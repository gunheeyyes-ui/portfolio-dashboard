// Independent AI review of the home shortlist. Display only: it never changes
// the candidate order or any score.
import { fetchJson, postJson } from "./lib/api.js";
import { escapeHtml, numberOrNull as num } from "./lib/format.js";
import { allRows, signalDateOf } from "./lib/market-data.js";

const VERDICT_LABELS = {
  STRONG_POSITIVE: ["강한긍정", "strong-positive"],
  POSITIVE: ["긍정", "positive"],
  NEUTRAL: ["중립", "neutral"],
  NEGATIVE: ["부정", "negative"],
  REJECT: ["제외", "reject"]
};

const state = {
  status: null,
  requestedKey: null,
  reviews: new Map(),
  names: new Map(),
  meta: null,
  inFlight: false,
  // Arguments of the newest call that came in while a review was running.
  queued: null,
  error: null
};

export function aiReviewDisabled() {
  return state.status !== null && !state.status.enabled;
}

export function reviewBadgeHtml(code, index) {
  if (aiReviewDisabled() || index >= (state.status?.maxCandidates ?? 5)) return "";
  const review = state.reviews.get(code);
  if (review) {
    const [label, cls] = VERDICT_LABELS[review.verdict] ?? [review.verdict, "neutral"];
    return `<button class="ai-review-btn ${cls}" type="button" data-ai-review-code="${escapeHtml(code)}" title="${escapeHtml(review.summary)}">AI ${escapeHtml(label)} ${escapeHtml(review.confidence)}</button>`;
  }
  const text = state.inFlight ? "AI 분석중" : state.error ? "AI 확인필요" : "AI 대기";
  return `<span class="ai-review-muted" title="${escapeHtml(state.error ?? "GPT-5.6 Luna 독립 검토 상태")}">${text}</span>`;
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
  state.names = new Map(rows.map((row) => [row.code, row.name]));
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
  state.error = null;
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
    state.error = error.message;
  } finally {
    state.inFlight = false;
    onUpdate();
  }
  const { queued } = state;
  state.queued = null;
  if (queued) await reviewCandidates(...queued);
}

function ensureDialog() {
  let dialog = document.querySelector("#aiReviewDialog");
  if (dialog) return dialog;
  dialog = document.createElement("dialog");
  dialog.id = "aiReviewDialog";
  dialog.className = "ai-review-dialog";
  dialog.innerHTML = '<div class="ai-review-dialog-card"></div>';
  document.body.appendChild(dialog);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog || event.target.closest("[data-ai-review-close]")) dialog.close();
  });
  return dialog;
}

export function openReview(code) {
  const review = state.reviews.get(code);
  if (!review) return;
  const [label] = VERDICT_LABELS[review.verdict] ?? [review.verdict];
  const dialog = ensureDialog();
  dialog.querySelector(".ai-review-dialog-card").innerHTML = `
    <div class="ai-review-dialog-header">
      <div><h3>${escapeHtml(state.names.get(code) ?? code)} · ${escapeHtml(label)} ${escapeHtml(review.confidence)}</h3><p class="ai-review-kicker">${escapeHtml(state.meta?.model ?? "GPT-5.6 Luna")} · 기존 순위/산식 비개입 독립검토</p></div>
      <button class="ai-review-dialog-close" type="button" data-ai-review-close aria-label="닫기">×</button>
    </div>
    <div class="ai-review-block"><b>BULL</b><p>${escapeHtml(review.bull_case)}</p></div>
    <div class="ai-review-block"><b>BEAR</b><p>${escapeHtml(review.bear_case)}</p></div>
    <div class="ai-review-block"><b>핵심 리스크</b><ul class="ai-review-risk-list">${(review.key_risks ?? []).map((risk) => `<li>${escapeHtml(risk)}</li>`).join("") || "<li>별도 핵심 리스크 없음</li>"}</ul></div>
    <div class="ai-review-block"><b>무효화 조건</b><p>${escapeHtml(review.invalidation)}</p></div>
    <div class="ai-review-block"><b>요약</b><p>${escapeHtml(review.summary)}</p></div>`;
  dialog.showModal();
}

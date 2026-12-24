// Home shortlist: paint the candidates first, then fill in freshness and AI.
import { buildHomeEntryCandidates } from "./home-candidates.js";
import { freshnessBadgeHtml, leaderTrendHtml, loadFreshness } from "./home-candidate-freshness.js";
import { aiReviewDisabled, openReview, reviewBadgeHtml, reviewCandidates } from "./home-ai-review.js";
import { messageRow, renderShortlistRow, shortlistStatus } from "./index-entry-review-core.js";
import { loadMarketScreener, onMarketScreener } from "./lib/market-data.js";

const MAX_ROWS = 16;
const body = document.querySelector("#homeEntryCandidates");
const status = document.querySelector("#homeEntryStatus");
let shown = [];
let generation = 0;

function fillSlot(code, slot, html) {
  const target = body.querySelector(`tr[data-code="${code}"] [data-slot="${slot}"]`);
  if (target && target.innerHTML !== html) target.innerHTML = html;
}

function paintReviews() {
  shown.forEach((row, index) => fillSlot(row.code, "ai", reviewBadgeHtml(row.code, index)));
  status.textContent = shortlistStatus(shown) + (aiReviewDisabled() ? " · AI 검토 꺼짐(서버 키 필요)" : "");
}

function paintFreshness(result) {
  for (const item of result.rows ?? []) {
    fillSlot(item.code, "freshness", freshnessBadgeHtml(item, result));
    fillSlot(item.code, "trend", leaderTrendHtml(item));
  }
}

function rememberRowCount(count) {
  // index.html reserves this many rows on the next visit, so the page does not jump.
  try { localStorage.setItem("shortlistRows", String(count)); } catch { /* storage may be blocked */ }
  document.documentElement.style.setProperty("--shortlist-rows", String(count));
}

function render(payload) {
  const current = ++generation;
  shown = buildHomeEntryCandidates(payload).slice(0, MAX_ROWS);
  body.innerHTML = shown.length
    ? shown.map(renderShortlistRow).join("")
    : messageRow("오늘 핵심·강한후보를 충족한 종목이 없습니다.");
  rememberRowCount(Math.max(1, shown.length));
  paintReviews();
  if (!shown.length) return;

  loadFreshness(shown, payload)
    .then((result) => { if (current === generation) paintFreshness(result); })
    .catch((error) => console.warn("[home-candidate-freshness]", error));
  reviewCandidates(shown, payload, paintReviews);
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-ai-review-code]");
  if (button) openReview(button.dataset.aiReviewCode);
});

function showError(error) {
  status.textContent = error.message;
  body.innerHTML = messageRow(error.message);
}

onMarketScreener((payload) => {
  try { render(payload); } catch (error) { showError(error); }
});
loadMarketScreener().catch(showError);

// Home shortlist: paint the candidates first, then fill in freshness and AI.
// One detail view serves the whole list. Wide windows keep it beside the list;
// narrow ones move it under the chosen row.
import { buildHomeEntryCandidates } from "./home-candidates.js";
import { loadFreshness } from "./home-candidate-freshness.js";
import { aiReviewDisabled, reviewBadgeHtml, reviewCandidates, reviewDetailHtml } from "./home-ai-review.js";
import { marketFacts, messageRow, reasonHtml, renderDetail, renderShortlist, summaryHtml, whyHtml } from "./index-entry-review-core.js";
import { allRows, loadMarketScreener, marketFailureText, onMarketScreener } from "./lib/market-data.js";

const MAX_ROWS = 16;
const title = document.querySelector("#picksTitle");
const status = document.querySelector("#homeEntryStatus");
const list = document.querySelector("#homeEntryCandidates");
const side = document.querySelector("#picksSide");
const detail = document.querySelector("#pickDetail");
const narrow = matchMedia("(max-width: 1080px)");
let shown = [];
let freshness = null;
let selected = null;
let generation = 0;
let shownPayload = null;

const buttonOf = (code) => list.querySelector(`li[data-code="${code}"] > .pick`);
const freshOf = (code) => freshness?.rows?.find((item) => item.code === code);

function fillSlot(root, slot, html) {
  const target = root?.querySelector(`[data-slot="${slot}"]`);
  if (target && target.innerHTML !== html) target.innerHTML = html;
}

function paintReviews() {
  list.classList.toggle("no-ai", aiReviewDisabled());
  shown.forEach((row, index) => fillSlot(buttonOf(row.code), "ai", reviewBadgeHtml(row.code, index)));
  const index = shown.findIndex((row) => row.code === selected);
  if (index >= 0) fillSlot(detail, "detail-ai", reviewDetailHtml(selected, index));
}

function paintFreshness() {
  status.innerHTML = summaryHtml(shown, shownPayload, freshness);
  for (const row of shown) {
    const item = freshOf(row.code);
    fillSlot(buttonOf(row.code), "why", reasonHtml(row, item, freshness));
    if (row.code === selected) fillSlot(detail, "detail-why", whyHtml(row, item, freshness));
  }
}

function placeDetail() {
  if (narrow.matches && selected) buttonOf(selected).after(detail);
  else side.append(detail);
}

function select(code) {
  if (selected) buttonOf(selected)?.setAttribute("aria-expanded", "false");
  selected = code;
  const index = shown.findIndex((row) => row.code === code);
  detail.hidden = index < 0;
  if (index >= 0) {
    detail.innerHTML = renderDetail(shown[index], {
      item: freshOf(code), meta: freshness, aiHtml: reviewDetailHtml(code, index)
    });
    buttonOf(code).setAttribute("aria-expanded", "true");
  }
  placeDetail();
  side.scrollTop = 0;
}

function focusDetail() {
  detail.querySelector("h2").focus({ preventScroll: true });
}

function rememberRowCount(count) {
  // index.html reserves this many rows on the next visit, so the page does not jump.
  try { localStorage.setItem("shortlistRows", String(count)); } catch { /* storage may be blocked */ }
  document.documentElement.style.setProperty("--shortlist-rows", String(count));
}

async function requestFreshness() {
  const current = generation;
  const result = await loadFreshness(shown, shownPayload).catch((error) => {
    console.warn("[home-candidate-freshness]", error);
    return { failed: true };
  });
  if (current !== generation) return;
  freshness = result;
  paintFreshness();
}

function render(payload) {
  generation += 1;
  shownPayload = payload;
  const sourceOf = new Map(allRows(payload).map((row) => [String(row.code), row]));
  const quoteFailed = new Set((payload.intradayErrors ?? []).map((error) => error?.code));
  const focused = document.activeElement?.closest?.("#homeEntryCandidates > li")?.dataset.code;
  const keep = selected;
  const readingDetail = detail.contains(document.activeElement);
  // The detail view may sit inside the list that is about to be replaced.
  side.append(detail);
  shown = buildHomeEntryCandidates(payload).slice(0, MAX_ROWS)
    .map((row) => ({ ...row, ...marketFacts(sourceOf.get(row.code)), quoteFailed: quoteFailed.has(row.code) }));
  freshness = null;
  list.classList.remove("failed");
  list.innerHTML = shown.length
    ? renderShortlist(shown)
    : messageRow("오늘은 핵심 후보나 강한 후보가 없습니다. 아래 시장 전체 목록에서 다른 종목을 볼 수 있습니다.");
  title.textContent = `먼저 볼 종목 ${shown.length ? `${shown.length}개` : "없음"}`;
  status.innerHTML = summaryHtml(shown, payload, null);
  side.hidden = !shown.length;
  rememberRowCount(Math.max(1, shown.length));
  const kept = shown.some((row) => row.code === keep) ? keep : null;
  select(kept ?? (narrow.matches ? null : shown[0]?.code ?? null));
  if (focused) buttonOf(focused)?.focus({ preventScroll: true });
  if (readingDetail && kept) focusDetail();
  paintReviews();
  if (!shown.length) return;

  requestFreshness();
  reviewCandidates(shown, payload, paintReviews);
}

list.addEventListener("click", (event) => {
  const code = event.target.closest(".pick")?.parentElement.dataset.code;
  if (!code) return;
  select(narrow.matches && code === selected ? null : code);
  // Pressed with the keyboard: the detail view is many rows away, so go there. Escape comes back.
  if (!event.detail && !narrow.matches) focusDetail();
  // Closing a detail view above the row moves the row; keep it in sight.
  if (narrow.matches && selected && buttonOf(code).getBoundingClientRect().top < 60) buttonOf(code).scrollIntoView();
});

list.addEventListener("keydown", (event) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const code = event.target.closest(".pick")?.parentElement.dataset.code;
  if (!step || !code) return;
  event.preventDefault();
  const next = shown[shown.findIndex((row) => row.code === code) + step];
  if (!next) return;
  buttonOf(next.code).focus();
  if (!narrow.matches) select(next.code);
});

detail.addEventListener("keydown", (event) => {
  if (event.key === "Escape") buttonOf(selected).focus();
});

// A refresh that finds nothing new does not call render(), so ask again here.
document.querySelector("#refreshBtn").addEventListener("click", () => {
  if (freshness?.failed) requestFreshness();
});

narrow.addEventListener("change", () => {
  if (!narrow.matches && !selected && shown.length) select(shown[0].code);
  else placeDetail();
});

function showError(error) {
  console.error("[home-shortlist]", error);
  status.textContent = "";
  side.hidden = true;
  list.classList.add("failed");
  list.innerHTML = messageRow(marketFailureText(error));
}

onMarketScreener((payload) => {
  try { render(payload); } catch (error) { showError(error); }
});
loadMarketScreener().catch(showError);

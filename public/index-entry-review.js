// Home shortlist: paint the stocks first, then fill in freshness and AI.
// One detail view serves the whole list. Wide windows keep it beside the list;
// narrow ones move it under the chosen row.
import { buildHomeCandidates, overheatedOut } from "./home-candidates.js";
import { loadFreshness } from "./home-candidate-freshness.js";
import { reviewCandidates, reviewDetailHtml } from "./home-ai-review.js";
import { marketFacts, messageRow, otherRanksHtml, reasonHtml, renderDetail, renderShortlist, summaryHtml, whyHtml } from "./index-entry-review-core.js";
import { kstToday, loadToday, paintToday } from "./home-today.js";
import { allRows, loadMarketScreener, marketFailureText, onMarketScreener, signalDateOf } from "./lib/market-data.js";
import { firstMarket, statesOn } from "./today-plan.js";

// Long enough for the usual answer, short enough not to hold the list back.
const PLAN_WAIT_MS = 1200;
// After the close the server needs a few minutes to work out the next day.
const PLAN_RETRY_MS = 90_000;
const PLAN_SLOW_AFTER = 20;
const PLAN_SLOW_MS = 600_000;
const status = document.querySelector("#homeEntryStatus");
const list = document.querySelector("#homeEntryCandidates");
const preview = document.querySelector("#picksPreview");
const side = document.querySelector("#picksSide");
const detail = document.querySelector("#pickDetail");
const narrow = matchMedia("(max-width: 1080px)");
let shown = [];
let freshness = null;
let selected = null;
let generation = 0;
let shownPayload = null;
let today = null;
let planTimer = null;
let restOpen = false;

const buttonOf = (code) => list.querySelector(`li[data-code="${code}"] > .pick`);
const freshOf = (code) => freshness?.rows?.find((item) => item.code === code);

function fillSlot(root, slot, html) {
  const target = root?.querySelector(`[data-slot="${slot}"]`);
  if (target && target.innerHTML !== html) target.innerHTML = html;
}

function paintReviews() {
  const index = shown.findIndex((row) => row.code === selected);
  if (index >= 0) fillSlot(detail, "detail-ai", reviewDetailHtml(selected, index));
}

function paintFreshness() {
  status.innerHTML = summaryHtml(unfolded(), shownPayload, freshness, passedOver(shownPayload));
  for (const row of shown) {
    const item = freshOf(row.code);
    fillSlot(buttonOf(row.code), "why", reasonHtml(row, item, freshness));
    if (row.code === selected) {
      fillSlot(detail, "detail-why", whyHtml(row, item, freshness));
      fillSlot(detail, "detail-ranks", otherRanksHtml(row, item));
    }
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
  const plan = currentPlan(payload);
  const states = currentStates(payload);
  const checked = new Set(today?.checked);
  shown = buildHomeCandidates(payload, firstMarket(states)).map((row) => ({
    ...row, ...marketFacts(sourceOf.get(row.code)), quoteFailed: quoteFailed.has(row.code), marks: today?.marks?.[`${row.market}|${row.code}`],
    unchecked: checked.size > 0 && !checked.has(`${row.market}|${row.code}`)
  }));
  freshness = null;
  list.classList.remove("failed");
  list.innerHTML = shown.length
    ? renderShortlist(shown, plan, states)
    : messageRow("주도 순위를 계산하지 못했습니다. 아래에서 다른 조건으로 종목을 찾을 수 있습니다.");
  side.hidden = !shown.length;
  foldResting(restOpen);
  status.innerHTML = summaryHtml(unfolded(), payload, null, passedOver(payload));
  preview.hidden = !plan || Object.values(plan.markets).some(({ order }) => order !== "NONE");
  const kept = shown.some((row) => row.code === keep) && (restOpen || !isResting(keep)) ? keep : null;
  select(kept ?? (narrow.matches ? null : firstCode()));
  if (focused) buttonOf(focused)?.focus({ preventScroll: true });
  if (readingDetail && kept) focusDetail();
  paintReviews();
  if (!shown.length) return;

  requestFreshness();
}

const firstCode = () => shown.find((row) => restOpen || !isResting(row.code))?.code ?? null;
// Of a folded market the line under the title says nothing.
const unfolded = () => shown.filter((row) => restOpen || !isResting(row.code));
function passedOver(payload) {
  const markets = new Set(unfolded().map((row) => row.market));
  return overheatedOut(payload).filter(({ market }) => markets.has(market));
}
const isResting = (code) => Boolean(list.querySelector(`li[data-code="${code}"].rest-row`));

// The method buys nothing in a market at rest, so its stocks wait behind a button.
function foldResting(open) {
  restOpen = open;
  const rows = list.querySelectorAll(".rest-row");
  for (const row of rows) row.hidden = !open;
  list.querySelector(".picks-more")?.setAttribute("aria-expanded", String(open));
  rememberRowCount(Math.max(1, shown.length - (open ? 0 : rows.length)));
}

list.addEventListener("click", (event) => {
  if (event.target.closest(".picks-more")) {
    foldResting(!restOpen);
    paintFreshness();
    if (!restOpen && isResting(selected)) select(narrow.matches ? null : firstCode());
    return;
  }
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
  if (!next || (!restOpen && isResting(next.code))) return;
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
  if (!narrow.matches && !selected && shown.length) select(firstCode());
  else placeDetail();
});

function showError(error) {
  console.error("[home-shortlist]", error);
  status.textContent = "";
  side.hidden = true;
  list.classList.add("failed");
  list.innerHTML = messageRow(marketFailureText(error));
}

const isClose = (payload) => String(payload?.dataMode ?? payload?.cloud?.dataMode ?? "") === "EOD_FULL";

/**
 * The plan, unless today's close is on the page and the plan made from it is still to come.
 * A close that was not recorded on its own day never gets one, so then the older plan stays.
 */
function currentPlan(payload) {
  const plan = today?.plan;
  const close = isClose(payload) ? signalDateOf(payload) : null;
  return plan?.ready && !(close === kstToday() && plan.basis < close) ? plan : null;
}

// Without a plan only the states of the day on the page are told.
function currentStates(payload) {
  const plan = currentPlan(payload);
  if (plan || !today) return plan?.markets;
  if (payload && isClose(payload)) return statesOn(today.trend, signalDateOf(payload));
  return today.plan ? statesOn(today.trend, today.plan.basis) : today.trend;
}

const planPending = (payload) => !today || today.planFailed || (Boolean(today.plan) && !currentPlan(payload));
// What the list and its headings take from the answer: drawn again only when this changes.
const planKey = (payload) => JSON.stringify([currentPlan(payload), currentStates(payload), today?.marks, today?.checked]);
const paintTop = (payload) => paintToday(today, currentPlan(payload), currentStates(payload));

async function askToday() {
  today = await loadToday() ?? today;
  paintTop(shownPayload);
}

function show(payload) {
  if (today) paintTop(payload);
  try { render(payload); } catch (error) { showError(error); }
}

// Until the plan is here, also without market data: the page says that it changes by itself.
function askAgain(tries = 0) {
  clearTimeout(planTimer);
  if (!planPending(shownPayload)) return;
  planTimer = setTimeout(async () => {
    const payload = shownPayload;
    const before = payload && planKey(payload);
    await askToday();
    if (payload && shownPayload === payload && planKey(payload) !== before) {
      show(payload);
      reviewCandidates(shown, payload, paintReviews);
    }
    askAgain(tries + 1);
  }, tries < PLAN_SLOW_AFTER ? PLAN_RETRY_MS : PLAN_SLOW_MS);
}

// What to do does not depend on the market data, so it is asked for at once.
let asking = askToday();
asking.then(() => askAgain());

// The list is right without the plan, only its order and headings wait for it.
async function showWithPlan(payload) {
  shownPayload = payload;
  asking ??= askToday();
  const asked = asking;
  asking = null;
  let waiting = true;
  asked.then(() => { waiting = false; });
  await Promise.race([asked, new Promise((resolve) => { setTimeout(resolve, PLAN_WAIT_MS); })]);
  if (shownPayload !== payload) return;
  show(payload);
  if (waiting) {
    const before = planKey(payload);
    await asked;
    if (shownPayload !== payload) return;
    if (planKey(payload) !== before) show(payload);
  }
  if (shown.length) reviewCandidates(shown, payload, paintReviews);
  askAgain();
}

onMarketScreener((payload) => { showWithPlan(payload); });
loadMarketScreener().catch(showError);

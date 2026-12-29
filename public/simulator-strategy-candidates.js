import {
  buildStrategyCandidates,
  strategyCatalogInfo
} from "./strategy-candidate-engine.js";
import { escapeHtml, finite, fmtInt, fmtNum, pct, pctTone, price, stockLink } from "./lib/format.js";
import { loadMarketScreener } from "./lib/market-data.js";
import { emptyRow, fillRows, updateMore, whenNear } from "./simulator-view.js";
import { SIGNAL_NAMES, agreementText, marketName, plainWords } from "./lib/words.js";

const SHOW_ROWS = 20;

const state = {
  market: "ALL",
  mode: "featured",
  filter: "all",
  requested: false,
  loaded: false,
  rows: [],
  shown: SHOW_ROWS,
  catalog: strategyCatalogInfo()
};

function viewFor(item) {
  const strategies = state.mode === "all" ? item.matches : item.featuredMatches;
  const axes = state.mode === "all" ? item.axesAll : item.axesFeatured;
  return { strategies, axes };
}

function hasLeaderRs(axes) {
  const ids = new Set(axes.map((axis) => axis.id));
  return ids.has("leader") && ids.has("rs");
}

function hasCafeMtt(item) {
  return item.matches.some((strategy) => /CAFE|MTT/.test(strategy.id));
}

function passesFilter(item, view) {
  if (state.filter === "five") return view.strategies.length >= 5;
  if (state.filter === "three-axes") return view.axes.length >= 3;
  if (state.filter === "five-three") return view.strategies.length >= 5 && view.axes.length >= 3;
  if (state.filter === "four-actionable") return view.axes.length >= 4 && item.feature.actionable === true;
  if (state.filter === "leader-rs-three") return view.axes.length >= 3 && hasLeaderRs(view.axes);
  if (state.filter === "actionable") return item.feature.actionable === true;
  if (state.filter === "leader-rs") return hasLeaderRs(view.axes);
  if (state.filter === "confirm") return hasCafeMtt(item);
  return true;
}

function number(value) {
  return finite(value) ? fmtInt.format(value) : "-";
}

function strategyList(item, view) {
  const matchIds = new Set(view.strategies.map((strategy) => strategy.id));
  const signals = item.signals
    .filter((key) => !matchIds.has(`FLAG_${key}`))
    .map((key) => `<span class="chip">${escapeHtml(SIGNAL_NAMES[key] ?? key)}</span>`);
  const chips = [
    ...view.strategies.map((strategy) => `<span class="chip" title="${escapeHtml(plainWords(strategy.description))}">${escapeHtml(plainWords(strategy.displayName))}</span>`),
    ...signals
  ];
  if (item.feature.flags?.I) chips.push('<span class="chip caution">매수 보류</span>');
  if (!chips.length) return "-";
  return `<details class="lot-fold"><summary>전략과 신호 ${chips.length}개</summary><div class="chips">${chips.join(" ")}</div></details>`;
}

function candidateRow({ item, view }) {
  const { row, feature } = item;
  const axes = view.axes.map((axis) => plainWords(axis.label)).join(", ");
  const change = row.changeRate ?? row.quote?.changeRate;
  return `<tr>
    <td class="l">${stockLink(feature, "name")}<span class="sub">${marketName(feature.market)} ${escapeHtml(feature.code)}, ${price(feature.signalPrice)} <span class="${pctTone(change)}">${pct(change)}</span></span></td>
    <td class="wide" data-label="겹친 조건">${view.strategies.length ? agreementText({ strategyCount: view.strategies.length, axisCount: view.axes.length }) : "주요 신호만 있음"}<span class="sub">${escapeHtml(axes || "해당하는 계열 없음")}</span></td>
    <td data-label="주도력">${finite(feature.leaderScore) ? `${escapeHtml(feature.leaderGrade ?? "-")} ${fmtNum.format(feature.leaderScore)}` : "-"}</td>
    <td data-label="상대강도">${number(feature.rs20)}</td>
    <td data-label="진입 타이밍">${number(feature.combinedScore)}</td>
    <td data-label="위험">${number(feature.riskScore)}</td>
    <td data-label="하락 멈춤">${number(feature.stabilizeScore)}</td>
    <td class="l" data-label="진입판정">${escapeHtml(plainWords(feature.simCategoryLabel ?? "관망"))}</td>
    <td class="l wide">${strategyList(item, view)}</td>
  </tr>`;
}

function filteredRows() {
  return state.rows
    .map((item) => ({ item, view: viewFor(item) }))
    .filter(({ item, view }) => {
      if (state.market !== "ALL" && item.feature.market !== state.market) return false;
      const hasVisibleSignal = item.signals.length > 0;
      if (!view.strategies.length && state.mode === "featured" && !hasVisibleSignal) return false;
      return passesFilter(item, view);
    })
    .sort((a, b) => b.view.strategies.length - a.view.strategies.length
      || b.view.axes.length - a.view.axes.length
      || Number(b.item.feature.actionable) - Number(a.item.feature.actionable)
      || (a.item.feature.leaderRank ?? 9999) - (b.item.feature.leaderRank ?? 9999)
      || String(a.item.feature.name ?? "").localeCompare(String(b.item.feature.name ?? "")));
}

function publishEntryReviewCandidates(failed) {
  window.dispatchEvent(new CustomEvent("strategy-review-candidates", { detail: { rows: state.rows, loaded: state.loaded, failed } }));
}

function updateControlLabels() {
  document.querySelector('[data-strategy-mode="featured"]').textContent = `대표 전략 ${state.catalog.featuredCount}개`;
  document.querySelector('[data-strategy-mode="all"]').textContent = `전체 전략 ${state.catalog.allCount}개`;
}

function render({ append = false } = {}) {
  if (!state.loaded) return;
  const rows = filteredRows();
  const totalMatches = rows.reduce((sum, { view }) => sum + view.strategies.length, 0);
  const threeAxisCount = rows.filter(({ view }) => view.axes.length >= 3).length;
  document.querySelector("#strategyCandidateStatus").textContent = `${rows.length}종목이 전략을 모두 ${totalMatches}번 통과했습니다. 계열 3개 이상은 ${threeAxisCount}종목입니다. 옛 방식 기록은 진입판정을 통과한 종목만 삽니다.`;
  fillRows(document.querySelector("#strategyCandidateList"), rows, {
    shown: state.shown,
    draw: candidateRow,
    empty: emptyRow(9, "조건에 맞는 종목이 없습니다. 시장이나 겹친 조건을 바꿔 보세요."),
    append
  });
  updateMore(document.querySelector("#strategyCandidateMore"), state.shown, rows.length);
}

// simulator.js shows what failed above both lists.
function renderFailure() {
  if (state.loaded) {
    render();
    return;
  }
  document.querySelector("#strategyCandidateStatus").textContent = "";
  document.querySelector("#strategyCandidateList").innerHTML = emptyRow(9, "후보를 불러오지 못했습니다.");
}

async function load({ refresh = false } = {}) {
  let failed = false;
  state.requested = true;
  document.querySelector("#strategyCandidateStatus").textContent = "오늘 후보를 확인하고 있습니다.";
  try {
    state.rows = buildStrategyCandidates(await loadMarketScreener({ refresh }));
    state.loaded = true;
    render();
  } catch (error) {
    console.error(error);
    failed = true;
    renderFailure();
  }
  // simulator.js waits for this even when the list is empty.
  publishEntryReviewCandidates(failed);
}

function pickOne(groupSelector, attribute, apply) {
  document.querySelector(groupSelector).addEventListener("click", (event) => {
    const button = event.target.closest(`[${attribute}]`);
    if (!button) return;
    apply(button.getAttribute(attribute));
    state.shown = SHOW_ROWS;
    document.querySelectorAll(`${groupSelector} button`).forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
    render();
  });
}

pickOne("#strategyCandidateMarkets", "data-strategy-market", (value) => { state.market = value; });
pickOne("#strategyCandidateModes", "data-strategy-mode", (value) => { state.mode = value; });
pickOne("#strategyCandidateFilters", "data-strategy-filter", (value) => { state.filter = value; });
document.querySelector("#strategyCandidateMore").addEventListener("click", () => {
  state.shown += SHOW_ROWS;
  render({ append: true });
});
document.querySelector("#refreshBtn").addEventListener("click", () => {
  if (state.requested) load({ refresh: true });
});

updateControlLabels();
whenNear(document.querySelector("#today"), () => load());

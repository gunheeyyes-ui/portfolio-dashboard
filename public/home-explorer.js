// 시장 전체에서 찾기: one data set, two independently ranked markets shown one at a time.
import { rankMarketRowsV2, reboundRankingTier, compareReboundRankingV2 } from "./rebound-ranking-v2.js";
import { buildEntryTransitionLookup } from "./entry-transition.js";
import { aiReviewModel } from "./home-ai-review.js";
import { fetchJson } from "./lib/api.js";
import { dayText, escapeHtml, fmtNum, momentText, pct, pctTone, price, stockLink } from "./lib/format.js";
import { allRows } from "./lib/market-data.js";
import { closedDayText, marketName, plainWords, reboundState, reboundStep } from "./lib/words.js";

const MARKETS = ["KOSPI", "KOSDAQ"];
const COLUMNS = 9;
const FIRST_ROWS = 15;
const MORE_ROWS = 30;
const HISTORY_WAIT_MS = 1200;
// Below this share a failed stock or two is normal and stays under 자료 상태.
const MANY_ERRORS_SHARE = 0.1;

const TRANSITION_OF_MODE = { "entry-new": "new", "entry-reentry": "reentry", "entry-maintain": "maintain" };
const MODE_FILTER = {
  "entry-new": (row) => isTransition(row, "new"),
  "entry-reentry": (row) => isTransition(row, "reentry"),
  "entry-maintain": (row) => isTransition(row, "maintain"),
  "entry-all": (row) => row.simCategory?.actionable,
  cafe: (row) => row.confirmation?.cafePass,
  mtt: (row) => row.confirmation?.minerviniPass
};
const EMPTY_TEXT = {
  "entry-new": "오늘 진입판정을 새로 통과한 종목이 없습니다",
  "entry-reentry": "오늘 진입판정을 다시 통과한 종목이 없습니다",
  "entry-maintain": "직전 거래일에 이어 진입판정을 통과한 종목이 없습니다",
  "entry-all": "오늘 진입판정을 통과한 종목이 없습니다",
  cafe: "눌림목(CAFE) 전략을 통과한 종목이 없습니다",
  mtt: "장기추세(MTT) 전략을 통과한 종목이 없습니다"
};
const TRANSITION_NAME = { new: "새로 통과", reentry: "다시 통과", maintain: "계속 통과", unknown: "지난 기록 없음" };
const ERROR_SUBJECT = { scout: "과거 시세를", quote: "시세를", investor: "수급을", "investor-streak": "연속 순매수를" };
const TOO_MANY_REQUESTS = /초당 거래건수/;

const state = {
  screener: null,
  error: null,
  market: "KOSPI",
  marketTouched: false,
  mode: "entry-new",
  modeTouched: false,
  sort: null,
  query: "",
  shown: FIRST_ROWS,
  backgroundRefresh: null,
  history: null,
  historyPending: false,
  transitions: new WeakMap()
};

let searchTimer = null;

const $ = (selector) => document.querySelector(selector);

// ---------- rows ----------

function transitionOf(row) {
  return state.transitions.get(row) ?? null;
}

function isTransition(row, key) {
  return Boolean(row.simCategory?.actionable) && transitionOf(row)?.key === key;
}

function modeRows(market, mode = state.mode) {
  return (state.screener?.rows?.[market] ?? []).filter(MODE_FILTER[mode] ?? (() => true));
}

function searchText() {
  return state.query.trim();
}

// A search looks through both markets; the chosen view waits until it is cleared.
function foundRows() {
  const query = searchText().toLowerCase();
  return allRows(state.screener).filter((row) => row.name.toLowerCase().includes(query) || row.code.toLowerCase().includes(query));
}

function defaultSort(rows) {
  const mode = searchText() ? "" : state.mode;
  if (mode === "rebound") return rankMarketRowsV2(rows);
  if (mode === "leader") return [...rows].sort((a, b) => Number(b.leader?.score ?? -1) - Number(a.leader?.score ?? -1)
    || Number(a.leader?.rank ?? Infinity) - Number(b.leader?.rank ?? Infinity) || Number(b.combined?.score ?? 0) - Number(a.combined?.score ?? 0));
  return [...rows].sort((a, b) => Number(b.combined?.tier ?? 0) - Number(a.combined?.tier ?? 0)
    || Number(b.combined?.score ?? 0) - Number(a.combined?.score ?? 0)
    || Number(b.combined?.mainScore ?? 0) - Number(a.combined?.mainScore ?? 0));
}

function sortValue(row, field) {
  if (field === "rs20") return Number.isFinite(row.scout?.rs20) ? Number(row.scout.rs20) : -1;
  if (field === "leader") return Number(row.leader?.score ?? -1);
  if (field === "drawdown") return Number(row.scout?.drawdownFromHighPct ?? 0);
  if (field === "risk") return Number(row.scout?.riskScore ?? 100);
  if (field === "stabilize") return Number(row.scout?.stabilizeScore ?? 0);
  if (field === "liquidity") return Number(row.supply?.liquidityScore ?? 0);
  if (field === "timing") return Number(row.combined?.score ?? 0);
  return 0;
}

function visibleRows() {
  const rows = searchText() ? foundRows() : modeRows(state.market);
  if (!state.sort) return defaultSort(rows);
  const [field, direction] = state.sort.split("-");
  const multiplier = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => (sortValue(a, field) - sortValue(b, field)) * multiplier || compareReboundRankingV2(a, b));
}

// ---------- table ----------

// Day-over-day move of the rebound rank. Only meaningful while the table is in its
// default rebound order: another sort would compare two different scales.
function rankMoveHtml(row) {
  const move = row.rankMove;
  if (state.sort || state.mode !== "rebound" || !move) return "";
  const previousDay = dayText(move.previousSignalDate);
  if (move.isNew) return `<small title="직전 거래일(${previousDay})에는 순위 없음">새로</small>`;
  if (!Number.isFinite(move.delta)) return "";
  const title = `직전 거래일(${previousDay}) ${move.previousRank}위에서 오늘 ${move.rank}위`;
  if (move.delta === 0) return `<small title="${title}">그대로</small>`;
  return `<small title="${title}"><span aria-hidden="true">${move.delta > 0 ? "▲" : "▼"}</span>${Math.abs(move.delta)}<span class="sr-only">계단 ${move.delta > 0 ? "오름" : "내림"}</span></small>`;
}

export function signedEok(value) {
  if (!Number.isFinite(Number(value))) return "-";
  const amount = Math.round(Number(value) / 10000000) / 10 || 0;
  return `${amount > 0 ? "+" : ""}${fmtNum.format(amount)}억`;
}

// The same stock can stand on this page with an estimate here and the confirmed amount there.
export function estimateMark(investor) {
  return investor?.available && investor.investorAmountSource !== "daily-confirmed" ? "추정 " : "";
}

function entryHistoryLines(row) {
  const transition = transitionOf(row);
  if (!transition) return [];
  if (transition.historyGap) {
    return [`직전 거래일(${dayText(transition.previousTradingDate)}) 기록이 없어 새로 통과인지 계속 통과인지 알 수 없음. 가장 최근 기록은 ${dayText(transition.previousSignalDate)}`];
  }
  if (transition.key === "unknown") return [];
  const streak = transition.historyBasis === "market-calendar"
    ? `${transition.streakDays}거래일째`
    : `기록으로 ${transition.streakDays}번 연속`;
  const lines = [
    `진입판정 통과 ${streak}, 지금까지 ${transition.totalSignalDays}번`,
    `처음 통과한 날 ${dayText(transition.firstSignalDate)}`,
    `최근 통과한 날 ${(transition.recentSignalDates ?? []).map(dayText).join(", ") || "-"}`
  ];
  if (transition.key === "reentry" && transition.lastSeenBefore) {
    lines.push(`직전에 통과한 날 ${dayText(transition.lastSeenBefore)}, 그 뒤 ${transition.gapTradingDays ?? 0}거래일 쉬고 다시 통과`);
  }
  return lines;
}

function moreHtml(row) {
  const lines = [...entryHistoryLines(row), `반등 매수 단계: ${reboundStep(row.scout?.status)}`];
  return `<details class="ex-row-more"><summary>자세히</summary>${lines.map((line) => `<p>${line}</p>`).join("")}</details>`;
}

function transitionChip(transition) {
  if (transition.historyGap) return ["지난 기록 빠짐", "caution"];
  if (transition.key === "maintain") return [`${transition.streakDays}일째 통과`, "strong"];
  return [TRANSITION_NAME[transition.key], transition.key === "unknown" ? "" : "strong"];
}

function chipsHtml(row) {
  const confirmation = row.confirmation ?? {};
  const stockEasy = row.stockEasy ?? {};
  const simCategory = row.simCategory;
  const transition = transitionOf(row);
  const chips = [
    simCategory?.actionable && transition && transitionChip(transition),
    simCategory?.actionable && [plainWords(simCategory.label)],
    confirmation.cafePass && ["눌림목(CAFE)"],
    confirmation.minerviniPass && ["장기추세(MTT)"],
    stockEasy.seMomentum && ["스탁이지 모멘텀"],
    stockEasy.sePeak && ["스탁이지 피크"],
    stockEasy.seValue && ["스탁이지 밸류"]
  ].filter(Boolean);
  return chips.map(([label, tone = ""]) => `<span class="chip ${tone}">${escapeHtml(label)}</span>`).join("");
}

function scoreCell(label, value, sub = "", tone = "") {
  const text = Number.isFinite(value) ? value : "-";
  return `<td data-label="${label}"><b class="${tone}">${text}</b>${sub ? `<span class="sub">${sub}</span>` : ""}</td>`;
}

function renderRow(row, index) {
  const scout = row.scout ?? {};
  const leader = row.leader ?? {};
  const supply = row.supply ?? {};
  const combined = row.combined ?? {};
  const highRisk = Number(scout.riskScore ?? 100) >= 65;
  const rebound = reboundState(row);
  // Found rows come from two rankings, so a place among them would mean nothing.
  const found = Boolean(searchText());
  return `<tr>
    <td class="l"><div class="ex-stock ${found ? "found" : ""}">
      ${found ? "" : `<div class="ex-rank"><b>${index + 1}</b>${rankMoveHtml(row)}</div>`}
      <div>
        <div class="ex-title">${stockLink(row, "name stock-link")}${found ? `<span class="muted">${marketName(row.market)} ${escapeHtml(row.code)}</span>` : ""}${chipsHtml(row)}</div>
        <div class="ex-price"><b>${price(row.price)}</b><span class="${pctTone(row.changeRate)}">전일 ${pct(row.changeRate)}</span><span class="${pctTone(row.changeRate3d)}">3일 ${pct(row.changeRate3d)}</span>${moreHtml(row)}</div>
      </div>
    </div></td>
    <td data-label="진입 타이밍"><b>${combined.score ?? 0}</b><span class="sub ${combined.tone === "danger" ? "warn-text" : ""}">${escapeHtml(plainWords(combined.label ?? "관망"))}</span></td>
    ${scoreCell("주도력", leader.score, Number.isFinite(leader.score) ? `${escapeHtml(leader.grade)}등급` : "계산 못 함")}
    <td data-label="반등 상태"><span class="${rebound.tone}">${escapeHtml(rebound.label)}</span><span class="sub">반등 우선 ${reboundRankingTier(row)}단계</span></td>
    ${scoreCell("상대강도", scout.rs20)}
    <td data-label="2년 고점 대비"><b>${pct(scout.drawdownFromHighPct)}</b></td>
    ${scoreCell("위험", scout.riskScore, "", highRisk ? "warn-text" : "")}
    ${scoreCell("하락 멈춤", scout.stabilizeScore)}
    <td class="wide ex-flow" data-label="거래강도"><b>${supply.liquidityScore ?? 0}</b><span class="sub">${estimateMark(row.investor)}외국인 ${signedEok(supply.foreignNetAmount)}, 기관 ${signedEok(supply.instNetAmount)}</span></td>
  </tr>`;
}

// An empty view is a real answer: the conditions are never relaxed and no
// substitute is promoted. It only points at where there is something to see.
function emptyHtml() {
  if (!state.screener) return `<p>${state.error}</p>`;
  if (searchText()) return "<p>종목명의 일부나 6자리 종목 코드로 다시 찾아 보세요.</p>";
  const transitionMode = Boolean(TRANSITION_OF_MODE[state.mode]);
  const other = MARKETS.find((market) => market !== state.market);
  const otherCount = modeRows(other).length;
  const go = [];
  let text;
  if (transitionMode && !state.history) {
    text = state.historyPending
      ? "직전 거래일 기록과 비교하는 중입니다."
      : "지난 진입판정 기록을 받지 못해 새로 통과했는지 나눌 수 없습니다. ‘진입판정 전체’에서는 볼 수 있습니다.";
  } else {
    text = `${otherCount ? `${marketName(state.market)}에는 ` : ""}${EMPTY_TEXT[state.mode] ?? "조건에 맞는 종목이 없습니다"}.`;
  }
  if (otherCount) go.push(`<button class="btn" type="button" data-explorer-market="${other}">${marketName(other)} ${otherCount}종목 보기</button>`);
  for (const [mode, label] of [["entry-all", "진입판정 전체"], ["timing", "진입 타이밍"]]) {
    const count = modeRows(state.market, mode).length;
    if (mode !== state.mode && count) go.push(`<button class="btn" type="button" data-explorer-mode="${mode}">${label} ${count}종목 보기</button>`);
  }
  if (go.length) text += " 아래 보기를 골라 보세요.";
  return `<p>${text}</p>${go.length ? `<div class="ex-go">${go.join("")}</div>` : ""}`;
}

function renderSortState() {
  const [field, direction] = (state.sort ?? "rank-asc").split("-");
  document.querySelectorAll("#screenerMarkets [data-screener-sort-field]").forEach((button) => {
    const active = button.dataset.screenerSortField === field;
    button.closest("th").setAttribute("aria-sort", active ? (direction === "desc" ? "descending" : "ascending") : "none");
  });
  $("#explorerSort").value = field;
  $("#explorerSortFlip").hidden = !state.sort;
  $("#explorerSortFlip").textContent = direction === "desc" ? "▼" : "▲";
  $("#explorerSortFlip").setAttribute("aria-label", `${direction === "desc" ? "높은 순" : "낮은 순"}, 눌러서 뒤집기`);
}

// While a search is on, no view is pressed: pressing one ends the search.
function renderChoices() {
  const searching = Boolean(searchText());
  document.querySelectorAll("#explorerMarkets button").forEach((button) => {
    const market = button.dataset.explorerMarket;
    button.setAttribute("aria-pressed", String(!searching && market === state.market));
    button.querySelector(".count").textContent = countText(market, state.mode);
  });
  document.querySelectorAll("#explorerModes button").forEach((button) => {
    const mode = button.dataset.explorerMode;
    button.setAttribute("aria-pressed", String(!searching && mode === state.mode));
    button.querySelector(".count").textContent = countText(state.market, mode);
  });
  document.querySelectorAll("#explorerMode option").forEach((option) => {
    option.textContent = `${option.dataset.name} ${countText(state.market, option.value)}`.trim();
  });
  $("#explorerMode").value = state.mode;
}

// Without the history nobody knows the split, so it must not read as 0.
function countText(market, mode) {
  if (!state.screener || (TRANSITION_OF_MODE[mode] && !state.history)) return "";
  return String(modeRows(market, mode).length);
}

function renderFound(count) {
  const query = searchText();
  $("#explorerFound").hidden = !query || !state.screener;
  if (!query || !state.screener) return;
  const view = document.querySelector(`#explorerMode option[value="${state.mode}"]`)?.dataset.name;
  $("#explorerFoundText").textContent = `코스피와 코스닥 ${allRows(state.screener).length}종목에서 ‘${query}’ ${count ? `${count}종목을 찾았습니다` : "종목을 찾지 못했습니다"}. `
    + `검색어를 지우면 ${marketName(state.market)} ‘${view}’ 보기로 돌아갑니다.`;
}

function renderMore(total) {
  const left = total - state.shown;
  $("#explorerMore").hidden = left <= 0;
  $("#explorerMore").textContent = `${Math.min(left, MORE_ROWS)}종목 더 보기 (${left}종목 남음)`;
}

// A data refresh keeps the rows the reader opened; a new view starts at the top again.
function renderExplorer({ fromStart = false } = {}) {
  if (fromStart) state.shown = FIRST_ROWS;
  const rows = visibleRows();
  $("#explorerRows").innerHTML = rows.slice(0, state.shown).map(renderRow).join("")
    || `<tr><td class="empty" colspan="${COLUMNS}">${emptyHtml()}</td></tr>`;
  renderChoices();
  renderSortState();
  renderFound(rows.length);
  renderMore(rows.length);
  renderStatus();
}

function showMore() {
  const rows = visibleRows();
  const start = state.shown;
  state.shown += MORE_ROWS;
  $("#explorerRows").insertAdjacentHTML("beforeend", rows.slice(start, state.shown).map((row, index) => renderRow(row, start + index)).join(""));
  renderMore(rows.length);
  // The button is gone once everything is shown; keep the keyboard where it was reading.
  if (state.shown >= rows.length) $("#explorerRows").querySelectorAll(".stock-link")[start]?.focus();
}

// ---------- data state ----------

function isRefreshing() {
  return (state.backgroundRefresh?.status ?? state.screener?.cloud?.refreshStatus) === "running";
}

function basisDate() {
  return state.screener.marketDataAsOf ?? state.screener.cloud?.marketDataAsOf;
}

function statusText() {
  const { screener } = state;
  if (!screener) return state.error ? "" : "시장 종목을 불러오는 중입니다.";
  const basis = dayText(basisDate()) || "-";
  const updated = `${momentText(screener.asOf).replace(`${basis} `, "")} 갱신`;
  // Verdicts of the same day as the quotes come from a full refresh during that session.
  const judged = momentText(screener.asOf).startsWith(`${basis} `) ? "장중 값" : "종가";
  const mode = screener.cloud?.dataMode;
  let text = `${basis} 기준, ${updated}`;
  if (mode === "EOD_FULL") text = `${basis} 종가 기준, ${updated}`;
  if (mode === "INTRADAY_PARTIAL") text = `장중 시세 ${updated}, 전략 판정은 ${basis} ${judged} 기준`;
  if (mode === "INTRADAY_FULL") text = `마감 전에 다시 계산한 값, ${updated}. 오늘 종가는 아직 확정되지 않았습니다`;
  text = closedDayText(screener.cloud) || text;
  return isRefreshing() ? `${text.replace(/\.$/, "")}. 서버가 새로 계산하는 중입니다.` : text;
}

function transitionSummary() {
  const transitions = allRows(state.screener).filter((row) => row.simCategory?.actionable).map(transitionOf);
  const distinct = (values) => [...new Set(values.filter(Boolean))].sort();
  return {
    count: (key) => transitions.filter((item) => item?.key === key).length,
    unknown: transitions.filter((item) => !item || item.key === "unknown").length,
    previous: distinct(transitions.map((item) => item?.previousTradingDate)),
    start: distinct(transitions.map((item) => item?.historyStartDate))[0]
  };
}

// Counted here because entry-transition.js hands out only the latest 12 of these days.
function missingEntryDays() {
  const today = state.screener.marketDataAsOf;
  const missing = MARKETS.flatMap((market) => {
    const recorded = new Set((state.history.selections ?? [])
      .filter((item) => item.strategyId === "ACTIONABLE_ALL" && item.market === market).map((item) => item.signalDate));
    const start = [...recorded].sort()[0];
    return (state.history.tradingDatesByMarket?.[market] ?? [])
      .filter((date) => start && date > start && date < today && !recorded.has(date));
  });
  return [...new Set(missing)].sort();
}

function refreshFailed() {
  const cloud = state.screener.cloud;
  return state.backgroundRefresh?.status === "error"
    || (Boolean(cloud?.lastError) && cloud.refreshStatus === "error");
}

// The one thing worth interrupting for, worst first; the rest is under 자료 상태.
function problemText(summary) {
  const { screener, history, historyPending } = state;
  if (state.error) return "새 자료를 받지 못해 앞서 받은 자료를 보여 드립니다. 위쪽 새로고침을 눌러 주세요.";
  if (refreshFailed()) return "최근 갱신이 실패해 마지막 정상 자료를 보여 드립니다. 잠시 뒤 위쪽 새로고침을 눌러 주세요.";
  if (!history && !historyPending) return "지난 진입판정 기록을 불러오지 못해 새로 통과했는지 나누지 못했습니다. 위쪽 새로고침을 눌러 주세요.";
  if (history && summary.unknown) return `지난 기록이 빠져 진입판정을 통과한 ${summary.unknown}종목이 새로 통과인지 계속 통과인지 알 수 없습니다. ‘진입판정 전체’에서 볼 수 있습니다.`;
  const failed = screener.errors?.length ?? 0;
  if (failed > allRows(screener).length * MANY_ERRORS_SHARE) return `자료 ${failed}건을 받지 못해 빈칸이 많습니다. 잠시 뒤 위쪽 새로고침을 눌러 주세요.`;
  return "";
}

// "요청이 몰려 3종목(이름)의 과거 시세를 받지 못했습니다."
function errorLines(errors) {
  const groups = new Map();
  for (const error of errors) {
    const reason = TOO_MANY_REQUESTS.test(error.message) ? "요청이 몰려 " : "";
    const subject = ERROR_SUBJECT[error.type] ?? "자료를";
    const names = groups.get(reason + subject)?.names ?? new Set();
    if (error.name ?? error.code) names.add(error.name ?? error.code);
    groups.set(reason + subject, { reason, subject, names });
  }
  return [...groups.values()].map(({ reason, subject, names }) =>
    `${reason}${names.size ? `${names.size}종목(${[...names].join(", ")})의 ` : ""}${subject} 받지 못했습니다.`);
}

function detailPairs(summary) {
  const { screener, history } = state;
  const counts = MARKETS.map((market) => `${marketName(market)} ${screener.rows?.[market]?.length ?? 0}`);
  const pairs = [
    ["준비된 종목", `${allRows(screener).length}종목 (${counts.join(", ")})`],
    ["받은 시각", momentText(screener.asOf)],
    ["진입판정", `${dayText(basisDate()) || "-"} 종가 기준`]
  ];
  if (history) {
    pairs.push(
      ["비교한 거래일", summary.previous.map(dayText).join(", ") || "-"],
      ["비교 결과", `새로 통과 ${summary.count("new")}, 다시 통과 ${summary.count("reentry")}, 계속 통과 ${summary.count("maintain")}, 알 수 없음 ${summary.unknown}`],
      ["기록 시작일", dayText(summary.start) || "-"]
    );
    const missing = missingEntryDays();
    if (missing.length) pairs.push(["진입판정 기록이 빠진 거래일", `${missing.length}일 (${missing.map(dayText).join(", ")})`]);
  } else {
    pairs.push(["지난 기록", state.historyPending ? "비교하는 중" : "받지 못함"]);
  }
  if (refreshFailed()) pairs.push(["최근 갱신", "실패, 마지막 정상 자료 표시 중"]);
  if (state.error) pairs.push(["새로고침", "실패, 앞서 받은 자료 표시 중"]);
  if (screener.errors?.length) pairs.push(["못 받은 자료", `${errorLines(screener.errors).join(" ")} 잠시 뒤 새로고침해 주세요.`]);
  if (aiReviewModel()) pairs.push(["AI 검토", aiReviewModel()]);
  return pairs;
}

function renderStatus() {
  $("#screenerStatus").textContent = statusText();
  const ready = Boolean(state.screener);
  $("#explorerData").hidden = !ready;
  if (!ready) return;
  const summary = transitionSummary();
  const problem = problemText(summary);
  $("#explorerProblem").hidden = !problem;
  $("#explorerProblem").textContent = problem;
  $("#explorerDataList").innerHTML = detailPairs(summary)
    .map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join("");
}

// ---------- choices ----------

function setSort(field) {
  if (field === "rank") {
    state.sort = null;
  } else {
    const firstDirection = field === "risk" || field === "drawdown" ? "asc" : "desc";
    const [current, direction] = (state.sort ?? "").split("-");
    state.sort = `${field}-${current !== field ? firstDirection : direction === "asc" ? "desc" : "asc"}`;
  }
  renderExplorer({ fromStart: true });
}

// "3종목 보기" of an empty view disappears with it, so the first stock takes the focus.
function choose({ mode, market, focusRow = false }) {
  clearSearch();
  if (mode) {
    setMode(mode);
    state.modeTouched = true;
  }
  if (market) {
    state.market = market;
    state.marketTouched = true;
  }
  renderExplorer({ fromStart: true });
  if (focusRow) $("#explorerRows .stock-link")?.focus();
}

function clearSearch() {
  clearTimeout(searchTimer);
  state.query = "";
  $("#screenerSearch").value = "";
}

function setMode(mode) {
  state.mode = mode;
  state.sort = null;
}

// 오늘 처음 발생한 진입신호를 먼저 보여주고, 없으면 재진입→유지 순으로 연다.
// 사용자가 직접 보기나 시장을 고른 뒤에는 다시 건드리지 않는다.
function applyDefaultView({ keepSort }) {
  if (keepSort && state.sort) return;
  if (!state.modeTouched) {
    const actionable = allRows(state.screener).filter((row) => row.simCategory?.actionable);
    const has = (key) => actionable.some((row) => transitionOf(row)?.key === key);
    const mode = has("new") ? "entry-new"
      : has("reentry") ? "entry-reentry"
        : has("maintain") ? "entry-maintain"
          : actionable.length ? "entry-all" : "leader";
    if (mode !== state.mode) setMode(mode);
  }
  // The other market may be the only one with something in this view.
  if (!state.marketTouched && !state.modeTouched) {
    state.market = MARKETS.find((market) => modeRows(market).length) ?? state.market;
  }
}

function applyTransitions() {
  state.transitions = new WeakMap();
  const signalDate = state.screener?.marketDataAsOf;
  if (!signalDate || !state.history) return;
  const lookup = buildEntryTransitionLookup(
    state.history.selections ?? [],
    signalDate,
    state.history.tradingDatesByMarket ?? { KOSPI: [], KOSDAQ: [] }
  );
  for (const market of MARKETS) {
    for (const row of state.screener.rows?.[market] ?? []) {
      if (row.simCategory?.actionable) state.transitions.set(row, lookup.classify(market, row.code));
    }
  }
}

function showLoaded({ keepSort = false } = {}) {
  applyTransitions();
  applyDefaultView({ keepSort });
  renderExplorer();
}

export function loadEntryHistory() {
  return fetchJson("/api/entry-transition-history", { timeoutMs: 60000 }).catch(() => null);
}

// The entry history can be slow on the server, so the table waits for it only
// briefly and is split into 새로/다시/계속 통과 when it does arrive.
export async function showScreener(payload, historyRequest) {
  // The history of another day would compare the new rows with the wrong previous day.
  if (state.screener?.marketDataAsOf !== payload.marketDataAsOf) state.history = null;
  state.screener = payload;
  state.error = null;
  state.historyPending = true;
  let shown = false;
  const history = historyRequest.then((result) => {
    if (state.screener !== payload) return;
    state.history = result ?? state.history;
    state.historyPending = false;
    // The reader may have sorted the table that was shown without the history.
    showLoaded({ keepSort: shown });
  });
  await Promise.race([history, new Promise((resolve) => setTimeout(resolve, HISTORY_WAIT_MS))]);
  if (state.historyPending && state.screener === payload) {
    shown = true;
    showLoaded();
  }
}

export function showScreenerError(message) {
  state.error = message;
  if (state.screener) renderStatus();
  else renderExplorer();
}

export function showBackgroundRefresh(refresh) {
  state.backgroundRefresh = refresh;
  if (state.screener) renderStatus();
}

$("#explorer").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || !state.screener) return;
  const { explorerMode, explorerMarket, screenerSortField } = button.dataset;
  if (screenerSortField) return setSort(screenerSortField);
  if (button.id === "explorerSortFlip") return setSort(state.sort.split("-")[0]);
  if (button.id === "explorerMore") return showMore();
  if (button.id === "explorerClear") {
    clearSearch();
    renderExplorer({ fromStart: true });
    return $("#explorerRows .stock-link")?.focus();
  }
  if (explorerMarket || explorerMode) {
    choose({ market: explorerMarket, mode: explorerMode, focusRow: Boolean(button.closest(".ex-go")) });
  }
});

$("#explorerMode").addEventListener("change", (event) => {
  if (state.screener) choose({ mode: event.target.value });
});

// Another way of choosing than the list above, so it opens only for who wants it, and stays open for them.
const OPEN_KEY = "explorerOpen";
try { if (localStorage.getItem(OPEN_KEY)) $("#explorer").open = true; } catch { /* storage may be blocked */ }
$("#explorer").addEventListener("toggle", () => {
  try {
    if ($("#explorer").open) localStorage.setItem(OPEN_KEY, "1");
    else localStorage.removeItem(OPEN_KEY);
  } catch { /* storage may be blocked */ }
});

// The AI model is known only after the review, long after this list was drawn.
$("#explorerData").addEventListener("toggle", () => { if (state.screener) renderStatus(); });

$("#explorerSort").addEventListener("change", (event) => {
  if (state.screener) setSort(event.target.value);
});

$("#screenerSearch").addEventListener("input", (event) => {
  state.query = event.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { if (state.screener) renderExplorer({ fromStart: true }); }, 120);
});

import { dayText, escapeHtml, finite, naverStockUrl, price, toneClass } from "./lib/format.js";
import { fetchJson } from "./lib/api.js";
import { ENOUGH_RECORDS, count, fixedPct, fixedPoints, rate, recordUnit, round2, strategyVerdict } from "./lib/validation.js";
import { GROUP_NAMES, marketName, strategyName, strategyRule } from "./lib/words.js";

const state = {
  data: null,
  market: "ALL",
  scope: "featured",
  level: "cohorts",
  sortKey: "excess10",
  sortDir: "desc",
  search: "",
  enoughOnly: false,
  request: 0
};
const detail = { id: null, cohorts: [], pushed: false };

const $ = (selector) => document.querySelector(selector);
const HORIZONS = ["1", "3", "5", "10", "20"];
const SCOPE_TITLES = { featured: "대표 전략", all: "전체 전략", ...GROUP_NAMES };
const GRADE_LABELS = { comparable: "비교 가능", early: "초기 참고", insufficient: "표본 부족" };

function tone(value) {
  return toneClass(round2(value));
}

function plain(value) {
  return finite(value) ? Number(value).toFixed(2) : "-";
}

function block(strategy, horizon) {
  return strategy?.horizons?.[horizon]?.[state.level] ?? null;
}

function trades(strategy, horizon) {
  return strategy?.horizons?.[horizon]?.trades ?? null;
}

function sampleCount(strategy) {
  return block(strategy, "10")?.n ?? 0;
}

function hasEnoughRecords(strategy) {
  return sampleCount(strategy) >= ENOUGH_RECORDS;
}

// The tracker grades the number of daily baskets, so that number goes with the grade.
function gradeNote(strategy) {
  const { sampleGrade, cohorts } = strategy?.horizons?.["10"] ?? {};
  const key = sampleGrade?.key;
  if (!GRADE_LABELS[key]) return "";
  const baskets = state.level === "trades" ? `<span class="sub">하루 묶음 ${count(cohorts?.n)}개</span>` : "";
  return `${baskets}<span class="sub ${key === "insufficient" ? "warn-text" : ""}">${GRADE_LABELS[key]}</span>`;
}

const returnColumn = (horizon) => ({ value: (strategy) => block(strategy, horizon)?.avgReturnPct, percent: true });

// `core` columns are always on the phone card; the others join it while they are the sort key.
const COLUMNS = [
  { key: "name", label: "전략", value: strategyName },
  { key: "n", label: "기록", core: true, value: sampleCount, cell: (strategy) => `${count(sampleCount(strategy))}${recordUnit(state.level)}${gradeNote(strategy)}` },
  { key: "r3", label: "3일 평균 수익", ...returnColumn("3") },
  { key: "r5", label: "5일 평균 수익", core: true, ...returnColumn("5") },
  { key: "r10", label: "10일 평균 수익", core: true, ...returnColumn("10") },
  { key: "r20", label: "20일 평균 수익", ...returnColumn("20") },
  { key: "excess10", label: "10일 시장 대비", core: true, percent: true, value: (strategy) => block(strategy, "10")?.avgExcessReturnPct, cell: (strategy) => fixedPoints(block(strategy, "10")?.avgExcessReturnPct) },
  { key: "median10", label: "10일 중앙값", core: true, percent: true, value: (strategy) => block(strategy, "10")?.medianReturnPct },
  { key: "win10", label: "10일 승률", core: true, value: (strategy) => block(strategy, "10")?.winRatePct, cell: (strategy) => rate(block(strategy, "10")?.winRatePct) },
  { key: "pf10", label: "손익비", value: (strategy) => trades(strategy, "10")?.profitFactor, cell: (strategy) => plain(trades(strategy, "10")?.profitFactor) },
  { key: "mae10", label: "도중 최저", percent: true, value: (strategy) => trades(strategy, "10")?.avgMaePct },
  { key: "running", label: "진행 중", value: (strategy) => strategy.pending?.cohorts ?? 0, cell: (strategy) => `${count(strategy.pending?.cohorts)}묶음` },
  { key: "runningReturn", label: "진행 중 수익", percent: true, value: (strategy) => strategy.pending?.avgReturnPct },
  {
    key: "latest",
    label: "최근 선정",
    value: (strategy) => strategy.latest?.count ?? 0,
    cell: (strategy) => strategy.latest ? `${count(strategy.latest.count)}종목<span class="sub">${dayText(strategy.latest.signalDate)}</span>` : "-"
  }
];

function sortStrategies(rows) {
  const { value } = COLUMNS.find((column) => column.key === state.sortKey);
  const direction = state.sortDir === "asc" ? 1 : -1;
  const byName = (a, b) => strategyName(a).localeCompare(strategyName(b), "ko", { numeric: true });
  return [...rows].sort((a, b) => {
    if (state.sortKey === "name") return byName(a, b) * direction;
    const left = finite(value(a)) ? Number(value(a)) : null;
    const right = finite(value(b)) ? Number(value(b)) : null;
    if (left === null && right === null) return byName(a, b);
    if (left === null) return 1;
    if (right === null) return -1;
    return (left - right) * direction || byName(a, b);
  });
}

function scopedStrategies() {
  const strategies = state.data?.strategies ?? [];
  if (state.scope === "all") return strategies;
  if (state.scope === "featured") {
    const featured = new Set(state.data?.featured ?? []);
    return strategies.filter((row) => featured.has(row.id));
  }
  return strategies.filter((row) => row.group === state.scope);
}

function matchesSearch(strategy) {
  const words = state.search.toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${strategyName(strategy)} ${strategyRule(strategy)} ${strategy.displayName} ${strategy.id}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

function headerCell(column) {
  const sorted = state.sortKey === column.key ? ` aria-sort="${state.sortDir === "asc" ? "ascending" : "descending"}"` : "";
  return `<th class="${column.key === "name" ? "l" : ""}"${sorted}><button class="sort" type="button" data-sort="${column.key}">${column.label}</button></th>`;
}

function strategyCell(column, strategy) {
  const value = column.value(strategy);
  const classes = [column.core || column.key === state.sortKey ? "" : "wide-only", column.percent ? tone(value) : ""].filter(Boolean).join(" ");
  return `<td data-label="${column.label}" class="${classes}">${column.cell ? column.cell(strategy) : fixedPct(value)}</td>`;
}

function strategyRow(strategy) {
  const [, ...columns] = COLUMNS;
  const rule = strategyRule(strategy);
  return `<tr>
    <td class="l"><button class="open-detail name" type="button" data-detail="${escapeHtml(strategy.id)}">${escapeHtml(strategyName(strategy))}</button>${rule ? `<span class="sub">${escapeHtml(rule)}</span>` : ""}</td>
    ${columns.map((column) => strategyCell(column, strategy)).join("")}
  </tr>`;
}

function emptyText() {
  return state.data?.strategies?.length
    ? "조건에 맞는 전략이 없습니다. 찾는 말을 지우거나 다른 묶음을 골라 보세요."
    : "아직 기록이 없습니다. 다음 거래일 장 마감 뒤부터 자동으로 쌓입니다.";
}

function renderMetrics() {
  const { meta = {}, strategies = [] } = state.data;
  const consensusCount = strategies.filter((row) => row.group === "consensus").length;
  const baseCount = Math.max(0, Number(meta.strategyCount ?? 0) - consensusCount);
  const runningCohorts = strategies.reduce((sum, row) => sum + (row.pending?.cohorts ?? 0), 0);
  const lastEvaluated = strategies.map((row) => row.pending?.lastEvaluatedDate).filter(Boolean).sort().at(-1);
  $("#strategyMetrics").innerHTML = [
    ["기록 시작일", dayText(meta.firstDate) || "아직 없음", `${count((meta.signalDates ?? []).length)}거래일 기록`],
    ["추적 전략", `${count(meta.strategyCount)}개`, `기본 ${baseCount}개, 전략과 계열 수 ${consensusCount}개`],
    ["20일 결과까지 확정", `${count(meta.completedRecordCount)}건`, `진행 중 ${count(meta.pendingRecordCount)}건`],
    ["진행 중인 묶음", `${count(runningCohorts)}개`, lastEvaluated ? `${dayText(lastEvaluated)} 종가 기준` : ""]
  ].map(([label, value, sub]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}<small>${escapeHtml(sub)}</small></dd></div>`).join("");
  $("#gapDays").textContent = count(meta.missingSnapshotDates?.length);
  $("#costPct").textContent = finite(state.data.costPct) ? Number(state.data.costPct) : 0.23;
}

function renderVerdict(rows) {
  $(".verdict").removeAttribute("aria-busy");
  const { headline, notes } = strategyVerdict(rows, state.level, state.search ? "찾은 전략" : GROUP_NAMES[state.scope] ? `'${GROUP_NAMES[state.scope]}' 전략` : SCOPE_TITLES[state.scope]);
  $("#verdictHeadline").textContent = headline;
  $("#verdictNotes").innerHTML = notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("");
}

function renderSortControls() {
  const column = COLUMNS.find((item) => item.key === state.sortKey);
  $("#strategySort").value = state.sortKey;
  const direction = state.sortKey === "name"
    ? (state.sortDir === "asc" ? "가나다순" : "가나다 역순")
    : (state.sortDir === "asc" ? "낮은 순" : "높은 순");
  $("#strategySortDir").textContent = direction;
  return `${column.label} ${direction}`;
}

function render() {
  const scoped = scopedStrategies();
  const rows = scoped.filter((row) => matchesSearch(row) && (!state.enoughOnly || hasEnoughRecords(row)));
  renderVerdict(rows);
  renderMetrics();
  const order = renderSortControls();
  $("#strategyTableTitle").textContent = SCOPE_TITLES[state.scope];
  $("#strategyStatus").textContent = `${scoped.length}개 중 ${rows.length}개, ${order}`;
  const body = sortStrategies(rows).map(strategyRow).join("") || `<tr><td colspan="${COLUMNS.length}" class="empty">${emptyText()}</td></tr>`;
  $("#strategyTables").innerHTML = `<div class="tbl-wrap"><table class="tbl stack strategy-tbl"><thead><tr>${COLUMNS.map(headerCell).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
}

async function loadSummary() {
  const request = ++state.request;
  const { market } = state;
  $("#refreshBtn").setAttribute("aria-busy", "true");
  if (state.data) $("main").setAttribute("aria-busy", "true");
  try {
    const data = await fetchJson(`/api/strategy-validation?market=${market}`, { errorText: "전략 기록을 불러오지 못했습니다." });
    if (request !== state.request) return;
    state.data = data;
    clearFailure();
    render();
    syncDetail();
  } catch (error) {
    console.warn(error);
    if (request === state.request) showFailure(market);
  } finally {
    if (request === state.request) {
      $("#refreshBtn").removeAttribute("aria-busy");
      $("main").removeAttribute("aria-busy");
    }
  }
}

function marketScope(market) {
  return market === "ALL" ? "전체 시장" : marketName(market);
}

function pressChoice(selector, key) {
  document.querySelectorAll(`${selector} button`).forEach((item) => item.setAttribute("aria-pressed", String(item.dataset[key] === state[key])));
}

// Only a good answer takes the failure note away; drawing again does not.
function clearFailure() {
  $("#loadFailure").hidden = true;
  document.querySelectorAll("[data-recorded]").forEach((item) => { item.hidden = false; });
}

// The market goes back to the one the figures on screen are about.
function showFailure(wanted) {
  const failure = $("#loadFailure");
  const name = `${marketScope(wanted)} 전략 기록`;
  failure.hidden = false;
  if (state.data) {
    state.market = state.data.market;
    pressChoice("#strategyMarkets", "market");
    failure.textContent = `${name}을 불러오지 못했습니다. 지금 숫자는 앞서 받은 ${marketScope(state.market)} 기록입니다. ${wanted === state.market ? "위쪽 새로고침을 눌러 주세요." : "다시 골라 주세요."}`;
    return;
  }
  failure.textContent = `${name}을 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요.`;
  $(".verdict").removeAttribute("aria-busy");
  $("#verdictHeadline").textContent = "기록을 불러오지 못했습니다.";
  $("#strategyTables").innerHTML = "";
  $("#strategyStatus").textContent = "";
  document.querySelectorAll("[data-recorded]").forEach((item) => { item.hidden = true; });
}

/* ---------- one strategy ---------- */

function horizonTable(strategy) {
  const rows = [
    ["기록", (horizon) => count(block(strategy, horizon)?.n)],
    ["평균 수익", (horizon) => block(strategy, horizon)?.avgReturnPct, true],
    ["중앙값", (horizon) => block(strategy, horizon)?.medianReturnPct, true],
    ["시장 대비(%p)", (horizon) => block(strategy, horizon)?.avgExcessReturnPct, true, (value) => fixedPct(value).replace("%", "")],
    ["승률", (horizon) => rate(block(strategy, horizon)?.winRatePct)],
    ["손익비", (horizon) => plain(trades(strategy, horizon)?.profitFactor)],
    ["도중 최고", (horizon) => trades(strategy, horizon)?.avgMfePct, true],
    ["도중 최저", (horizon) => trades(strategy, horizon)?.avgMaePct, true]
  ];
  return `<table class="tbl horizon-tbl"><caption class="sr-only">기간별 성과</caption>
    <thead><tr><th class="l">${state.level === "cohorts" ? "하루 묶음" : "종목별"}</th>${HORIZONS.map((horizon) => `<th scope="col">${horizon}일 뒤</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([label, value, percent, format = fixedPct]) => `<tr><th scope="row" class="l">${label}</th>${HORIZONS.map((horizon) => {
      const shown = value(horizon);
      return percent ? `<td class="${tone(shown)}">${format(shown)}</td>` : `<td>${shown}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table>`;
}

function pendingLine(strategy) {
  const pending = strategy.pending ?? {};
  if (!pending.cohorts) return '<p class="muted">진행 중인 기록이 없습니다.</p>';
  return `<p>진행 중인 ${count(pending.cohorts)}묶음은 ${dayText(pending.lastEvaluatedDate)} 종가로 <span>평균 <b class="${tone(pending.avgReturnPct)}">${fixedPct(pending.avgReturnPct)}</b>입니다.</span></p>`;
}

function factorSummary(factors) {
  if (!factors) return "-";
  const parts = [
    factors.leaderGrade ? `주도력 ${factors.leaderGrade}${Number.isFinite(factors.leaderScore) ? ` ${factors.leaderScore}` : ""}` : null,
    Number.isFinite(factors.rs20) ? `상대강도 ${factors.rs20}` : null,
    Number.isFinite(factors.combinedScore) ? `진입 타이밍 ${factors.combinedScore}` : null,
    Number.isFinite(factors.rankingV2Tier) ? `반등 우선 ${factors.rankingV2Tier}단계` : null,
    Number.isFinite(factors.riskScore) ? `위험 ${factors.riskScore}` : null,
    Number.isFinite(factors.stabilizeScore) ? `하락 멈춤 ${factors.stabilizeScore}` : null,
    Number.isFinite(factors.drawdownPct) ? `2년 고점 대비 ${Math.round(factors.drawdownPct)}%` : null,
    factors.cafe ? "눌림목(CAFE)" : null,
    factors.mtt ? "장기추세(MTT)" : null,
    factors.actionable ? "진입판정" : null
  ].filter(Boolean);
  return escapeHtml(parts.join(", "));
}

function returnCell(label, net, gross, waiting, extra = "") {
  if (!finite(net)) return `<td data-label="${label}" class="muted">${waiting}</td>`;
  const before = finite(gross) ? `<span class="sub">비용 전 ${fixedPct(gross)}</span>` : "";
  return `<td data-label="${label}"><span class="${tone(net)}">${fixedPct(net)}</span>${before}${extra}</td>`;
}

function memberRow(row) {
  const { live } = row;
  const excess = row.outcomes?.["10"]?.excessReturnPct;
  const liveNote = live ? `<span class="sub">${count(live.tradingDaysElapsed)}거래일째</span><span class="sub">${dayText(live.lastEvaluatedDate)} 종가</span>` : "";
  return `<tr>
    <td class="l"><a class="name" href="${naverStockUrl(row.code)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.name)}</a> <span class="muted">${escapeHtml(row.strategyRank ? `${row.strategyRank}위, ${row.code}` : row.code)}</span><span class="sub">${factorSummary(row.factors)}</span></td>
    <td data-label="산 가격">${price(row.entryOpen)}<span class="sub">${dayText(row.entryDate) || "매수 대기"}</span></td>
    ${returnCell("지금", live?.currentReturnPct, live?.currentGrossReturnPct, "-", liveNote)}
    ${HORIZONS.map((horizon) => returnCell(`${horizon}일 뒤`, row.outcomes?.[horizon]?.netReturnPct, row.outcomes?.[horizon]?.grossReturnPct, "진행 중")).join("")}
    <td data-label="10일 시장 대비" class="${tone(excess)}">${fixedPoints(excess)}</td>
  </tr>`;
}

function memberTable(cohort) {
  return `<div class="tbl-wrap"><table class="tbl stack member-tbl">
    <thead><tr><th class="l">종목과 당시 점수</th><th>산 가격</th><th>지금</th>${HORIZONS.map((horizon) => `<th>${horizon}일 뒤</th>`).join("")}<th>10일<br>시장 대비</th></tr></thead>
    <tbody>${cohort.rows.map(memberRow).join("") || '<tr><td colspan="9" class="empty">그날 고른 종목이 없습니다.</td></tr>'}</tbody></table></div>`;
}

function cohortSummary(cohort, index) {
  const settled = cohort.cohortReturns?.["10"]?.returnPct;
  const result = (label, value) => `<span class="cohort-result">${label} <b class="${tone(value)}">${fixedPct(value)}</b></span>`;
  return `<details class="cohort" data-cohort="${index}">
    <summary><span class="cohort-date">${dayText(cohort.signalDate)} ${escapeHtml(marketName(cohort.market))}</span>
      <span class="muted">${cohort.validCount === cohort.targetCount ? `${count(cohort.validCount)}종목` : `${count(cohort.targetCount)}종목 중 ${count(cohort.validCount)}종목`}</span>
      ${result("10일 뒤", settled)}${result("진행 중", cohort.liveReturnPct)}</summary>
    <div class="cohort-body"></div>
  </details>`;
}

function renderCohorts() {
  $("#strategyCohorts").innerHTML = `<h3>날짜별로 고른 종목</h3>
    <p class="muted">하루 묶음으로 최근 ${count(detail.cohorts.length)}묶음입니다. 날짜를 누르면 종목, 당시 점수, 산 가격과 결과가 나옵니다. 큰 숫자는 비용을 뺀 수익률입니다.</p>
    ${detail.cohorts.map(cohortSummary).join("") || '<p class="empty">이 전략이 고른 종목이 아직 없습니다.</p>'}`;
}

function renderDetail(strategy) {
  $("#strategyDetailTitle").textContent = strategyName(strategy);
  $("#strategyDetailSub").textContent = [strategyRule(strategy), `${marketScope(state.data.market)} 기록입니다.`].filter(Boolean).join(". ");
  $("#strategyDetail").innerHTML = `${horizonTable(strategy)}${pendingLine(strategy)}`;
}

async function loadCohorts(id) {
  $("#strategyCohorts").innerHTML = '<h3>날짜별로 고른 종목</h3><div class="skeleton cohort-wait"></div>';
  try {
    const result = await fetchJson(`/api/strategy-validation/detail?id=${encodeURIComponent(id)}&market=${state.data.market}&limit=40`, { errorText: "날짜별 종목을 불러오지 못했습니다." });
    if (detail.id !== id) return;
    detail.cohorts = result.cohorts;
    renderCohorts();
  } catch (error) {
    console.warn(error);
    if (detail.id === id) $("#strategyCohorts").innerHTML = `<h3>날짜별로 고른 종목</h3><p class="empty">날짜별 종목을 불러오지 못했습니다. 창을 닫고 다시 열어 주세요.</p>`;
  }
}

function addressedStrategy() {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return ""; // a cut-off link such as "#%"
  }
}

// The open strategy lives in the address, so the phone's back button closes it.
function syncDetail() {
  const id = addressedStrategy();
  const strategy = (state.data?.strategies ?? []).find((row) => row.id === id);
  const dialog = $("#strategyDetailPanel");
  if (!strategy) {
    detail.id = null;
    if (dialog.open) dialog.close();
    return;
  }
  if (dialog.open && detail.id === id) return;
  detail.id = id;
  renderDetail(strategy);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  loadCohorts(id);
}

function closeDetail() {
  detail.id = null;
  if (!location.hash) return;
  if (detail.pushed) history.back();
  else history.replaceState(null, "", location.pathname + location.search);
  detail.pushed = false;
}

/* ---------- controls ---------- */

function bindChoice(selector, key, onChange) {
  $(selector).addEventListener("click", (event) => {
    const button = event.target.closest(`[data-${key}]`);
    if (!button) return;
    state[key] = button.dataset[key];
    pressChoice(selector, key);
    onChange();
  });
}

function renderIfReady() {
  if (state.data) render();
}

function renderEnoughLabel() {
  $("#strategyEnough").textContent = `기록 ${ENOUGH_RECORDS}${recordUnit(state.level)} 이상만`;
}

function sortBy(key) {
  state.sortDir = key === "name" ? "asc" : "desc";
  state.sortKey = key;
}

function flipSort() {
  state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
}

bindChoice("#strategyMarkets", "market", loadSummary);
bindChoice("#strategyScope", "scope", renderIfReady);
bindChoice("#strategyLevel", "level", () => {
  renderEnoughLabel();
  renderIfReady();
});

renderEnoughLabel();
$("#strategyEnough").addEventListener("click", (event) => {
  state.enoughOnly = !state.enoughOnly;
  event.currentTarget.setAttribute("aria-pressed", String(state.enoughOnly));
  renderIfReady();
});

$("#strategySearch").addEventListener("input", (event) => {
  state.search = event.target.value.trim();
  renderIfReady();
});

$("#strategySort").innerHTML = COLUMNS.map((column) => `<option value="${column.key}">${column.label}</option>`).join("");
$("#strategySort").value = state.sortKey;
$("#strategySort").addEventListener("change", (event) => {
  sortBy(event.target.value);
  renderIfReady();
});
$("#strategySortDir").addEventListener("click", () => {
  flipSort();
  renderIfReady();
});

$("#strategyTables").addEventListener("click", (event) => {
  const sortButton = event.target.closest("[data-sort]");
  if (sortButton) {
    if (state.sortKey === sortButton.dataset.sort) flipSort();
    else sortBy(sortButton.dataset.sort);
    render();
    $(`[data-sort="${state.sortKey}"]`).focus();
    return;
  }
  const detailButton = event.target.closest("[data-detail]");
  if (!detailButton) return;
  detail.pushed = true;
  location.hash = encodeURIComponent(detailButton.dataset.detail);
});

// Up to 40 days with dozens of stocks each: rows are built when a day is opened.
$("#strategyCohorts").addEventListener("toggle", (event) => {
  const body = event.target.querySelector(".cohort-body");
  if (event.target.open && body && !body.hasChildNodes()) body.innerHTML = memberTable(detail.cohorts[event.target.dataset.cohort]);
}, true);

$("#strategyDetailPanel").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});
$("#strategyDetailPanel").addEventListener("close", closeDetail);
$("#strategyDetailClose").addEventListener("click", () => $("#strategyDetailPanel").close());
$("#refreshBtn").addEventListener("click", loadSummary);
addEventListener("hashchange", syncDetail);

loadSummary();

import { dayText, escapeHtml, finite, naverStockUrl, price, toneClass } from "./lib/format.js";
import { fetchJson } from "./lib/api.js";
import { RANK_LABELS, count, fixedPct, fixedPoints, rankingVerdict, rate, round2 } from "./lib/validation.js";
import { marketName, plainWords, reboundStep } from "./lib/words.js";

const state = { data: null, market: "ALL", date: "", horizon: 5, shown: null, request: 0 };
const $ = (selector) => document.querySelector(selector);

const CUMULATIVE_LABELS = { Top1: "1위만", Top3: "3위까지", Top5: "5위까지", Top10: "10위까지" };
const STRATEGY_LABELS = {
  "CAFE O": "눌림목 통과",
  "CAFE X": "눌림목 미통과",
  "MTT O": "장기추세 통과",
  "MTT X": "장기추세 미통과",
  "CAFE+MTT": "둘 다 통과",
  "둘 다 없음": "둘 다 미통과"
};

function tone(value) {
  return toneClass(round2(value));
}

async function loadValidation() {
  const request = ++state.request;
  const { market, date } = state;
  const params = new URLSearchParams({ market });
  if (date) params.set("date", date);
  $("#refreshBtn").setAttribute("aria-busy", "true");
  if (state.data) $("main").setAttribute("aria-busy", "true");
  try {
    const data = await fetchJson(`/api/ranking-validation?${params}`, { errorText: "순위 기록을 불러오지 못했습니다." });
    if (request !== state.request) return;
    state.data = data;
    clearFailure();
    state.shown = { market, date };
    render();
  } catch (error) {
    console.warn(error);
    if (request === state.request) showFailure({ market, date });
  } finally {
    if (request === state.request) {
      $("#refreshBtn").removeAttribute("aria-busy");
      $("main").removeAttribute("aria-busy");
    }
  }
}

function renderVerdict() {
  $(".verdict").removeAttribute("aria-busy");
  const { headline, notes } = rankingVerdict(state.data.rankBuckets, state.horizon, state.date);
  $("#verdictHeadline").textContent = headline;
  $("#verdictNotes").innerHTML = notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("");
}

function renderDates() {
  const dates = (state.data.dates ?? []).map((date) => `<option value="${escapeHtml(date)}" ${date === state.date ? "selected" : ""}>${dayText(date) || escapeHtml(date)}</option>`);
  $("#validationDate").innerHTML = `<option value="">전체 기간</option>${dates.join("")}`;
}

function renderFacts() {
  const data = state.data;
  const facts = [
    ["기록 시작일", dayText(data.startDate) || "아직 없음"],
    ["기록한 거래일", `${count(data.observationTradingDays)}일`],
    ["지금 조건의 기록", `${count(data.observationCount)}건`],
    ["10일 결과까지 나온 기록", `${count(data.completedObservationCount)}건`],
    ["하나라도 결과가 나온 기록", `${count(data.completedAnyCount)}건`],
    ["읽지 못한 기록", `${count(data.invalidLines)}건`]
  ];
  $("#validationFacts").innerHTML = `<dl class="pairs">${facts.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}</dl>`;
}

// One zero line for the whole table, placed where the averages need it.
function averageScale(items) {
  const values = items.map((item) => Number(item.averageReturnPct) || 0);
  const low = Math.min(0, ...values);
  const span = Math.max(0, ...values) - low || 1;
  return (value) => ({ zero: (-low / span) * 100, left: ((Math.min(0, value) - low) / span) * 100, width: (Math.abs(value) / span) * 100 });
}

function averageBar(value, scale) {
  if (!finite(value)) return "";
  const bar = scale(Number(value));
  return `<span class="bar-line" aria-hidden="true" style="--zero:${bar.zero}%;--left:${bar.left}%;--width:${bar.width}%"><i class="${tone(value)}"></i></span>`;
}

function metricTable(groups, nameOf, title) {
  const rows = Object.entries(groups ?? {}).map(([label, horizons]) => [nameOf(label), horizons?.[state.horizon] ?? {}]);
  const scale = averageScale(rows.map(([, item]) => item));
  const body = rows.map(([label, item]) => `<tr>
    <th scope="row" class="l">${escapeHtml(label)}<span class="sub">${count(item.n)}건</span></th>
    <td class="average"><span class="average-cell">${averageBar(item.averageReturnPct, scale)}<b class="${tone(item.averageReturnPct)}">${fixedPct(item.averageReturnPct)}</b></span></td>
    <td class="${tone(item.medianReturnPct)}">${fixedPct(item.medianReturnPct)}</td>
    <td>${rate(item.winRatePct)}</td>
    <td class="${tone(item.averageExcessReturnPct)}">${fixedPoints(item.averageExcessReturnPct)}</td>
    <td class="range"><span class="${tone(item.averageMfePct)}">${fixedPct(item.averageMfePct)}</span><span class="${tone(item.averageMaePct)}">${fixedPct(item.averageMaePct)}</span></td>
  </tr>`).join("");
  return `<table class="tbl metric-tbl"><caption class="sr-only">${title}, ${state.horizon}거래일 뒤</caption>
    <thead><tr><th class="l">구분</th><th>평균</th><th>중앙값</th><th>승률</th><th>시장<br>대비</th><th>도중 최고,<br>최저</th></tr></thead>
    <tbody>${body || '<tr><td colspan="6" class="empty">결과가 나온 기록이 없습니다.</td></tr>'}</tbody></table>`;
}

function outcomeCell(outcome, label) {
  return outcome
    ? `<td data-label="${label}" class="result ${tone(outcome.netReturnPct)}">${fixedPct(outcome.netReturnPct)}</td>`
    : `<td data-label="${label}" class="result muted">대기</td>`;
}

function recentRow(row, showDate) {
  const passed = [row.cafePass ? "눌림목" : "", row.minerviniPass ? "장기추세" : ""].filter(Boolean);
  return `<tr>
    <td class="l"><div class="stock"><span class="rank">${escapeHtml(row.reviewRank)}</span><div>
      <a class="name" href="${naverStockUrl(row.ticker)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.name)}</a>${passed.map((label) => ` <span class="chip">${label}</span>`).join("")}
      <span class="sub">${showDate ? `${dayText(row.signalDate)} ` : ""}${price(row.currentPrice)}</span></div></div></td>
    <td class="l" data-label="반등 우선">${escapeHtml(row.rankingTier)}단계<span class="sub">${reboundStep(row.scoutStatus)}</span></td>
    <td data-label="주도력">${finite(row.leaderScore) ? escapeHtml(`${row.leaderGrade ?? ""} ${row.leaderScore}`) : "계산 못 함"}</td>
    <td data-label="2년 고점 대비">${fixedPct(row.drawdownFromHighPct)}</td>
    <td data-label="위험">${escapeHtml(row.riskScore ?? "-")}</td>
    <td data-label="하락 멈춤">${escapeHtml(row.stabilizeScore ?? "-")}</td>
    <td data-label="거래강도">${escapeHtml(row.liquidityScore ?? "-")}</td>
    ${outcomeCell(row.outcome5, "5일 뒤")}
    ${outcomeCell(row.outcome10, "10일 뒤")}
  </tr>`;
}

function renderRecent(target, market, rows) {
  const panel = $(`[data-recent="${market}"]`);
  panel.hidden = state.market !== "ALL" && state.market !== market;
  const showDate = new Set(rows.map((row) => row.signalDate)).size > 1;
  $(target).innerHTML = `<div class="tbl-wrap"><table class="tbl stack recent-tbl">
    <thead><tr><th class="l">종목</th><th class="l">반등 우선</th><th>주도력</th><th>2년 고점<br>대비</th><th>위험</th><th>하락<br>멈춤</th><th>거래<br>강도</th><th>5일 뒤</th><th>10일 뒤</th></tr></thead>
    <tbody>${rows.map((row) => recentRow(row, showDate)).join("") || '<tr><td colspan="9" class="empty">이 조건의 기록이 없습니다.</td></tr>'}</tbody></table></div>`;
}

function renderRecents() {
  const recent = state.data.recent ?? {};
  const dates = [...new Set(Object.values(recent).flat().map((row) => row.signalDate))].sort();
  const when = dates.length > 1 ? `${dayText(dates[0])}부터 ${dayText(dates.at(-1))}까지` : dayText(dates[0]);
  $("#validationStatus").textContent = when
    ? `${when} 기록입니다. ${state.date ? "" : "위에서 기록일을 고르면 지난 날의 순위와 결과가 나옵니다."}`
    : "이 조건의 기록이 없습니다.";
  renderRecent("#recentKospi", "KOSPI", recent.KOSPI ?? []);
  renderRecent("#recentKosdaq", "KOSDAQ", recent.KOSDAQ ?? []);
}

function renderTables() {
  const data = state.data;
  $("#rankBucketTable").innerHTML = metricTable(data.rankBuckets, (key) => RANK_LABELS[key], "순위 구간별 성과");
  $("#cumulativeTable").innerHTML = metricTable(data.cumulativeRanks, (key) => CUMULATIVE_LABELS[key], "상위 몇 위까지 담았을 때 성과");
  $("#tierTable").innerHTML = metricTable(data.tiers, (key) => `${key.slice(1)}단계`, "반등 우선 단계별 성과");
  $("#scoutTable").innerHTML = metricTable(data.scoutStatuses, reboundStep, "반등 매수 단계별 성과");
  $("#strategyTable").innerHTML = metricTable(data.strategies, (key) => STRATEGY_LABELS[key], "눌림목과 장기추세 통과 여부별 성과");
  $("#regimeTable").innerHTML = metricTable(data.marketRegimes, plainWords, "시장 분위기별 성과");
}

function render() {
  renderVerdict();
  renderDates();
  renderFacts();
  renderTables();
  renderRecents();
}

function scopeName({ market, date }) {
  return `${market === "ALL" ? "전체 시장" : marketName(market)}, ${dayText(date) || "전체 기간"}`;
}

function pressChoice(selector, key) {
  document.querySelectorAll(`${selector} button`).forEach((item) => item.setAttribute("aria-pressed", String(item.dataset[key] === String(state[key]))));
}

// Only a good answer takes the failure note away; drawing again does not.
function clearFailure() {
  $("#loadFailure").hidden = true;
  document.querySelectorAll("[data-recorded]").forEach((item) => { item.hidden = false; });
}

// The choices go back to what the figures on screen are about.
function showFailure(wanted) {
  const failure = $("#loadFailure");
  failure.hidden = false;
  if (state.data) {
    Object.assign(state, state.shown);
    pressChoice("#validationMarkets", "market");
    $("#validationDate").value = state.date;
    const changed = wanted.market !== state.market || wanted.date !== state.date;
    failure.textContent = `순위 기록(${scopeName(wanted)})을 불러오지 못했습니다. 지금 숫자는 앞서 받은 기록(${scopeName(state)})입니다. ${changed ? "다시 골라 주세요." : "위쪽 새로고침을 눌러 주세요."}`;
    return;
  }
  failure.textContent = `순위 기록(${scopeName(wanted)})을 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요.`;
  $(".verdict").removeAttribute("aria-busy");
  $("#verdictHeadline").textContent = "기록을 불러오지 못했습니다.";
  $("#rankBucketTable").innerHTML = "";
  document.querySelectorAll("[data-recorded]").forEach((item) => { item.hidden = true; });
}

function bindChoice(selector, key, onChange) {
  $(selector).addEventListener("click", (event) => {
    const button = event.target.closest(`[data-${key}]`);
    if (!button) return;
    state[key] = key === "horizon" ? Number(button.dataset.horizon) : button.dataset[key];
    pressChoice(selector, key);
    onChange();
  });
}

// Phones start with the main table only; wide screens have room for everything.
if (matchMedia("(min-width: 761px)").matches) {
  document.querySelectorAll("details.fold").forEach((item) => { item.open = true; });
}

bindChoice("#validationMarkets", "market", loadValidation);
bindChoice("#validationHorizons", "horizon", () => {
  if (!state.data) return;
  renderVerdict();
  renderTables();
});
$("#validationDate").addEventListener("change", (event) => {
  state.date = event.target.value;
  loadValidation();
});
$("#refreshBtn").addEventListener("click", loadValidation);

loadValidation();

import { fetchJson } from "./lib/api.js";
import { momentText, escapeHtml, finite, fmtInt, pct, pctTone, plainPct, price, stockLink } from "./lib/format.js";
import { clearFailure, day, emptyRow, factList, fillRows, pctPoint, showFailure, updateMore, whenOpened } from "./simulator-view.js";
import { COHORTS, agreementText, marketName, plainWords } from "./lib/words.js";

const UNIVERSES = {
  "screener-v1-mcap100-vol30": "시장마다 시가총액 상위 100종목과 거래량 상위 30종목",
  "legacy-unversioned": "범위를 적지 않은 예전 기록"
};
const HORIZONS = [0, 1, 3, 5, 10, 20];
const PORTFOLIO_HORIZONS = [5, 10, 20];
const PAGE_SIZE = 100;
const SHOW_ROWS = 20;

const state = {
  model: null,
  rows: [],
  shown: SHOW_ROWS,
  requested: false,
  loading: false
};

function horizonLabel(horizon) {
  return horizon === 0 ? "산 날" : `${horizon}일 뒤`;
}

function toned(value) {
  return `<b class="${pctTone(value)}">${pct(value)}</b>`;
}

function tonedPoint(value) {
  return `<b class="${pctTone(value)}">${pctPoint(value)}</b>`;
}

function cohortName(cohort, sub = "") {
  return `<td class="l"><b>${cohort.label}</b>${sub ? `<span class="sub">${sub}</span>` : ""}</td>`;
}

function fetchV2(offset = 0) {
  const params = new URLSearchParams({ offset: String(offset), limit: String(PAGE_SIZE) });
  return fetchJson(`/api/simulation-v2?${params}`);
}

async function loadV2({ append = false } = {}) {
  if (state.loading) return;
  state.requested = true;
  state.loading = true;
  try {
    const model = await fetchV2(append ? state.rows.length : 0);
    state.model = model;
    state.rows = append ? [...state.rows, ...(model.rows ?? [])] : [...(model.rows ?? [])];
    clearFailure("#evidenceFailure");
    clearFailure("#healthFailure");
    clearFailure("#recordsFailure");
    renderV2(model, append);
  } finally {
    state.loading = false;
  }
}

function healthText(health) {
  if (health.status === "good") return "정상";
  return health.status === "warn" ? "확인 필요" : "기록 대기";
}

function renderMetrics(model) {
  const health = model.health ?? {};
  const cohortFact = (id, label) => {
    const stat = model.cohorts?.[id] ?? {};
    return [label, `${fmtInt.format(stat.trades ?? 0)}건`, `신호가 나온 날 ${stat.signalDays ?? 0}일, 5일 뒤 ${toned(stat.horizons?.["5"]?.trades?.avgReturnPct)}`];
  };
  const box = document.querySelector("#simV2Metrics");
  box.classList.remove("loading");
  box.innerHTML = factList([
    ["쌓인 신호", `${fmtInt.format(model.meta?.totalCandidateRows ?? 0)}건`, `최근 신호 ${day(model.meta?.latestSignalDate)}`],
    cohortFact("core", "핵심 후보"),
    cohortFact("strong", "강한 후보"),
    ["자료 상태", healthText(health), `기록이 빠진 거래일 ${health.missingSnapshotDates?.length ?? 0}일`, health.status === "warn" ? "warn-text" : ""]
  ]);
}

function dayList(dates) {
  if (!dates.length) return "없음";
  const recent = dates.slice(-5);
  return `${dates.length}일 (${recent.length < dates.length ? "최근 5일은 " : ""}${recent.map(day).join(", ")})`;
}

function renderHealth(model) {
  const health = model.health ?? {};
  const indexDates = health.indexLastDate ?? {};
  document.querySelector("#simV2Health").innerHTML = [
    ["자동 기록 상태", healthText(health)],
    ["최근 신호", day(health.lastSignalDate)],
    ["마지막으로 신호를 저장한 때", momentText(health.lastSnapshotAt)],
    ["마지막으로 성과를 계산한 때", momentText(health.lastEvaluatedAt)],
    ["기록이 빠진 거래일", dayList(health.missingSnapshotDates ?? [])],
    ["거래일인지 확인하지 못한 날", dayList(health.unverifiedNoRecordDates ?? [])],
    ["읽지 못한 줄", `${health.invalidLines ?? 0}줄`],
    ["신호 당시 조건을 저장한 비율", plainPct(health.frozenConsensusCoveragePct)],
    ["산 날 결과가 있는 비율", plainPct(health.entryDayCoveragePct)],
    ["지수 자료", `코스피 ${day(indexDates.KOSPI)}, 코스닥 ${day(indexDates.KOSDAQ)}까지 저장, 비교 ${health.indexBenchmarkReady ? "가능" : "아직 불완전"}`],
    ["살펴본 종목 범위", Object.entries(model.meta?.universeVersions ?? {}).map(([id, count]) => `${UNIVERSES[id] ?? id} ${fmtInt.format(count)}건`).join(", ") || "예전 방식"]
  ].map(([term, text]) => `<dt>${term}</dt><dd>${escapeHtml(text)}</dd>`).join("");
}

function renderCohortSummary(model) {
  document.querySelector("#simV2Cohorts").innerHTML = COHORTS.map((cohort) => {
    const stat = model.cohorts?.[cohort.id] ?? {};
    const cells = HORIZONS.map((horizon) => {
      const { trades = {}, signalDays = {} } = stat.horizons?.[String(horizon)] ?? {};
      return `<td data-label="${horizonLabel(horizon)}">${toned(trades.avgReturnPct)}<span class="sub">승률 ${plainPct(trades.winRatePct)}, ${fmtInt.format(trades.n ?? 0)}건</span><span class="sub">신호일 평균 ${pct(signalDays.avgReturnPct)}, ${signalDays.n ?? 0}일</span></td>`;
    }).join("");
    return `<tr>${cohortName(cohort, `쌓인 신호 ${fmtInt.format(stat.trades ?? 0)}건, 신호가 나온 날 ${stat.signalDays ?? 0}일, 진행 중 ${fmtInt.format(stat.pending ?? 0)}건`)}${cells}</tr>`;
  }).join("");
}

function renderPortfolio(model) {
  document.querySelector("#simV2Portfolio").innerHTML = COHORTS.map((cohort) => {
    const cells = PORTFOLIO_HORIZONS.map((horizon) => {
      const p = model.portfolio?.[cohort.id]?.[String(horizon)] ?? {};
      return `<td class="wide" data-label="${horizon}일 보유">${toned(p.totalReturnPct)}<span class="sub">최대 하락폭 ${pct(p.realizedMaxDrawdownPct)}, 끝난 거래 ${p.completedTrades ?? 0}건, 동시에 최대 ${p.peakPositions ?? 0}종목</span><span class="sub">사지 못한 신호: 이미 보유 ${p.skippedDuplicate ?? 0}, 자리 없음 ${p.skippedCapacity ?? 0}, 현금 부족 ${p.skippedCash ?? 0}</span></td>`;
    }).join("");
    return `<tr>${cohortName(cohort)}${cells}</tr>`;
  }).join("");
}

function renderRobustness(model) {
  document.querySelector("#simV2Robustness").innerHTML = COHORTS.map((cohort) => {
    const stat = model.cohorts?.[cohort.id] ?? {};
    const { trades = {}, signalDays = {} } = stat.horizons?.["5"] ?? {};
    const stressed = (extra) => {
      const block = trades.stress?.[extra] ?? {};
      return `<td data-label="비용 ${extra}% 더">${toned(block.avgReturnPct)}<span class="sub">승률 ${plainPct(block.winRatePct)}</span></td>`;
    };
    return `<tr>
      ${cohortName(cohort, `시가 차이를 잰 신호 ${fmtInt.format(stat.gap?.n ?? 0)}건`)}
      <td class="wide" data-label="시가 차이"><b>${pct(stat.gap?.avgPct)}</b><span class="sub">5% 넘게 오른 비율 ${plainPct(stat.gap?.gapUp5Pct)}, 내린 비율 ${plainPct(stat.gap?.gapDown5Pct)}</span></td>
      <td data-label="5일 뒤">${toned(trades.avgReturnPct)}<span class="sub">승률 ${plainPct(trades.winRatePct)}</span></td>
      ${stressed("0.2")}
      ${stressed("0.5")}
      <td data-label="지수 대비">${tonedPoint(trades.avgIndexExcessReturnPct)}<span class="sub">같은 시장 지수</span></td>
      <td class="pair" data-label="신호일 평균">${toned(signalDays.avgReturnPct)}<span class="sub">${signalDays.n ?? 0}일, ${escapeHtml(signalDays.confidenceLabel ?? "-")}</span><span class="sub">95% 범위 ${pct(signalDays.ci95LowPct)} ~ ${pct(signalDays.ci95HighPct)}</span></td>
    </tr>`;
  }).join("");
}

function renderRegimes(model) {
  const rows = COHORTS.flatMap((cohort) => (model.cohorts?.[cohort.id]?.regimes ?? []).map((regime) => `<tr>
    ${cohortName(cohort, escapeHtml(regime.label))}
    <td data-label="신호일" class="wide">${regime.signalDays ?? 0}일<span class="sub">${fmtInt.format(regime.trades ?? 0)}건</span></td>
    ${PORTFOLIO_HORIZONS.map((horizon) => {
      const block = regime.horizons?.[String(horizon)] ?? {};
      return `<td data-label="${horizonLabel(horizon)}">${toned(block.avgReturnPct)}<span class="sub">승률 ${plainPct(block.winRatePct)}, ${fmtInt.format(block.n ?? 0)}건</span></td>`;
    }).join("")}
  </tr>`));
  document.querySelector("#simV2Regimes").innerHTML = rows.join("") || emptyRow(5, "지수 기록이 쌓이면 시장 상황별 결과를 보여 줍니다.");
}

function latestExcursion(row) {
  for (const horizon of [...HORIZONS].reverse()) {
    const outcome = row.outcomesV2?.[String(horizon)];
    if (outcome && (finite(outcome.mfePct) || finite(outcome.maePct))) return { horizon, mfePct: outcome.mfePct, maePct: outcome.maePct };
  }
  if (row.live) return { horizon: row.live.tradingDaysElapsed ?? null, mfePct: row.live.currentMFE, maePct: row.live.currentMAE };
  return { horizon: null, mfePct: null, maePct: null };
}

function agreementCell(row) {
  if (!row.strategyCount && !row.axisCount) return "계산한 전략 없음";
  const axes = (row.axisLabels ?? []).map(plainWords).join(", ") || "-";
  const names = (row.strategyNames ?? []).map(plainWords).join(", ") || "-";
  const source = row.frozenConsensus?.source === "frozen" ? "신호 당시에 저장한 조건" : "예전 기록이라 다시 계산한 조건";
  return `${agreementText(row)}<details class="lot-fold"><summary>조건 보기</summary><p class="sub">${escapeHtml(`계열: ${axes}`)}</p><p class="sub">${escapeHtml(`전략: ${names}`)}</p><p class="sub">${source}</p></details>`;
}

function notBoughtText(row) {
  return row.signalDate === state.model.meta?.latestSignalDate ? "다음 거래일 시가에 삽니다" : "산 기록이 없습니다";
}

function boughtCells(row) {
  const excursion = latestExcursion(row);
  const running = row.status !== "COMPLETE" && row.live;
  const fiveDays = row.outcomesV2?.["5"] ?? {};
  const horizons = HORIZONS.map((horizon) => `<td data-label="${horizonLabel(horizon)}">${toned(row.outcomesV2?.[String(horizon)]?.netReturnPct)}</td>`).join("");
  return `${horizons}
    <td data-label="진행 중">${running ? toned(row.live.currentReturnPct) : row.status === "COMPLETE" ? "끝남" : "-"}<span class="sub">산 날 ${day(row.entryDate)}</span></td>
    <td data-label="도중 최고와 최저">${excursion.horizon === null ? "-" : `${pct(excursion.mfePct)}, ${pct(excursion.maePct)}<span class="sub">${horizonLabel(excursion.horizon)}까지</span>`}</td>
    <td data-label="5일 지수 대비">${tonedPoint(fiveDays.indexExcessReturnPct)}${finite(fiveDays.excessReturnPct) ? `<span class="sub">전체 종목 대비 ${pctPoint(fiveDays.excessReturnPct)}</span>` : ""}</td>`;
}

function recordRow(row) {
  const chips = COHORTS.filter((cohort) => row[cohort.id]).map((cohort) => `<span class="chip">${cohort.label}</span>`).join(" ");
  const prices = row.entryDate
    ? `${price(row.signalPrice)} → ${price(row.entryOpen)}<span class="sub">시가 차이 ${pct(row.entryGapPct)}</span>`
    : price(row.signalPrice);
  return `<tr>
    <td class="l">${stockLink(row, "name")}<span class="sub">${marketName(row.market)} ${escapeHtml(row.code)}</span>${chips}</td>
    <td class="l day" data-label="신호일과 시장 상황">${day(row.signalDate)}, ${escapeHtml(row.regime?.label ?? "-")}<span class="sub">지수 20일 ${pct(row.regime?.ret20)}</span><span class="sub">흔들림 ${plainPct(row.regime?.vol20)}</span></td>
    <td class="pair" data-label="${row.entryDate ? "신호가와 산 값" : "신호가"}">${prices}</td>
    <td class="l wide" data-label="당시 겹친 조건">${agreementCell(row)}</td>
    ${row.entryDate ? boughtCells(row) : `<td class="l wide muted" colspan="9">${notBoughtText(row)}</td>`}
  </tr>`;
}

function totalRows() {
  return state.model?.meta?.filteredRows ?? state.model?.meta?.totalCandidateRows ?? 0;
}

function renderRecords(append = false) {
  fillRows(document.querySelector("#simV2Rows"), state.rows, {
    shown: state.shown,
    draw: recordRow,
    empty: emptyRow(13, "아직 쌓인 기록이 없습니다. 장 마감 뒤 자동으로 쌓입니다."),
    append
  });
  updateMore(document.querySelector("#simV2More"), Math.min(state.shown, state.rows.length), totalRows());
}

async function showMoreRecords() {
  const more = document.querySelector("#simV2More");
  const wanted = state.shown + SHOW_ROWS;
  if (wanted > state.rows.length && state.rows.length < totalRows()) {
    more.disabled = true;
    try {
      await loadV2({ append: true });
    } catch (error) {
      console.error(error);
      const box = document.querySelector("#recordsFailure");
      box.textContent = "다음 기록을 불러오지 못했습니다. 더 보기를 다시 눌러 주세요.";
      box.hidden = false;
      return;
    } finally {
      more.disabled = false;
    }
  }
  state.shown = wanted;
  renderRecords(true);
}

function renderV2(model, append = false) {
  document.querySelector("#simV2Status").textContent = model.meta?.latestSignalDate
    ? "신호가 나온 다음 거래일 시가에 샀을 때의 평균 수익률입니다. 비용을 뺀 값입니다."
    : "아직 쌓인 신호가 없습니다. 장 마감 뒤 자동으로 쌓입니다.";
  renderMetrics(model);
  renderHealth(model);
  renderCohortSummary(model);
  renderPortfolio(model);
  renderRobustness(model);
  renderRegimes(model);
  renderRecords(append);
}

function renderFailure(error) {
  console.error(error);
  showFailure("#evidenceFailure", "신호 기록을", Boolean(state.model));
  showFailure("#healthFailure", "자동 기록 상태를", Boolean(state.model));
  if (state.model) return;
  document.querySelector("#simV2Status").textContent = "";
  document.querySelector("#simV2Metrics").classList.remove("loading");
  for (const [id, columns] of [["#simV2Cohorts", 7], ["#simV2Portfolio", 4], ["#simV2Robustness", 7], ["#simV2Regimes", 5], ["#simV2Rows", 13]]) {
    document.querySelector(id).innerHTML = emptyRow(columns, "신호 기록을 불러오지 못했습니다.");
  }
}

document.querySelector("#simV2More").addEventListener("click", showMoreRecords);
document.querySelector("#refreshBtn").addEventListener("click", () => {
  if (state.requested) loadV2().catch(renderFailure);
});
for (const id of ["#evidence", "#rules"]) {
  whenOpened(document.querySelector(id), () => {
    if (!state.requested) loadV2().catch(renderFailure);
  });
}

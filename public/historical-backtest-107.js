import { fetchJson } from "./lib/api.js";
import { finite, plainPct } from "./lib/format.js";
import { byId, cell, count, emptyRow, fillFacts, nameCell, pct2, returnCell, runPage, strategyName, tone2, wirePicker } from "./research-view.js";

const TOP_ROWS = 10;
const PERIODS = { test: "2025.10~2026.7", train: "2024.9~2025.9", full: "전체 기간" };
let model = null;
let period = "test";
let hold = "10";
let filtering = "sample";

function selectRows() {
  return model.accounts.map((a) => ({ ...a, summary: a.holds?.[hold]?.[period] ?? {} })).filter((a) => {
    const n = Number(a.summary.trades ?? 0);
    if (filtering === "all") return true;
    if (filtering === "positive") return n >= 20 && Number(a.summary.pct || 0) > 0;
    return n >= 20;
  }).sort(byReturn);
}

function byReturn(a, b) {
  return Number(b.summary.pct ?? -Infinity) - Number(a.summary.pct ?? -Infinity) || a.id.localeCompare(b.id);
}

function accountReturn(s) {
  return Number(s.trades) ? returnCell("계좌 수익", s.pct) : cell("계좌 수익", "거래 없음", { tone: "muted" });
}

function shortRow(a) {
  const s = a.summary;
  return `<tr>
    ${nameCell(a)}
    ${cell("완료 거래", `${count(s.trades)}건`)}
    ${accountReturn(s)}
    ${cell("최대 하락폭", Number(s.trades) ? pct2(s.mdd) : "-")}
  </tr>`;
}

function fullRow(a) {
  const s = a.summary;
  const traded = Number(s.trades) > 0;
  return `<tr>
    ${nameCell(a, { detail: true })}
    ${cell("완료 거래", `${count(s.trades)}건`, { note: `매수 신호 ${count(s.signals)}건` })}
    ${accountReturn(s)}
    ${returnCell("이상 거래 뺀 수익", traded ? s.compare : null, { note: s.bad ? `의심 거래 ${count(s.bad)}건 따로 뺌` : "" })}
    ${cell("승률", traded ? plainPct(s.win) : "-")}
    ${cell("손익비", finite(s.pf) ? Number(s.pf).toFixed(2) : "-")}
    ${cell("최대 하락폭", traded ? pct2(s.mdd) : "-")}
  </tr>`;
}

function renderRows() {
  if (!model) return;
  const rows = selectRows();
  const none = "조건에 맞는 전략이 없습니다. 표시 조건을 바꿔 보세요.";
  byId("histStatus").textContent = `${PERIODS[period]}, ${hold}거래일 보유. 조건에 맞는 ${rows.length}개 중 ${Math.min(TOP_ROWS, rows.length)}개를 계산 수익이 높은 순서로 보여 줍니다. 매수 추천 순위가 아닙니다.`;
  byId("histFullStatus").textContent = `지금 고른 조건의 전략 ${rows.length}개`;
  byId("histTop").innerHTML = rows.slice(0, TOP_ROWS).map(shortRow).join("") || emptyRow(4, none);
  byId("histRows").innerHTML = rows.map(fullRow).join("") || emptyRow(7, none);
}

function renderSummary() {
  const sample = model.accounts.map((a) => ({ ...a, summary: a.holds?.["10"]?.test }))
    .filter((a) => Number(a.summary?.trades) >= 20).sort(byReturn);
  const winning = sample.filter((a) => Number(a.summary.pct) > 0).length;
  byId("histVerdict").textContent = `거래가 20건 이상인 ${sample.length}개 전략 중 ${winning}개가 이익이지만, 실제로 벌 수 있던 수익이 아닙니다.`;
  const best = sample[0];
  const before = best?.holds["10"].train;
  fillFacts("histMetrics", best && [
    strategyName(best.name),
    { text: pct2(best.summary.pct), tone: tone2(best.summary.pct) },
    pct2(best.summary.mdd),
    Number(before?.trades) ? { text: pct2(before.pct), tone: tone2(before.pct) } : "거래 없음",
    `${count(best.summary.trades)}건`
  ]);
  byId("histScale").textContent = `전략 ${count(model.accounts.length)}개에 보유 기간 4가지를 짝지은 계좌 ${count(model.accounts.length * 4)}개입니다. ${count(model.universe)}종목으로 만든 종목과 날짜 자료가 ${count(model.rawObservations)}개이고, 그중 20거래일 뒤 결과까지 끝난 것이 ${count(model.completeObservations)}개입니다.`;
}

wirePicker("historicalPeriods", (data) => { period = data.period; renderRows(); });
wirePicker("historicalHolds", (data) => { hold = data.hold; renderRows(); });
byId("historicalFilter").addEventListener("change", (event) => {
  filtering = event.target.value;
  renderRows();
});

runPage({
  what: "과거 계산 결과를",
  async load() {
    const json = await fetchJson("/historical-backtest-107.json", { cache: "no-cache" });
    if (!json.accounts?.length) throw new Error("empty backtest file");
    return json;
  },
  render(json) {
    model = json;
    renderSummary();
    renderRows();
  }
});

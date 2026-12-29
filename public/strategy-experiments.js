import { fetchJson } from "./lib/api.js";
import { dayText, escapeHtml } from "./lib/format.js";
import { strategyRule } from "./lib/words.js";
import { buildCandidateGuide, cautionNote } from "./strategy-candidate-guide.js";
import { evaluateResearchQualityGate } from "./strategy-quality-gate.js";
import { byId, cell, count, emptyRow, fillFacts, gapCell, gap2, gateMissingDays, gateReasons, nameCell, pct2, returnCell, runPage, strategyName, tone2, wirePicker } from "./research-view.js";

const RULES = {
  fixed3: "3일 보유", fixed5: "5일 보유", fixed10: "10일 보유", fixed20: "20일 보유",
  sl5_tp8_5: "-5% 손절, +8% 익절, 최대 5일",
  sl5_tp8_10: "-5% 손절, +8% 익절, 최대 10일",
  sl8_tp15_20: "-8% 손절, +15% 익절, 최대 20일"
};
// Signal dates of data.periods.
const PERIODS = { train: "2024.9~2025.7", validation: "2025.8~12", holdout: "2026.1~7" };
const LATE_DRAWDOWN = `${PERIODS.holdout} 최대 하락폭`;
const LATE_TRADES = `${PERIODS.holdout} 거래`;

let db = null;
let live = new Map();
let signalDates = [];
let filterMode = "qual";
let sortBy = "validation";
let selectedId = "LEADER_TOP5";

const ruleName = (id) => RULES[id] ?? id;
const buyText = (item) => `하루 ${item.cap}종목, ${item.priority === "native" ? "전략 순서" : "진입 타이밍 순서"}`;
const choiceText = (choice) => `${ruleName(choice.rule)}, ${buyText(choice)}`;

function passedLatePeriod(account) {
  const late = account.choice?.holdout;
  return Boolean(late && late.n >= 20 && late.net > 0 && late.drawdown >= -20 && late.clean > 0);
}

function candidateRow(account) {
  const recent = live.get(account.id);
  const past = account.choice?.holdout;
  return `<tr>
    ${nameCell(account)}
    ${returnCell("10일 평균 수익", recent?.net, { note: recent ? `실전 기록 ${count(recent.n)}건` : "" })}
    ${gapCell("시장 대비", recent?.excess)}
    ${returnCell(`과거 ${PERIODS.holdout} 수익`, past?.net)}
    ${cell("과거 최대 하락폭", pct2(past?.drawdown))}
    ${cell("과거에 고른 조건", account.choice ? choiceText(account.choice) : "기준을 통과한 조건 없음", { className: "l wide" })}
    <td class="wide"><button type="button" class="btn" data-view-strategy="${escapeHtml(account.id)}">42가지 조건 비교</button></td>
  </tr>`;
}

function renderCandidateGuide(groups) {
  byId("candidateGuide").innerHTML = groups.map((group) => `
    <tr class="group"><th class="l" colspan="7" scope="rowgroup"><b>${escapeHtml(group.title)}</b>${escapeHtml(group.subtitle)}</th></tr>
    ${group.accounts.map(candidateRow).join("") || emptyRow(7, live.size ? "지금 조건을 만족하는 전략이 없습니다." : "실전 기록이 없어 고르지 못했습니다.")}`).join("");
  byId("candidateGuideStatus").textContent = signalDates.length
    ? `실전 기록의 마지막 신호일은 ${dayText(signalDates.at(-1))}, 기록한 날은 ${signalDates.length}일입니다.`
    : byId("candidateGuideStatus").dataset.none;
}

function sortRows(rows) {
  const net = (account) => account.choice?.[sortBy]?.net ?? -1e9;
  return rows.sort((a, b) => sortBy === "name"
    ? strategyName(a.name).localeCompare(strategyName(b.name), "ko")
    : net(b) - net(a) || a.id.localeCompare(b.id));
}

function overviewRow(account) {
  const { choice } = account;
  const late = choice?.holdout;
  const recent = live.get(account.id);
  return `<tr>
    ${nameCell(account, { detail: true })}
    ${cell("고른 조건", choice ? choiceText(choice) : "기준 통과 못 함", { className: "l wide" })}
    ${returnCell(PERIODS.train, choice?.train.net)}
    ${returnCell(PERIODS.validation, choice?.validation.net)}
    ${returnCell(PERIODS.holdout, late?.net, { note: late && !passedLatePeriod(account) ? "기준 통과 못 함" : "" })}
    ${cell(LATE_DRAWDOWN, pct2(late?.drawdown))}
    ${cell(LATE_TRADES, late ? `${count(late.n)}건` : "-")}
    ${returnCell("무작위로 골랐다면", choice?.randomMedian)}
    ${returnCell("10일 평균 수익", recent?.net, { note: recent ? [`실전 기록 ${count(recent.n)}건`, `시장 대비 ${gap2(recent.excess)}`] : "" })}
  </tr>`;
}

function renderOverview() {
  if (!db) return;
  const rows = sortRows(db.accounts.filter((a) => filterMode === "all"
    || (filterMode === "qual" ? a.choice : passedLatePeriod(a))));
  byId("expStatus").textContent = `지금 고른 조건의 전략 ${rows.length}개. 통과했다는 말은 연구용 기준일 뿐 실제 매매 승인이 아닙니다.`;
  byId("expRows").innerHTML = rows.map(overviewRow).join("") || emptyRow(9, "조건에 맞는 전략이 없습니다.");
}

function variantRow(item, choice) {
  const chosen = choice && item.rule === choice.rule && item.cap === choice.cap && item.priority === choice.priority;
  return `<tr>
    <td class="l"><span class="name">${escapeHtml(ruleName(item.rule))}</span>${chosen ? '<span class="sub">2025년까지의 결과로 고른 조건</span>' : ""}</td>
    ${cell("매수 방식", buyText(item), { className: "l wide" })}
    ${returnCell(PERIODS.train, item.train.net)}
    ${returnCell(PERIODS.validation, item.validation.net)}
    ${returnCell(PERIODS.holdout, item.holdout.net)}
    ${cell(LATE_DRAWDOWN, pct2(item.holdout.drawdown))}
    ${cell(LATE_TRADES, `${count(item.holdout.n)}건`)}
  </tr>`;
}

function renderVariants() {
  if (!db) return;
  const account = db.accounts.find((a) => a.id === selectedId) ?? db.accounts[0];
  byId("expVariantStatus").textContent = `지금 고른 전략: ${strategyName(account.name)}`;
  const caution = cautionNote(account, live.get(account.id));
  byId("expStrategyInfo").innerHTML = [
    caution && `<p>${escapeHtml(caution)}</p>`,
    strategyRule(account) && `<p>${escapeHtml(strategyRule(account))}</p>`,
    `<p class="id">기록용 이름 ${escapeHtml(account.id)}</p>`
  ].filter(Boolean).join("");
  byId("expVariants").innerHTML = [...account.experiments]
    .sort((a, b) => Number(b.qualified) - Number(a.qualified) || b.validation.net - a.validation.net)
    .map((item) => variantRow(item, account.choice)).join("");
}

function renderGate(audit) {
  const gate = evaluateResearchQualityGate(audit, signalDates);
  const status = gate.status === "BLOCKED" ? "차단" : "직접 검토 필요";
  const reasons = gateReasons(gate.reasons).join(", ") || "기본값이 승인하지 않음";
  const missing = gateMissingDays(gate);
  byId("qualityGateSummary").textContent = `실제 매매 ${status}. 이유: ${reasons}. ${
    missing === null ? "" : `실전 기록이 빠진 거래일은 ${missing}일입니다. `}실제 자동주문에 쓸 수 있는 전략은 하나도 없습니다.`;
}

function renderFacts(first) {
  const recent = live.get(first?.id);
  const past = first?.choice?.holdout;
  fillFacts("expMetrics", [
    first ? strategyName(first.name) : live.size ? "지금은 없음" : "확인 못 함",
    { text: pct2(recent?.net), tone: tone2(recent?.net) },
    { text: gap2(recent?.excess), tone: tone2(recent?.excess) },
    { text: pct2(past?.net), tone: tone2(past?.net) },
    pct2(past?.drawdown)
  ]);
}

function render({ model, validation, audit }) {
  db = model;
  if (validation) {
    signalDates = validation.meta?.signalDates ?? [];
    live = new Map((validation.strategies ?? []).map((strategy) => {
      const block = strategy.horizons?.["10"]?.cohorts;
      return [strategy.id, { n: block?.n || 0, net: block?.avgReturnPct ?? null, excess: block?.avgExcessReturnPct ?? null }];
    }));
  }
  document.body.classList.toggle("no-data", !live.size);
  byId("expVerdict").textContent = `전략 ${db.strategies}개 중 ${db.preliminaryQualified}개가 1차 기준을, 그중 ${db.holdoutScreenPositive}개가 2026년 1~7월 기준까지 통과했지만, 실제 매매에 쓸 수 있는 전략은 없습니다.`;
  byId("expScale").textContent = `전략 ${count(db.strategies)}개, 매매 조건 ${db.accounts[0].experiments.length}가지, 기간 ${db.periods.length}개를 짝지어 ${count(db.experimentCount)}회 계산했습니다. 종목은 나중에 고른 명단의 ${count(db.universe)}개입니다.`;
  const select = byId("expStrategy");
  select.innerHTML = db.accounts.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(strategyName(a.name))}</option>`).join("");
  if (!db.accounts.some((a) => a.id === selectedId)) selectedId = db.accounts[0].id;
  select.value = selectedId;
  const groups = buildCandidateGuide(db.accounts, live);
  renderFacts(groups[0].accounts[0]);
  renderGate(audit);
  renderCandidateGuide(groups);
  renderOverview();
  renderVariants();
  if (validation) return "";
  return `실전 기록을 불러오지 못했습니다. ${live.size ? "앞서 받은 기록을" : "과거 계산만"} 보여 주는 중입니다. 위쪽 새로고침을 눌러 주세요.`;
}

byId("candidateGuide").addEventListener("click", (event) => {
  const id = event.target.closest("button[data-view-strategy]")?.dataset.viewStrategy;
  if (!db?.accounts.some((a) => a.id === id)) return;
  selectedId = id;
  byId("expStrategy").value = id;
  renderVariants();
  byId("expVariantPanel").open = true;
  byId("expVariantPanel").scrollIntoView({ block: "start" });
  byId("expStrategy").focus({ preventScroll: true });
});
wirePicker("expFilter", (data) => { filterMode = data.mode; renderOverview(); });
byId("expOrder").addEventListener("change", (event) => { sortBy = event.target.value; renderOverview(); });
byId("expStrategy").addEventListener("change", (event) => { selectedId = event.target.value; renderVariants(); });

const optionalJson = (url) => fetchJson(url, { cache: "no-cache" }).catch(() => null);

runPage({
  what: "실험 결과를",
  async load() {
    const [model, validation, audit] = await Promise.all([
      fetchJson("/strategy-experiments.json", { cache: "no-cache" }),
      optionalJson("/api/strategy-validation?market=ALL"),
      optionalJson("/strategy-data-quality.json")
    ]);
    if (model.schema !== "strategy-robustness-browser-v1" || model.accounts?.length !== 107) {
      throw new Error("incomplete experiment file");
    }
    return { model, validation, audit };
  },
  render
});

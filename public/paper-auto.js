import "./market-integrity-ui.js";
import { fetchJson, sharedJson } from "./lib/api.js";
import { momentText, escapeHtml, finite, fmtInt, pct, pctTone, plainPct, stockLink, toneClass } from "./lib/format.js";
import { clearFailure, day, emptyRow, factList, fillRows, showFailure, updateMore } from "./simulator-view.js";
import { accountName, accountRule, agreementText, exitRule, marketName } from "./lib/words.js";

const PAPER_URL = "/api/paper-auto";
const FIRST_ROWS = { queued: 5, open: 10, closed: 10 };
const MORE_ROWS = 30;
const PHONE_ACCOUNTS = 5;

const decimals = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const state = {
  model: null,
  account: "all",
  shown: { ...FIRST_ROWS }
};

function money(value) {
  return finite(value) ? `${fmtInt.format(Number(value))}원` : "-";
}

// Costs are fractions of a percent, so they keep two decimals.
function costPct(value) {
  return finite(value) ? `${decimals.format(Number(value))}%` : "-";
}

function displayAccounts(model) {
  return [...(model.comparisonAccounts ?? model.accounts ?? [])]
    .sort((a, b) => Number(b.summary?.totalReturnPct ?? -Infinity) - Number(a.summary?.totalReturnPct ?? -Infinity));
}

function accountTitle(account) {
  return `${accountName(account)}, ${exitRule(account)}`;
}

function exitReasonText(row) {
  if (row.exitReason === "TAKE_PROFIT") return "익절";
  if (row.exitReason === "STOP_LOSS") return "손절";
  if (row.exitReason === "STOP_LOSS_AMBIGUOUS") return "손절(익절 값에도 닿음)";
  if (row.exitReason === "TIME_EXIT") return "정한 기간이 지남";
  return "-";
}

// Several accounts often hold the same stock bought on the same day at the same price.
// One line per trade, with the accounts listed inside it.
function tradesOf(field, keyFields) {
  const trades = new Map();
  for (const account of displayAccounts(state.model)) {
    if (state.account !== "all" && account.id !== state.account) continue;
    for (const row of account[field] ?? []) {
      const key = keyFields.map((name) => row[name]).join("|");
      if (!trades.has(key)) trades.set(key, { row, lots: [] });
      trades.get(key).lots.push({ account, row });
    }
  }
  return [...trades.values()];
}

function lotList(lots, describe) {
  // With one account chosen its name is already in the filter above.
  if (state.account !== "all") return lots.map(({ row }) => `<div class="lots">${describe(row)}</div>`).join("");
  const items = lots.map(({ account, row }) => `<li><b>${escapeHtml(accountName(account))}</b> ${escapeHtml(exitRule(account))}${describe(row)}</li>`).join("");
  if (lots.length === 1) return `<ul class="lots">${items}</ul>`;
  return `<details class="lot-fold"><summary>계좌 ${lots.length}개</summary><ul class="lots">${items}</ul></details>`;
}

function heldLot(row) {
  return `<span>${fmtInt.format(row.quantity)}주, 산 금액 ${money(row.principal)}, 손익 <b class="${toneClass(row.unrealizedPnl)}">${money(row.unrealizedPnl)}</b></span>`;
}

function closedLot(row) {
  return `<span>${fmtInt.format(row.quantity)}주, 손익 <b class="${toneClass(row.pnl)}">${money(row.pnl)}</b></span>`;
}

function nameCell(row) {
  return `<td class="l">${stockLink(row, "name")}<span class="sub">${marketName(row.market)} ${escapeHtml(row.code)}</span></td>`;
}

function returnCell(row) {
  return `<td data-label="수익률" class="return ${pctTone(row.paperReturnPct)}"><b>${pct(row.paperReturnPct)}</b></td>`;
}

function costCell(row) {
  return `<td data-label="비용">${costPct(row.effectiveFrictionPct)}<span class="sub">추가 비용 ${costPct(row.executionSlippagePct)}</span></td>`;
}

function divergingBar(value, low, high) {
  const span = high - low || 1;
  const zero = ((0 - low) / span) * 100;
  const point = ((Number(value) - low) / span) * 100;
  return `<span class="diverge" aria-hidden="true" style="--zero:${zero.toFixed(2)}%;--from:${Math.min(zero, point).toFixed(2)}%;--len:${Math.abs(point - zero).toFixed(2)}%"><i></i></span>`;
}

function accountRow(account, low, high) {
  const s = account.summary ?? {};
  const differs = finite(s.comparableReturnPct) && pct(s.comparableReturnPct) !== pct(s.totalReturnPct);
  return `<tr>
    <td class="l"><button class="pick-account" type="button" data-account="${escapeHtml(account.id)}" title="이 계좌의 종목만 보기">${escapeHtml(accountName(account))}</button></td>
    <td class="l rule">${escapeHtml(exitRule(account))}</td>
    <td class="l total ${pctTone(s.totalReturnPct)}">${finite(s.totalReturnPct) ? divergingBar(s.totalReturnPct, low, high) : ""}<b>${pct(s.totalReturnPct)}</b>${differs ? `<span class="sub">가격 이상 거래를 빼면 ${pct(s.comparableReturnPct)}</span>` : ""}</td>
    <td data-label="승률">${plainPct(s.winRatePct)}</td>
    <td data-label="손익비">${finite(s.profitFactor) ? Number(s.profitFactor).toFixed(2) : "-"}</td>
    <td data-label="최대 하락폭">${pct(s.maxDrawdownPct)}</td>
    <td data-label="신호">${fmtInt.format(s.signalCount ?? 0)}건</td>
    <td data-label="보유">${s.openPositions ?? 0}종목</td>
    <td data-label="완료">${s.closedTrades ?? 0}건</td>
    <td data-label="평균 비용">${costPct(s.averageEffectiveFrictionPct)}</td>
    <td data-label="평가 자산">${money(s.equity)}</td>
  </tr>`;
}

function renderAccounts() {
  const accounts = displayAccounts(state.model);
  const returns = accounts.map((account) => Number(account.summary?.totalReturnPct)).filter(Number.isFinite);
  const low = Math.min(0, ...returns);
  const high = Math.max(0, ...returns);
  document.querySelector("#paperAutoAccounts").innerHTML = accounts.map((account) => accountRow(account, low, high)).join("")
    || emptyRow(11, "아직 모의 계좌가 없습니다.");

  const more = document.querySelector("#accountsMore");
  more.hidden = accounts.length <= PHONE_ACCOUNTS;
  more.textContent = more.getAttribute("aria-expanded") === "true" ? `${PHONE_ACCOUNTS}개만 보기` : `${accounts.length}개 계좌 모두 보기`;
}

function renderHeadline() {
  const accounts = displayAccounts(state.model);
  const best = accounts[0];
  if (!best) return;
  const winners = accounts.filter((account) => Number(account.summary?.totalReturnPct) > 0).length;
  const policy = state.model.arenaPolicy ?? {};
  document.querySelector("#paperAutoHeadline").textContent = winners
    ? `${accounts.length}개 계좌 가운데 ${winners}개가 이익입니다`
    : `${accounts.length}개 계좌 가운데 이익인 곳이 없습니다`;
  document.querySelector("#paperAutoStatus").textContent = `가장 나은 계좌는 ${accountTitle(best)}이고 누적 수익률은 ${pct(best.summary?.totalReturnPct)}, 끝난 거래는 ${best.summary?.closedTrades ?? 0}건입니다. ${day(policy.startSignalDate)} 신호부터 기록했고 ${momentText(state.model.generatedAt)}에 계산했습니다.`;
}

function renderNotes() {
  document.querySelector("#paperAutoNotes").innerHTML = displayAccounts(state.model).map((account) => {
    const s = account.summary ?? {};
    return `<tr>
      <td class="l"><b>${escapeHtml(accountName(account))}</b><span class="sub">${escapeHtml(exitRule(account))}</span></td>
      <td class="l wide" data-label="고르는 조건">${escapeHtml(accountRule(account))}</td>
      <td data-label="손절">${s.stopLossExits ?? 0}건</td>
      <td data-label="익절">${s.takeProfitExits ?? 0}건</td>
      <td data-label="기간 만료">${s.timeExits ?? 0}건</td>
      <td data-label="주문 막음">${s.marketStatusBlockedOrders ?? 0}건</td>
      <td data-label="가격 이상 제외">${s.integrityQuarantinedClosedTrades ?? 0}건</td>
      <td data-label="제외한 수익률" class="${pctTone(s.comparableReturnPct)}">${pct(s.comparableReturnPct)}</td>
    </tr>`;
  }).join("");
}

function renderRules() {
  const model = state.model;
  const policy = model.arenaPolicy ?? {};
  const slip = policy.slippageByLiquidity ?? {};
  const stop = policy.stopTakeExperiment ?? {};
  const days = policy.holdTradingDays ?? 3;
  const blocked = (model.accounts ?? []).reduce((sum, account) => sum + Number(account.summary?.marketStatusBlockedOrders ?? 0), 0);

  document.querySelector("#paperAutoMetrics").innerHTML = factList([
    ["비교 계좌", `${displayAccounts(model).length}개`, `고르는 방식 ${model.accounts?.length ?? 0}가지, 파는 규칙 ${model.exitVariants?.length ?? 1}가지`],
    ["계좌마다 시작한 돈", money(policy.initialCapitalPerAccount)],
    ["한 종목에 쓰는 돈", money(policy.positionBudget)],
    ["한 번에 담는 종목", `최대 ${policy.maxPositions ?? 10}개`],
    ["기본 비용", costPct(policy.trackerRoundTripCostPct), "사고파는 비용을 합친 값"],
    ["추가 비용", `${costPct(slip.highPct)}~${costPct(slip.lowPct)}`, "거래가 뜸한 종목일수록 큼"],
    ["실제 주문", "없음"]
  ]);

  document.querySelector("#paperAutoRules").innerHTML = [
    ["살 때", "장 마감 때 나온 신호를 고정하고 다음 거래일의 실제 시가에 삽니다. 전날보다 크게 뛰거나 내린 시가도 그대로 반영합니다."],
    ["팔 때", `계좌의 절반은 산 뒤 ${days}거래일째 종가에 팝니다. 나머지 절반은 ${stop.stopLossPct}%에서 손절하고 +${stop.takeProfitPct}%에서 익절하며, 둘 다 닿지 않으면 ${days}거래일째 종가에 팝니다.`],
    ["손절과 익절 값에 모두 닿으면", "장중에 어느 쪽이 먼저였는지 알 수 없어 손절로 계산하고 판 이유에 따로 적습니다."],
    ["사지 않는 경우", "이미 들고 있는 종목, 현금이 모자라거나 자리가 없는 주문은 건너뜁니다. 주식은 한 주 단위로만 삽니다."],
    ["비용", `기본 비용 ${costPct(policy.trackerRoundTripCostPct)}에 거래강도 ${slip.highThreshold} 이상은 ${costPct(slip.highPct)}, ${slip.midThreshold} 이상은 ${costPct(slip.midPct)}, 그 아래는 ${costPct(slip.lowPct)}를 더합니다.`],
    ["거래정지와 관리종목", `다음 시가에 사기 전에 막습니다. 지금까지 ${blocked}건을 막았습니다.`],
    ["반영하지 못한 것", "호가 잔량, 일부만 체결되는 경우, 상한가와 하한가 대기는 자료가 없어 추가 비용으로 대신합니다."],
    ["기록을 시작한 날", `${day(policy.startSignalDate)} 신호부터입니다. 지난 날짜를 거슬러 만들지 않았습니다.`],
    ["다른 화면과의 관계", "후보 순위와 전략별 실전 기록의 계산은 바꾸지 않습니다. AI는 주문에 관여하지 않습니다."]
  ].map(([term, text]) => `<dt>${term}</dt><dd>${escapeHtml(text)}</dd>`).join("");
}

const LISTS = {
  queued: { body: "#paperAutoQueued", more: "#queuedMore" },
  open: { body: "#paperAutoOpen", more: "#openMore" },
  closed: { body: "#paperAutoClosed", more: "#closedMore" }
};

function drawTrades(field, trades, draw, empty, append) {
  const shown = state.shown[field];
  fillRows(document.querySelector(LISTS[field].body), trades, { shown, draw, empty, append });
  updateMore(document.querySelector(LISTS[field].more), shown, trades.length);
}

function renderOpen(append = false) {
  const trades = tradesOf("open", ["code", "entryDate"])
    .sort((a, b) => Number(b.row.paperReturnPct ?? -Infinity) - Number(a.row.paperReturnPct ?? -Infinity));
  const winners = trades.filter(({ row }) => Number(row.paperReturnPct) > 0).length;
  document.querySelector("#paperAutoOpenStatus").textContent = trades.length
    ? `${trades.length}건 가운데 ${winners}건이 이익입니다. 이미 산 종목이며 오늘 새로 살 후보가 아닙니다.`
    : "이미 산 종목만 보여 줍니다. 오늘 새로 살 후보가 아닙니다.";
  drawTrades("open", trades, ({ row, lots }) => `
    <tr>
      ${nameCell(row)}
      ${returnCell(row)}
      <td data-label="산 날">${day(row.entryDate)}</td>
      <td data-label="산 값">${money(row.entryPrice)}</td>
      <td data-label="현재가">${money(row.currentPrice)}</td>
      <td data-label="산 뒤 거래일">${row.tradingDaysElapsed ?? "-"}일</td>
      ${costCell(row)}
      <td class="l wide">${lotList(lots, heldLot)}</td>
    </tr>`, emptyRow(8, state.account === "all" ? "지금 들고 있는 종목이 없습니다." : "이 계좌는 지금 들고 있는 종목이 없습니다."), append);
}

function renderQueued(append = false) {
  const trades = tradesOf("queued", ["code", "signalDate"])
    .sort((a, b) => b.lots.length - a.lots.length || Number(b.row.strategyCount ?? 0) - Number(a.row.strategyCount ?? 0));
  const orders = trades.reduce((sum, trade) => sum + trade.lots.length, 0);
  document.querySelector("#paperAutoQueuedStatus").textContent = trades.length
    ? `${trades.length}종목, 주문 ${orders}건이 다음 거래일 시가를 기다립니다. 계좌에 자리나 현금이 없거나 이미 들고 있는 종목이면 사지 않습니다.`
    : "장 마감 신호로 나온 주문이 있으면 다음 거래일 시가에 삽니다.";
  drawTrades("queued", trades, ({ row, lots }) => `
    <tr>
      ${nameCell(row)}
      <td data-label="신호일">${day(row.signalDate)}</td>
      <td data-label="신호가">${money(row.signalPrice)}</td>
      <td data-label="겹친 조건">${agreementText(row)}</td>
      <td class="l wide">${lotList(lots, () => "")}</td>
    </tr>`, emptyRow(5, "다음 거래일을 기다리는 주문이 없습니다."), append);
}

function renderClosed(append = false) {
  const trades = tradesOf("closed", ["code", "entryDate", "exitDate", "exitReason"])
    .sort((a, b) => String(b.row.exitDate).localeCompare(String(a.row.exitDate)));
  document.querySelector("#paperAutoClosedStatus").textContent = trades.length
    ? `이미 끝난 거래 ${fmtInt.format(trades.length)}건입니다. 최근에 판 것부터이고, 여러 계좌가 함께 한 거래는 한 줄로 묶었습니다.`
    : "이미 끝난 거래를 보여 줍니다.";
  drawTrades("closed", trades, ({ row, lots }) => `
    <tr>
      ${nameCell(row)}
      ${returnCell(row)}
      <td class="l" data-label="판 이유">${exitReasonText(row)}</td>
      <td class="dates" data-label="산 날과 판 날">${day(row.entryDate)} → ${day(row.exitDate)}</td>
      ${costCell(row)}
      <td class="prices" data-label="산 값과 판 값">${money(row.entryPrice)} → ${money(row.exitPrice)}</td>
      <td data-label="겹친 조건">${agreementText(row)}</td>
      <td class="l wide">${lotList(lots, closedLot)}</td>
    </tr>`, emptyRow(8, "아직 끝난 거래가 없습니다."), append);
}

function renderTrades() {
  renderOpen();
  renderQueued();
  renderClosed();
}

function renderAccountFilters() {
  const options = displayAccounts(state.model)
    .map((account) => `<option value="${escapeHtml(account.id)}">${escapeHtml(accountTitle(account))}</option>`).join("");
  document.querySelectorAll(".account-filter").forEach((select) => {
    select.innerHTML = `<option value="all">전체 계좌</option>${options}`;
    select.value = state.account;
  });
}

function chooseAccount(id) {
  state.account = id;
  state.shown = { ...FIRST_ROWS };
  document.querySelectorAll(".account-filter").forEach((select) => { select.value = id; });
  renderTrades();
}

function render() {
  clearFailure("#accountsFailure");
  clearFailure("#rulesFailure");
  renderHeadline();
  renderAccounts();
  renderNotes();
  renderAccountFilters();
  renderTrades();
  renderRules();
}

function renderFailure(error) {
  console.error(error);
  showFailure("#accountsFailure", "모의 계좌를", Boolean(state.model));
  showFailure("#rulesFailure", "운용 규칙을", Boolean(state.model));
  if (state.model) return;
  document.querySelector("#paperAutoStatus").textContent = "";
  document.querySelector("#paperAutoAccounts").innerHTML = emptyRow(11, "계좌 성적을 불러오지 못했습니다.");
  document.querySelector("#paperAutoNotes").innerHTML = emptyRow(8, "계좌 성적을 불러오지 못했습니다.");
  document.querySelector("#paperAutoOpen").innerHTML = emptyRow(8, "들고 있는 종목을 불러오지 못했습니다.");
  document.querySelector("#paperAutoQueued").innerHTML = emptyRow(5, "주문을 불러오지 못했습니다.");
  document.querySelector("#paperAutoClosed").innerHTML = emptyRow(8, "거래 기록을 불러오지 못했습니다.");
}

async function loadPaperAuto({ refresh = false } = {}) {
  const button = document.querySelector("#refreshBtn");
  button.setAttribute("aria-busy", "true");
  try {
    state.model = await (refresh ? fetchJson(PAPER_URL) : sharedJson(PAPER_URL));
    render();
  } catch (error) {
    renderFailure(error);
  } finally {
    button.removeAttribute("aria-busy");
  }
}

for (const [field, render] of [["queued", renderQueued], ["open", renderOpen], ["closed", renderClosed]]) {
  document.querySelector(LISTS[field].more).addEventListener("click", () => {
    state.shown[field] += MORE_ROWS;
    render(true);
  });
}

document.querySelectorAll(".account-filter").forEach((select) => {
  select.addEventListener("change", () => {
    // The choice also changes the lists above this one; keep the pressed control in place.
    const { top } = select.getBoundingClientRect();
    chooseAccount(select.value);
    window.scrollBy(0, select.getBoundingClientRect().top - top);
  });
});

document.querySelector("#paperAutoAccounts").addEventListener("click", (event) => {
  const button = event.target.closest("[data-account]");
  if (!button) return;
  chooseAccount(button.dataset.account);
  document.querySelector("#holdings").scrollIntoView();
  document.querySelector("#holdingsTitle").focus({ preventScroll: true });
});

document.querySelector("#accountsMore").addEventListener("click", (event) => {
  const open = event.currentTarget.getAttribute("aria-expanded") !== "true";
  event.currentTarget.setAttribute("aria-expanded", String(open));
  document.querySelector("#accounts").classList.toggle("accounts-all", open);
  renderAccounts();
});

document.querySelector("#refreshBtn").addEventListener("click", () => loadPaperAuto({ refresh: true }));

loadPaperAuto();

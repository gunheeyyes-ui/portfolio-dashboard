// 보유 종목: account line, holdings table, today's signals. It sits below the
// fold, so app.js imports it only when it comes near.
import { noteWords } from "./index-entry-review-core.js";
import { estimateMark, signedEok } from "./home-explorer.js";
import { fetchJson } from "./lib/api.js";
import { dayText, escapeHtml, fmtInt, fmtNum, momentText, pct, pctTone, plainPct, price, stockLink, toneClass } from "./lib/format.js";
import { SIGNAL_NAMES } from "./lib/words.js";

const COLUMNS = 8;

const state = {
  snapshot: null,
  filter: "all",
  query: "",
  sort: "priority-desc",
  live: true,
  open: new Set()
};

const $ = (selector) => document.querySelector(selector);

const THEME_NAME = {
  semiconductor: "반도체·부품",
  robotAi: "로봇·AI",
  bioMedical: "바이오·의료",
  energyPower: "에너지·전력",
  autoBattery: "자동차·2차전지",
  constructionShip: "건설·조선·해운",
  platform: "플랫폼·IT서비스"
};

function won(value) {
  return Number.isFinite(value) ? `${fmtInt.format(value)}원` : "-";
}

function dayChangeValue(row) {
  const quote = row.quote ?? {};
  const hasQuoteChange = Number.isFinite(quote.changeRate)
    && (Number.isFinite(quote.prevClose) || quote.changeRate !== 0);
  return hasQuoteChange ? quote.changeRate : row.strategy?.dayChangePct;
}

// The server writes its reasons in shorthand; same content in readable words.
function plainText(value) {
  return escapeHtml(String(value ?? "").split(" · ").map(noteWords).join(", "));
}

function actionChip(action) {
  const text = String(action ?? "");
  const caution = /금지|손절|보류/.test(text);
  const buy = !caution && /매수|눌림|우선|분할/.test(text);
  return `<span class="chip ${caution ? "caution" : buy ? "strong" : ""}">${plainText(text)}</span>`;
}

function hasTradeData(row) {
  return Number(row.supply?.tradingValue) > 0 && Number(row.supply?.marketCap) > 0;
}

function dataNotes(row) {
  const notes = [row.live ? `${row.quote?.market === "J" ? "한국거래소" : "현재"} 시세` : "시세 확인 필요"];
  if (row.investor?.investorAmountSource === "daily-confirmed") notes.push("확정 수급");
  else notes.push(row.investor?.available ? "추정 수급" : "수급 없음");
  if (String(row.quote?.source ?? "").includes("cached")) notes.push("저장해 둔 시세");
  if (!hasTradeData(row)) notes.push("거래 자료 부족");
  return notes.join(", ");
}

// ---------- account ----------

function renderAccount(summary) {
  const market = summary.marketContext ?? { mode: "중립", avgChange: 0, downCount: 0, totalCount: 0 };
  const caution = market.mode === "패닉" || market.mode === "방어";
  const facts = [
    ["평가금액", won(summary.totalValue), `${state.snapshot.rows.length}종목`],
    ["총 손익", won(summary.totalPnl), pct(summary.totalPnlPct), toneClass(summary.totalPnl)],
    ["장세", escapeHtml(market.mode), `평균 ${pct(market.avgChange)}, ${market.totalCount}종목 중 ${market.downCount}종목 하락`, caution ? "warn-text" : ""],
    ["거래강도 높은 종목", `${summary.strongLiquidityCount}개`, `평균 ${fmtNum.format(summary.avgLiquidityScore)}점, 유통주식 보정 ${summary.freeFloatAppliedCount}개`]
  ];
  $("#holdingFacts").innerHTML = facts
    .map(([label, value, sub, tone = ""]) => `<div><dt>${label}</dt><dd><span class="${tone}">${value}</span><small>${sub}</small></dd></div>`)
    .join("");
}

// The server keeps the holdings it had when the account does not answer.
function balanceFailed() {
  const { cloud, errors } = state.snapshot;
  return Boolean(cloud && errors?.some(({ type }) => type === "balance"));
}

function sourceText() {
  const { source, asOf, errors, judal, cloud } = state.snapshot;
  const mode = balanceFailed() ? null : cloud?.dataMode;
  const parts = [source === "kis-balance" ? "한국투자 실계좌 잔고" : source === "kis" ? "한국투자 시세, 보유 수량은 화면 캡처 기준" : "화면 캡처 기준 기본 자료"];
  if (judal?.source === "judal") parts.push("연속 순매수는 주달 참고");
  parts.push(`${momentText(asOf)} 기준`);
  if (mode === "INTRADAY_PARTIAL") parts.push("장중 시세로 계산한 값");
  if (mode === "INTRADAY_FULL") parts.push("마감 전에 다시 계산한 값");
  if (mode === "EOD_FULL") parts.push(`${dayText(cloud.marketDataAsOf)} 종가`);
  if (cloud?.refreshStatus === "running") parts.push("새로 계산하는 중");
  if (errors?.length) parts.push(`자료 ${errors.length}건 받지 못함`);
  return parts.join(", ");
}

function problemText() {
  const { asOf, cloud, errors, rows, source } = state.snapshot;
  if (balanceFailed()) {
    const kept = rows.length && source === "kis-balance" ? `계좌 잔고를 받지 못해 ${momentText(asOf)}에 받은 보유 종목을 보여 드립니다.` : "계좌 잔고를 받지 못했습니다.";
    return `${kept} 잠시 뒤 위쪽 새로고침을 눌러 주세요.`;
  }
  const failed = (cloud?.lastError && cloud.refreshStatus === "error") || errors?.some((error) => error.type === "live-load");
  return failed ? "최근 갱신이 실패해 마지막 정상 자료를 보여 드립니다. 잠시 뒤 위쪽 새로고침을 눌러 주세요." : "";
}

function showProblem(text) {
  $("#holdingProblem").hidden = !text;
  $("#holdingProblem").textContent = text;
}

// ---------- holdings table ----------

const FILTERS = {
  all: () => true,
  h3: (row) => row.strategy?.flags?.H3
};

function filteredRows(filter = state.filter) {
  const query = state.query.trim().toLowerCase();
  const passes = FILTERS[filter] ?? ((row) => row.tone === filter);
  return state.snapshot.rows
    .filter((row) => !query || row.name.toLowerCase().includes(query) || row.code.toLowerCase().includes(query))
    .filter(passes);
}

function sortRows(rows) {
  const [field, direction] = state.sort.split("-");
  const multiplier = direction === "asc" ? 1 : -1;
  const valueOf = (row) => {
    if (field === "value") return row.value ?? 0;
    if (field === "price") return row.price ?? 0;
    if (field === "liquidity") return row.supply?.liquidityScore ?? 0;
    if (field === "pnl") return row.pnlPct ?? 0;
    return row.priority ?? 0;
  };
  return [...rows].sort((a, b) => (valueOf(a) - valueOf(b)) * multiplier || (b.value ?? 0) - (a.value ?? 0));
}

function setSort(field) {
  const [current, direction] = state.sort.split("-");
  state.sort = `${field}-${current === field && direction === "desc" ? "asc" : "desc"}`;
  renderTable();
}

function detailHtml(row) {
  const { supply = {}, investor = {}, strategy = {}, indicators = {}, riskPlan = {} } = row;
  const groups = [
    ["수급", [
      ["외국인 순매수", `${signedEok(supply.foreignNetAmount)}, 연속 ${supply.foreignStreak ?? 0}일`],
      ["기관 순매수", `${signedEok(supply.instNetAmount)}, 연속 ${supply.instStreak ?? 0}일`],
      ["프로그램 순매수", signedEok(supply.programNetAmount)],
      ["최근 5일", `외국인 ${signedEok(investor?.foreignNetAmount5d)}, 기관 ${signedEok(investor?.instNetAmount5d)}`],
      ["큰손 순매수", `시가총액의 ${pct(supply.smartMoneyBodyPct)}, 거래대금의 ${pct(supply.smartMoneyTradingSharePct)}`],
      ["수급 기준일", dayText(investor?.latestInvestorDate) || "-"]
    ]],
    ["거래와 기술 지표", [
      [supply.usesFreeFloat ? "유통주식 회전율" : "시가총액 회전율", pct(supply.bodyTurnoverPct)],
      ["거래대금", supply.tradingValueRatio20 == null ? "-" : `20일 평균의 ${fmtNum.format(supply.tradingValueRatio20)}배`],
      ["추세", escapeHtml(row.trend)],
      ["RSI", indicators.synthetic || indicators.rsi14 == null ? "-" : fmtNum.format(indicators.rsi14)],
      ["체결강도", supply.strength ? fmtNum.format(supply.strength) : "-"],
      ["2차 저항선까지", pct(supply.pivotGapPct)]
    ]],
    ["가격 계획", [
      ["당일 평균가", strategy.vwapRecovered ? "위에 있음" : "아래에 있음"],
      ["오늘 흐름", strategy.bullishTurn ? "양봉" : "음봉"],
      ["손절 가격", price(riskPlan?.stopLoss)],
      ["익절 가격", price(riskPlan?.takeProfit1)],
      ["보는 기간", escapeHtml(strategy.horizon)],
      ["자료", dataNotes(row)]
    ]]
  ];
  const reasons = row.reasons?.length ? row.reasons : ["채운 조건 없음"];
  const signal = strategy.label && strategy.label !== "관망" ? plainText(strategy.label) : "없음";
  return `<p>단기 신호: <b>${signal}</b></p>
    <p class="holding-judgement">${plainText(row.judgement || "조건 추가 확인 필요")}</p>
    <div class="holding-groups">${groups.map(([title, pairs]) => `<div><h4>${title}</h4><dl class="pairs">${pairs.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}</dl></div>`).join("")}</div>
    <p class="muted">근거: ${reasons.map(plainText).join(", ")}</p>`;
}

function rowHtml(row) {
  const code = escapeHtml(row.code);
  const open = state.open.has(row.code);
  const { supply = {}, strategy = {} } = row;
  return `<tr>
      <td class="l">${stockLink(row, "name stock-link")}<span class="sub">${code}</span></td>
      <td class="l" data-label="신호">${actionChip(row.action)}</td>
      <td data-label="평가금액"><b>${won(row.value)}</b><span class="sub">${fmtInt.format(row.qty)}주, 평균 ${won(row.avgPrice)}</span></td>
      <td data-label="손익률"><b class="${pctTone(row.pnlPct)}">${pct(row.pnlPct)}</b><span class="sub">${won(row.pnl)}</span></td>
      <td data-label="현재가"><b>${price(row.price)}</b><span class="sub ${pctTone(dayChangeValue(row))}">전일 ${pct(dayChangeValue(row))}</span><span class="sub ${pctTone(strategy.change3dPct)}">3일 ${pct(strategy.change3dPct)}</span></td>
      <td data-label="거래강도"><b>${hasTradeData(row) ? supply.liquidityScore ?? 0 : "자료 없음"}</b></td>
      <td data-label="오늘 수급"><span class="sub">${estimateMark(row.investor)}외국인 ${signedEok(supply.foreignNetAmount)}</span><span class="sub">${estimateMark(row.investor)}기관 ${signedEok(supply.instNetAmount)}</span></td>
      <td class="wide"><button class="btn" type="button" data-holding="${code}" aria-expanded="${open}">${open ? "접기" : "자세히"}</button></td>
    </tr>${open ? `<tr class="holding-detail"><td class="l" colspan="${COLUMNS}">${detailHtml(row)}</td></tr>` : ""}`;
}

function renderTable() {
  const rows = sortRows(filteredRows());
  const [field, direction] = state.sort.split("-");
  document.querySelectorAll("#holdingTable [data-sort-field]").forEach((button) => {
    button.closest("th").setAttribute("aria-sort", button.dataset.sortField === field ? (direction === "desc" ? "descending" : "ascending") : "none");
  });
  $("#holdingSort").value = field;
  $("#holdingSortFlip").textContent = direction === "desc" ? "높은 순" : "낮은 순";
  document.querySelectorAll("#holdingFilters button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.filter === state.filter));
    button.querySelector(".count").textContent = filteredRows(button.dataset.filter).length;
  });
  $("#holdings").innerHTML = rows.map(rowHtml).join("")
    || `<tr><td class="empty" colspan="${COLUMNS}">조건에 맞는 보유 종목이 없습니다. ‘전체’를 누르거나 검색어를 지워 보세요.</td></tr>`;
}

// ---------- today's signals ----------

function renderTrades(trades) {
  $("#todayTrades").innerHTML = trades.map((row) => {
    const { strategy, supply } = row;
    const met = [
      strategy.flags.R && "우선 검토",
      (strategy.flags.F2 || strategy.flags.F) && "분할 후보",
      strategy.flags.H3 && SIGNAL_NAMES.H3,
      strategy.flags.I && "매수 보류"
    ].filter(Boolean);
    return `<tr>
      <td class="l">${stockLink(row, "name stock-link")}<span class="sub">${escapeHtml(row.code)}</span></td>
      <td class="l" data-label="신호">${actionChip(strategy.label)}</td>
      <td data-label="채운 조건">${met.join(", ") || "없음"}</td>
      <td data-label="보는 기간">${escapeHtml(strategy.horizon)}</td>
      <td data-label="거래강도"><b>${supply.liquidityScore}</b></td>
      <td data-label="3일 등락"><b class="${pctTone(strategy.change3dPct)}">${pct(strategy.change3dPct)}</b></td>
      <td data-label="연속 순매수">외국인 ${supply.foreignStreak}일, 기관 ${supply.instStreak}일</td>
      <td data-label="당일 평균가">${strategy.vwapRecovered ? "위" : "아래"}</td>
    </tr>`;
  }).join("") || `<tr><td class="empty" colspan="8">오늘 보유 종목에는 눌림목 신호가 없습니다. 거래강도 50점 이상, 3일 등락 -8%~+5%, 외국인이나 기관의 연속 순매수를 함께 채우면 여기에 나타납니다.</td></tr>`;
}

function renderSignalCounts(strategies) {
  const ready = strategies.R ?? 0;
  const counts = [
    ["우선 검토", ready, "거래강도 60 이상, 좁은 눌림, 당일 평균가 위"],
    ["분할 후보", Math.max((strategies.F ?? 0) - ready, 0), "5~10일 관점으로 조금씩 나눠 매수"],
    ["수급 관찰", strategies.B ?? 0, "연속 순매수는 있으나 눌림 미확인"],
    [SIGNAL_NAMES.H3, strategies.H3 ?? 0, "급락 뒤 당일 평균가 회복, 연속 순매수. 1~3일 단기만"],
    ["강한 관심", strategies.C ?? 0, "거래강도 70 이상, 추격 매수 금지"],
    ["매수 보류", strategies.I ?? 0, "급락한 뒤 회복하지 못함"]
  ];
  $("#signalCounts").innerHTML = counts
    .map(([label, count, sub]) => `<li><span>${label}<small>${sub}</small></span><b>${count}종목</b></li>`).join("");
}

function renderThemes(themes, listedPct) {
  // The rest, so that the bars add up to the whole account: listed holdings without a
  // theme, and what the broker counts in the total but does not list as a stock here.
  const untagged = listedPct - themes.reduce((sum, item) => sum + (Number(item.pct) || 0), 0);
  const items = themes.length ? [
    ...themes,
    { theme: "테마를 정하지 않은 종목", pct: untagged },
    { theme: "목록에 없는 보유분", pct: 100 - listedPct }
  ].filter((item) => Number(item.pct) >= 0.05) : themes;
  $("#themeList").innerHTML = items
    .map((item) => `<li><span>${escapeHtml(THEME_NAME[item.theme] ?? item.theme)}<span class="meter" style="--v:${Math.max(0, Math.min(100, Number(item.pct) || 0))}"><i></i></span></span><b>${plainPct(item.pct)}</b></li>`)
    .join("");
}

function render() {
  const { summary, rows } = state.snapshot;
  const hasHoldings = rows.length > 0;
  $("#holdingPanel").hidden = !hasHoldings && !balanceFailed();
  $("#holdingBody").hidden = !hasHoldings;
  $("#signalPanel").hidden = !hasHoldings || balanceFailed(); // "today's" signals of holdings kept from earlier
  showProblem(problemText());
  if (!hasHoldings) return;
  $("#sourceLabel").textContent = sourceText();
  renderAccount(summary);
  renderTable();
  renderTrades(summary.todayTrades ?? []);
  renderSignalCounts(summary.strategyCounts ?? {});
  const listed = rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
  renderThemes(summary.themeExposure ?? [], Number(summary.totalValue) > 0 ? listed / Number(summary.totalValue) * 100 : 100);
}

export async function loadHoldings(force = false) {
  try {
    state.snapshot = await fetchJson(`/api/snapshot?live=${state.live ? "1" : "0"}${force ? `&t=${Date.now()}` : ""}`, { timeoutMs: 180000 });
  } catch (error) {
    try {
      state.snapshot ??= await fetchJson("/api/snapshot?live=0&cached=1");
    } catch {
      $("#holdingPanel").hidden = false;
      $("#holdingBody").hidden = true;
      showProblem("보유 종목을 불러오지 못했습니다. 잠시 뒤 위쪽 새로고침을 눌러 주세요.");
      return;
    }
    state.snapshot.errors = [...(state.snapshot.errors ?? []), { type: "live-load", message: error.message }];
  }
  // The cloud snapshot has no live/screenshot switch.
  $("#fallbackBtn").hidden = Boolean(state.snapshot.cloud);
  render();
}

$("#fallbackBtn").addEventListener("click", (event) => {
  state.live = !state.live;
  event.currentTarget.textContent = state.live ? "화면 캡처 기준으로 보기" : "실시간 시세로 보기";
  loadHoldings();
});

$("#holdingSearch").addEventListener("input", (event) => {
  state.query = event.target.value;
  renderTable();
});

$("#holdingSort").addEventListener("change", (event) => setSort(event.target.value));
$("#holdingSortFlip").addEventListener("click", () => setSort(state.sort.split("-")[0]));

$("#holdingTable").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.sortField) return setSort(button.dataset.sortField);
  const code = button.dataset.holding;
  if (!state.open.delete(code)) state.open.add(code);
  renderTable();
  $(`[data-holding="${CSS.escape(code)}"]`).focus();
});

$("#holdingFilters").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  state.filter = button.dataset.filter;
  renderTable();
});

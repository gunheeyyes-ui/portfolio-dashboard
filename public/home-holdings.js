// 보유 종목 영역 (metrics, signals, themes, holdings table). It sits below the
// fold and is hidden on phones, so app.js imports it only when it comes near.
import { fetchJson } from "./lib/api.js";
import { fmtInt, fmtNum, pct, price, scoreTone, stockLink, toneClass, won } from "./lib/format.js";

const state = {
  snapshot: null,
  filter: "all",
  query: "",
  holdingSort: "priority-desc",
  live: true
};

const themeNames = {
  semiconductor: "반도체/부품",
  robotAi: "로봇/AI",
  bioMedical: "바이오/의료",
  energyPower: "에너지/전력",
  autoBattery: "자동차/2차전지",
  constructionShip: "건설/조선/해운",
  platform: "플랫폼/IT서비스"
};

function eok(value) {
  return `${fmtNum.format((value ?? 0) / 100000000)}억`;
}

function qty(value) {
  return `${fmtInt.format(value)}주`;
}

function dayChangeValue(row) {
  const quote = row.quote ?? {};
  const hasQuoteChange = Number.isFinite(quote.changeRate)
    && (Number.isFinite(quote.prevClose) || quote.changeRate !== 0);
  return hasQuoteChange ? quote.changeRate : row.strategy?.dayChangePct;
}

function ymd(value) {
  const text = String(value ?? "");
  if (!/^\d{8}$/.test(text)) return "-";
  return `${text.slice(2, 4)}.${text.slice(4, 6)}.${text.slice(6, 8)}`;
}

function valuationMarketLabel(market) {
  if (market === "NX") return "NXT 현재가 재평가";
  if (market === "UN") return "통합시세 재평가";
  if (market === "J") return "KRX 현재가 재평가";
  return `${market} 현재가 재평가`;
}

function quoteMarketLabel(market) {
  if (market === "NX") return "NXT";
  if (market === "UN") return "통합";
  if (market === "J") return "KRX";
  return market || "시세";
}

function actionTone(action) {
  if (action.includes("매수") || action.includes("눌림") || action.includes("우선") || action.includes("분할")) return "buy";
  if (action.includes("축소") || action.includes("익절")) return "sell";
  if (action.includes("금지") || action.includes("손절") || action.includes("보류")) return "danger";
  return "hold";
}

function liquidityDisplay(row) {
  const supply = row.supply ?? {};
  const hasMarketData = Number.isFinite(Number(supply.tradingValue)) && Number(supply.tradingValue) > 0
    && Number.isFinite(Number(supply.marketCap)) && Number(supply.marketCap) > 0;
  if (!hasMarketData) {
    return { value: "데이터 없음", tone: "missing", missing: true };
  }
  const score = supply.liquidityScore ?? 0;
  return { value: score, tone: scoreTone(score), missing: false };
}

function dataBadges(row) {
  const badges = [];
  if (row.live) badges.push({ tone: "good", text: quoteMarketLabel(row.quote?.market) });
  else badges.push({ tone: "caution", text: "시세확인" });
  if (row.investor?.investorAmountSource === "daily-confirmed") badges.push({ tone: "good", text: "확정수급" });
  else if (row.investor?.available) badges.push({ tone: "watch", text: "추정수급" });
  else badges.push({ tone: "caution", text: "수급없음" });
  if (String(row.quote?.source ?? "").includes("cached")) badges.push({ tone: "watch", text: "캐시" });
  if (!row.supply?.tradingValue || !row.supply?.marketCap) badges.push({ tone: "caution", text: "거래데이터 부족" });
  return badges;
}

function renderDataBadges(row) {
  return `<div class="data-badges">${dataBadges(row).map((badge) => `<span class="data-badge ${badge.tone}">${badge.text}</span>`).join("")}</div>`;
}

function streakClass(row) {
  const foreign = row.supply.foreignStreak ?? 0;
  const inst = row.supply.instStreak ?? 0;
  if (foreign >= 2 && inst >= 2) return "combo";
  if (foreign >= 3 || inst >= 3) return "strong";
  if (foreign >= 2 || inst >= 2) return "watch";
  return "plain";
}

function renderMetrics(summary) {
  const market = summary.marketContext ?? { mode: "중립", avgChange: 0, downCount: 0, totalCount: 0 };
  const accountBasis = state.snapshot?.accountSummary?.source === "kis-balance" ? " · 한국투자 잔고 기준" : "";
  const metrics = [
    [`장세 모드`, market.mode, `평균 ${pct(market.avgChange)} · 하락 ${market.downCount}/${market.totalCount}`, market.mode === "패닉" || market.mode === "방어" ? "negative" : ""],
    ["평가금액", won(summary.totalValue), `${state.snapshot.rows.length}종목`],
    ["총 손익", won(summary.totalPnl), `${pct(summary.totalPnlPct)}${accountBasis}`, toneClass(summary.totalPnl)],
    ["거래강도", `${summary.strongLiquidityCount}개`, `평균 ${fmtNum.format(summary.avgLiquidityScore)}점 · 유통보정 ${summary.freeFloatAppliedCount}개`]
  ];
  document.querySelector("#metrics").innerHTML = metrics.map(([label, value, sub, cls = ""]) => `
    <article class="metric">
      <div class="label">${label}</div>
      <div class="value ${cls}">${value}</div>
      <div class="sub">${sub}</div>
    </article>
  `).join("");
}

function renderActions(summary) {
  const strategies = summary.strategyCounts ?? {};
  const strictReady = strategies.R ?? 0;
  const pullbackCandidate = Math.max((strategies.F ?? 0) - strictReady, 0);
  const cards = [
    ["우선 검토", strictReady, "거래강도60 + 좁은 눌림 + VWAP"],
    ["분할 후보", pullbackCandidate, "5~10일 관점, 소액 분할"],
    ["수급 관찰", strategies.B ?? 0, "연속 수급은 있으나 눌림 미확인"],
    ["강수급 낙주", strategies.H3 ?? 0, "급락 후 VWAP 회복 + 연속수급"],
    ["강한 관심", strategies.C ?? 0, "거래강도70, 추격매수 금지"],
    ["매수보류", strategies.I ?? 0, "급락 미회복/물타기 금지"]
  ];
  document.querySelector("#actionGrid").innerHTML = cards.map(([label, count, sub]) => `
    <article class="action-card">
      <strong>${label}</strong>
      <span>${count}</span>
      <small>${sub}</small>
    </article>
  `).join("");
}

function renderThemes(summary) {
  document.querySelector("#themeList").innerHTML = summary.themeExposure.map((item) => `
    <div class="theme-row">
      <div class="theme-head">
        <span>${themeNames[item.theme] ?? item.theme}</span>
        <b>${fmtNum.format(item.pct)}%</b>
      </div>
      <div class="bar"><div class="fill" style="width:${Math.min(100, item.pct)}%"></div></div>
    </div>
  `).join("");
}

function renderTodayTrades(summary) {
  const trades = summary.todayTrades ?? [];
  document.querySelector("#todayTrades").innerHTML = trades.length ? trades.map((row) => `
    <article class="trade-row ${row.strategy.tone}">
      <div class="trade-main">
        <span class="badge ${row.strategy.tone === "watch" ? "hold" : row.strategy.tone}">${row.strategy.label}</span>
        ${stockLink(row, "stock-link trade-link")}
        <small>${row.code}</small>
      </div>
      <div class="trade-stats">
        <span><b>${row.strategy.grade}</b> 등급</span>
        <span><b>${row.supply.liquidityScore}</b> 거래강도</span>
        <span><b>${pct(row.strategy.change3dPct)}</b> 3일</span>
        <span><b>${row.supply.foreignStreak}</b>외 · <b>${row.supply.instStreak}</b>기</span>
        <span>${row.strategy.vwapRecovered ? "VWAP 위" : "VWAP 아래"}</span>
      </div>
      <div class="trade-prices">
        <span>${row.strategy.horizon}</span>
        <span>우선 ${row.strategy.flags.R ? "충족" : "-"}</span>
        <span>분할 ${row.strategy.flags.F2 || row.strategy.flags.F ? "후보" : "-"}</span>
        <span>낙주 ${row.strategy.flags.H3 ? "충족" : "-"}</span>
        <span>${row.strategy.flags.I ? "매수보류" : "관찰가능"}</span>
      </div>
    </article>
  `).join("") : `
    <article class="trade-empty">
      <strong>오늘 눌림목 핵심 후보 없음</strong>
      <span>거래강도 50점 이상, 3일 -8~+5%, 외/기관 연속수급 조합을 우선 확인합니다.</span>
    </article>
  `;
}

function filteredRows() {
  const query = state.query.trim().toLowerCase();
  const rows = state.snapshot.rows.filter((row) => {
    const matchesFilter = state.filter === "all" || row.tone === state.filter || (state.filter === "h3" && row.strategy?.flags?.H3);
    const matchesQuery = !query || row.name.toLowerCase().includes(query) || row.code.includes(query);
    return matchesFilter && matchesQuery;
  });
  return sortHoldingRows(rows);
}

function sortHoldingRows(rows) {
  const [field, direction] = state.holdingSort.split("-");
  const multiplier = direction === "asc" ? 1 : -1;
  const valueOf = (row) => {
    if (field === "value") return row.value ?? 0;
    if (field === "price") return row.price ?? 0;
    if (field === "liquidity") return row.supply?.liquidityScore ?? 0;
    if (field === "pnl") return row.pnlPct ?? 0;
    return row.priority ?? 0;
  };
  return [...rows].sort((a, b) => {
    const diff = valueOf(a) - valueOf(b);
    if (diff !== 0) return diff * multiplier;
    return (b.value ?? 0) - (a.value ?? 0);
  });
}

function setHoldingSort(field) {
  const [currentField, currentDirection] = state.holdingSort.split("-");
  const nextDirection = currentField === field && currentDirection === "desc" ? "asc" : "desc";
  state.holdingSort = `${field}-${nextDirection}`;
  renderTable();
}

function renderHoldingSortState() {
  const [field, direction] = state.holdingSort.split("-");
  document.querySelectorAll("[data-sort-field]").forEach((button) => {
    const active = button.dataset.sortField === field;
    button.classList.toggle("active", active);
    button.setAttribute("aria-sort", active ? (direction === "desc" ? "descending" : "ascending") : "none");
  });
  document.querySelectorAll("[data-sort-icon]").forEach((icon) => {
    const active = icon.dataset.sortIcon === field;
    icon.textContent = active ? (direction === "desc" ? "↓" : "↑") : "↕";
  });
}

function renderTable() {
  const rows = filteredRows();
  renderHoldingSortState();
  document.querySelector("#holdings").innerHTML = rows.map((row) => {
    const tone = actionTone(row.action);
    const reasons = row.reasons.length ? row.reasons : ["조건 미충족"];
    const liquidity = liquidityDisplay(row);
    return `
      <tr>
        <td><span class="badge ${tone}">${row.action}</span></td>
        <td>
          ${stockLink(row, "stock-name stock-link")}
          <div class="code">${row.code} · ${row.strategy.grade} · ${row.strategy.horizon}</div>
          ${renderDataBadges(row)}
        </td>
        <td>
          <div class="money-main">${won(row.value)}</div>
          <div class="cell-sub">${qty(row.qty)} · 평균 ${won(row.avgPrice)}</div>
        </td>
        <td>
          <div class="money-main">${price(row.price)}</div>
          <div class="price-change ${toneClass(dayChangeValue(row) ?? 0)}">전일 ${pct(dayChangeValue(row))}</div>
          <div class="price-change small ${toneClass(row.strategy.change3dPct ?? 0)}">3일 ${pct(row.strategy.change3dPct)}</div>
        </td>
        <td class="${toneClass(row.pnl)}">
          <div class="money-main">${pct(row.pnlPct)}</div>
          <div class="cell-sub ${toneClass(row.pnl)}">${won(row.pnl)}</div>
        </td>
        <td>
          <div class="score-pill ${liquidity.tone}">${liquidity.value}</div>
          <div class="cell-sub">${row.supply.usesFreeFloat ? "유통" : "시총"}회전 ${pct(row.supply.bodyTurnoverPct)}</div>
          <div class="cell-sub">폭증 ${row.supply.tradingValueRatio20 === null ? "-" : `${fmtNum.format(row.supply.tradingValueRatio20)}배`}</div>
          <div class="cell-sub">3일 ${pct(row.strategy.change3dPct)}</div>
        </td>
        <td>
          <div class="supply-lines">
            <span>외 ${eok(row.supply.foreignNetAmount)}</span>
            <span>기 ${eok(row.supply.instNetAmount)}</span>
            <span>프 ${eok(row.supply.programNetAmount)}</span>
          </div>
          <div class="streak-badge ${streakClass(row)}">연속 외 ${row.supply.foreignStreak}일 · 기 ${row.supply.instStreak}일</div>
          <div class="cell-sub">외/기관 기준 ${ymd(row.investor?.latestInvestorDate)}</div>
          <div class="cell-sub">5일 외 ${eok(row.investor?.foreignNetAmount5d ?? 0)} · 기 ${eok(row.investor?.instNetAmount5d ?? 0)}</div>
          <div class="cell-sub">큰손 ${pct(row.supply.smartMoneyBodyPct)} · 주도 ${pct(row.supply.smartMoneyTradingSharePct)}</div>
        </td>
        <td>
          <div class="money-main">${row.trend} · RSI ${row.indicators.synthetic || row.indicators.rsi14 === null ? "-" : fmtNum.format(row.indicators.rsi14)}</div>
          <div class="cell-sub">체결 ${row.supply.strength ? fmtNum.format(row.supply.strength) : "-"} · R2 ${row.supply.pivotGapPct === null ? "-" : pct(row.supply.pivotGapPct)}</div>
          <div class="cell-sub">${row.strategy.vwapRecovered ? "VWAP 위" : "VWAP 아래"} · ${row.strategy.bullishTurn ? "양봉" : "음봉"}</div>
          <div class="cell-sub">손절 ${price(row.riskPlan?.stopLoss)} · 익절 ${price(row.riskPlan?.takeProfit1)}</div>
        </td>
        <td>
          <div class="judgement-line">${row.judgement || "조건 추가 확인 필요"}</div>
          <div class="reason-list">${reasons.map((reason) => `<span class="reason">${reason}</span>`).join("")}</div>
        </td>
      </tr>
    `;
  }).join("") || `<tr><td colspan="9" class="loading">조건에 맞는 종목이 없습니다.</td></tr>`;
}

function render() {
  const { summary, source, asOf, errors } = state.snapshot;
  renderMetrics(summary);
  renderActions(summary);
  renderTodayTrades(summary);
  renderThemes(summary);
  renderTable();
  const valuationMarket = state.snapshot.accountSummary?.valuationMarket;
  const repriceText = valuationMarket ? ` · ${valuationMarketLabel(valuationMarket)}` : "";
  const sourceText = source === "kis-balance" ? `한국투자 실계좌 잔고${repriceText}` : (source === "kis" ? "한국투자 Open API · 스크린샷 보유 기준" : "스크린샷 기준 기본 데이터");
  const errText = errors?.length ? ` · 일부 실패 ${errors.length}건` : "";
  const judalText = state.snapshot.judal?.source === "judal" ? " · 주달 연속순매수 참고" : "";
  const cloud = state.snapshot.cloud;
  const modeText = cloud?.dataMode === "INTRADAY_PARTIAL"
    ? ` · 장중 부분갱신 · 전략판정 기준 ${cloud?.marketDataAsOf ?? "-"}`
    : (cloud?.dataMode === "INTRADAY_FULL"
      ? ` · 장중 전체 재계산 · EOD 미확정 · 기준 ${cloud?.marketDataAsOf ?? "-"}`
      : (cloud?.dataMode === "EOD_FULL" ? " · 장마감 확정" : ""));
  const refreshText = cloud?.refreshStatus === "running" ? " · 백그라운드 갱신 중" : "";
  const staleText = cloud?.lastError && cloud?.refreshStatus === "error" ? " · 최근 갱신 실패, 기존 정상 데이터 표시 중" : "";
  document.querySelector("#sourceLabel").textContent = `${sourceText}${judalText} · 데이터 기준 ${new Date(asOf).toLocaleString("ko-KR")}${modeText}${refreshText}${staleText}${errText}`;
}

function showMessage(text) {
  document.querySelector("#holdings").innerHTML = `<tr><td colspan="9" class="loading">${text}</td></tr>`;
}

export async function loadHoldings(force = false) {
  if (!state.snapshot) showMessage("실계좌 잔고, NXT 현재가, 거래강도, 외/기관 연속일수 계산 중...");
  try {
    state.snapshot = await fetchJson(`/api/snapshot?live=${state.live ? "1" : "0"}${force ? `&t=${Date.now()}` : ""}`, { timeoutMs: 180000 });
  } catch (error) {
    try {
      state.snapshot ??= await fetchJson("/api/snapshot?live=0&cached=1");
    } catch {
      showMessage("저장된 첫 정상 데이터를 준비 중입니다. 잠시 후 다시 확인해 주세요.");
      return;
    }
    state.snapshot.errors = [...(state.snapshot.errors ?? []), { type: "live-load", message: error.message }];
  }
  // The cloud snapshot has no live/screenshot switch.
  document.querySelector("#fallbackBtn").hidden = Boolean(state.snapshot.cloud);
  render();
}

document.querySelector("#fallbackBtn").addEventListener("click", (event) => {
  state.live = !state.live;
  event.currentTarget.textContent = state.live ? "스크린샷 기준" : "실시간 시도";
  loadHoldings();
});

document.querySelector("#search").addEventListener("input", (event) => {
  state.query = event.target.value;
  if (state.snapshot) renderTable();
});

document.querySelectorAll("[data-sort-field]").forEach((button) => {
  button.addEventListener("click", () => { if (state.snapshot) setHoldingSort(button.dataset.sortField); });
});

document.querySelector("#tabs").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  state.filter = button.dataset.filter;
  document.querySelectorAll("#tabs button").forEach((item) => item.classList.toggle("active", item === button));
  if (state.snapshot) renderTable();
});

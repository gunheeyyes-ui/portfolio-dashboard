// 보유 종목: what the account and the market data say about each stock, without a verdict on
// it. It sits below the fold, so app.js imports it only when it comes near.
import { estimateMark, signedEok } from "./home-explorer.js";
import { fetchJson } from "./lib/api.js";
import { dayText, escapeHtml, fmtInt, fmtNum, momentText, pct, pctTone, plainPct, price, stockLink, toneClass } from "./lib/format.js";
import { PASSWORD_NEEDED } from "./lib/words.js";

const COLUMNS = 6;
const RETRY = "잠시 뒤 위쪽 새로고침을 눌러 주세요.";

const state = {
  snapshot: null,
  query: "",
  sort: "value-desc",
  live: true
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

function dayChangeValue(quote, candles) {
  const hasQuoteChange = Number.isFinite(quote?.changeRate)
    && (Number.isFinite(quote.prevClose) || quote.changeRate !== 0);
  return hasQuoteChange ? quote.changeRate : candles.dayChangePct;
}

// ---------- account ----------

function renderAccount(summary) {
  const facts = [
    ["평가금액", won(summary.totalValue), `${state.snapshot.rows.length}종목`],
    ["총 손익", won(summary.totalPnl), pct(summary.totalPnlPct), toneClass(summary.totalPnl)]
  ];
  $("#holdingFacts").innerHTML = facts
    .map(([label, value, sub, tone = ""]) => `<div><dt>${label}</dt><dd><span class="${tone}">${value}</span><small>${sub}</small></dd></div>`)
    .join("");
}

// The server keeps the holdings it had when the account does not answer.
function balanceFailed() {
  return Boolean(state.snapshot.errors?.some(({ type }) => type === "balance"));
}

// "kis-balance", "kis", "fallback" or "none"; "-cached" follows when the server answers from its memory.
function cameFrom(source) {
  return String(state.snapshot.source).startsWith(source);
}

function fromAccount() {
  return cameFrom("kis-balance");
}

// A list typed in by hand never stands in for an account that does not answer; a snapshot
// saved by an earlier version may still hold one.
function hasHoldings() {
  return state.snapshot.rows.length > 0 && (fromAccount() || !balanceFailed());
}

function sourceText() {
  const { asOf, errors, cloud } = state.snapshot;
  const mode = balanceFailed() ? null : cloud?.dataMode;
  const parts = [fromAccount() ? "한국투자 실계좌 잔고" : cameFrom("kis") ? "한국투자 시세, 보유 수량은 화면 캡처 기준" : "화면 캡처 기준 기본 자료"];
  parts.push(`${momentText(asOf)} 기준`);
  if (mode === "INTRADAY_PARTIAL") parts.push("장중 시세로 계산한 값");
  if (mode === "INTRADAY_FULL") parts.push("마감 전에 다시 계산한 값");
  if (mode === "EOD_FULL") parts.push(`${dayText(cloud.marketDataAsOf)} 종가`);
  if (cloud?.refreshStatus === "running") parts.push("새로 계산하는 중");
  if (errors?.length) parts.push(`자료 ${errors.length}건 받지 못함`);
  return parts.join(", ");
}

function problemText() {
  const { asOf, cloud, errors } = state.snapshot;
  const failed = balanceFailed() || (cloud?.lastError && cloud.refreshStatus === "error") || errors?.some((error) => error.type === "live-load");
  if (!failed) return "";
  if (!hasHoldings()) return `계좌 잔고를 받지 못했습니다. ${RETRY}`;
  if (!fromAccount()) return `최근 갱신이 실패해 마지막 정상 자료를 보여 드립니다. ${RETRY}`;
  return `${momentText(asOf)}에 받은 보유 종목입니다. 지금 잔고는 받지 못했습니다. ${RETRY}`;
}

function showProblem(text) {
  $("#holdingProblem").hidden = !text;
  $("#holdingProblem").textContent = text;
}

// ---------- holdings table ----------

function foundRows() {
  const query = state.query.trim().toLowerCase();
  return state.snapshot.rows
    .filter((row) => !query || row.name.toLowerCase().includes(query) || row.code.toLowerCase().includes(query));
}

function sortRows(rows) {
  const [field, direction] = state.sort.split("-");
  const multiplier = direction === "asc" ? 1 : -1;
  const valueOf = (row) => {
    if (field === "price") return row.price ?? 0;
    if (field === "pnl") return row.pnlPct ?? 0;
    return row.value ?? 0;
  };
  return [...rows].sort((a, b) => (valueOf(a) - valueOf(b)) * multiplier || (b.value ?? 0) - (a.value ?? 0));
}

function setSort(field) {
  const [current, direction] = state.sort.split("-");
  state.sort = `${field}-${current === field && direction === "desc" ? "asc" : "desc"}`;
  renderTable();
}

// A snapshot saved by an earlier version made up the prices of stocks whose candles had failed.
function candlesOf(row) {
  const failed = state.snapshot.errors?.some(({ code, type }) => code === row.code && /history$/.test(type));
  return failed ? {} : row.indicators ?? {};
}

// Amounts that did not arrive are 0 as well: only an estimate or the date of a confirmed day tells.
function supplyHtml({ investor, supply = {} }) {
  const estimated = investor?.investorAmountSource === "estimate";
  if (!estimated && !investor?.latestInvestorDate) return "-";
  const lines = [
    `${estimateMark(investor)}외국인 ${signedEok(supply.foreignNetAmount)}`,
    `${estimateMark(investor)}기관 ${signedEok(supply.instNetAmount)}`,
    !estimated && `${dayText(investor.latestInvestorDate)} 확정`
  ];
  return lines.filter(Boolean).map((line) => `<span class="sub">${line}</span>`).join("");
}

function turnoverHtml({ supply = {} }, candles) {
  if (!(supply.tradingValue > 0 && candles.tradingValue20 > 0)) return "-";
  return `<b>${fmtNum.format(supply.tradingValueRatio20)}배</b><span class="sub">20일 평균 대비</span>`;
}

function rowHtml(row) {
  const candles = candlesOf(row);
  const dayChange = dayChangeValue(row.quote, candles);
  const day = row.live ? `<span class="sub ${pctTone(dayChange)}">전일 ${pct(dayChange)}</span>` : '<span class="sub">시세 확인 필요</span>';
  return `<tr>
      <td class="l">${stockLink(row, "name stock-link")}<span class="sub">${escapeHtml(row.code)}</span></td>
      <td data-label="평가금액"><b>${won(row.value)}</b><span class="sub">${fmtInt.format(row.qty)}주, 평균&nbsp;${won(row.avgPrice)}</span></td>
      <td data-label="손익률"><b class="${pctTone(row.pnlPct)}">${pct(row.pnlPct)}</b><span class="sub">${won(row.pnl)}</span></td>
      <td data-label="현재가"><b>${price(row.price)}</b>${day}<span class="sub ${pctTone(candles.change3dPct)}">3일 ${pct(candles.change3dPct)}</span></td>
      <td class="ex-flow" data-label="수급">${supplyHtml(row)}</td>
      <td data-label="거래대금">${turnoverHtml(row, candles)}</td>
    </tr>`;
}

function renderTable() {
  const [field, direction] = state.sort.split("-");
  document.querySelectorAll("#holdingTable [data-sort-field]").forEach((button) => {
    button.closest("th").setAttribute("aria-sort", button.dataset.sortField === field ? (direction === "desc" ? "descending" : "ascending") : "none");
  });
  $("#holdingSort").value = field;
  $("#holdingSortFlip").textContent = direction === "desc" ? "높은 순" : "낮은 순";
  $("#holdings").innerHTML = sortRows(foundRows()).map(rowHtml).join("")
    || `<tr><td class="empty" colspan="${COLUMNS}">찾는 보유 종목이 없습니다. 검색어를 지워 보세요.</td></tr>`;
}

// ---------- themes ----------

function renderThemes(themes, listedPct) {
  // The rest, so that the bars add up to the whole account: listed holdings without a
  // theme, and what the broker counts in the total but does not list as a stock here.
  const untagged = listedPct - themes.reduce((sum, item) => sum + (Number(item.pct) || 0), 0);
  const items = themes.length ? [
    ...themes,
    { theme: "테마를 정하지 않은 종목", pct: untagged },
    { theme: "목록에 없는 보유분", pct: 100 - listedPct }
  ].filter((item) => Number(item.pct) >= 0.05) : themes;
  $("#holdingThemes").hidden = !items.length;
  $("#themeList").innerHTML = items
    .map((item) => `<li><span>${escapeHtml(THEME_NAME[item.theme] ?? item.theme)}<span class="meter" style="--v:${Math.max(0, Math.min(100, Number(item.pct) || 0))}"><i></i></span></span><b>${plainPct(item.pct)}</b></li>`)
    .join("");
}

function render() {
  const { summary, rows } = state.snapshot;
  const shown = hasHoldings();
  $("#holdingPanel").hidden = !shown && !balanceFailed();
  $("#holdingBody").hidden = !shown;
  $("#sourceLabel").textContent = shown ? sourceText() : "";
  showProblem(problemText());
  if (!shown) return;
  renderAccount(summary);
  renderTable();
  const listed = rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
  renderThemes(summary.themeExposure ?? [], Number(summary.totalValue) > 0 ? listed / Number(summary.totalValue) * 100 : 100);
}

async function requestSnapshot(force) {
  try {
    return await fetchJson(`/api/snapshot?live=${state.live ? "1" : "0"}${force ? `&t=${Date.now()}` : ""}`, { timeoutMs: 180000 });
  } catch (error) {
    if (error.status === 403) throw error;
    const kept = state.snapshot ?? await fetchJson("/api/snapshot?live=0&cached=1");
    return { ...kept, errors: [...(kept.errors ?? []), { type: "live-load", message: error.message }] };
  }
}

export async function loadHoldings(force = false) {
  try {
    state.snapshot = await requestSnapshot(force);
  } catch (error) {
    $("#holdingPanel").hidden = false;
    $("#holdingBody").hidden = true;
    $("#sourceLabel").textContent = "";
    showProblem(error.status === 403 ? PASSWORD_NEEDED : `보유 종목을 불러오지 못했습니다. ${RETRY}`);
    return;
  }
  // Only a list typed in by hand has the live/screenshot switch.
  $("#fallbackBtn").hidden = Boolean(state.snapshot.cloud) || state.snapshot.holdingsSource !== "screenshot";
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
  const field = event.target.closest("button")?.dataset.sortField;
  if (field) setSort(field);
});

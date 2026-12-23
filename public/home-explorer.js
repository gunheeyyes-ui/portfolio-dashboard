// 시장 종목 탐색: one data set, two independently ranked markets.
import { rankMarketRowsV2, reboundRankingTier, compareReboundRankingV2 } from "./rebound-ranking-v2.js";
import { buildEntryTransitionLookup } from "./entry-transition.js";
import { fetchJson } from "./lib/api.js";
import {
  dateTime,
  escapeHtml,
  fmtNum,
  leaderTone,
  pct,
  price,
  scoreTone,
  stockLink,
  toneClass
} from "./lib/format.js";
import { allRows } from "./lib/market-data.js";

const MARKETS = ["KOSPI", "KOSDAQ"];
const ENTRY_MODES = new Set(["entry-all", "entry-new", "entry-maintain", "entry-reentry"]);
const FIRST_ROWS = 24;
const CHUNK_ROWS = 40;
const HISTORY_WAIT_MS = 1200;

const state = {
  screener: null,
  error: null,
  mode: "entry-new",
  modeTouched: false,
  sort: null,
  query: "",
  backgroundRefresh: null,
  history: null,
  historyPending: false,
  transitions: new WeakMap(),
  renderId: 0
};

const RS20_TOOLTIP = "RS(20D)\n최근 20거래일 수익률을 같은 시장(KOSPI/KOSDAQ) 종목끼리 비교한 상대강도.\n0~99이며 높을수록 최근 시장 대비 강함.\n매수신호 또는 Ranking 점수가 아님.";
const TIER_TOOLTIP = "Tier = 반등후보 검토 우선순위이며, 종목의 종합등급이나 매수등급이 아닙니다.\n(T2는 '매수 2등급'이라는 뜻이 아닙니다.)\n\nT1 최우선 · T2 하락정지 · T3 저위험\nT4~T5 후순위 · T6 제외";

// Tier is a property of the stock, not of the sort, so it stays visible in the
// entry modes too. On a phone the rank number's colour carries it.
const TIER_MODES = new Set(["rebound", ...ENTRY_MODES]);
const TIER_LABEL = {
  1: "T1 최우선",
  2: "T2 하락정지",
  3: "T3 저위험",
  4: "T4 후순위",
  5: "T5 후순위",
  6: "T6 제외"
};

function rankTierClass(row) {
  if (!TIER_MODES.has(state.mode)) return "";
  const tier = reboundRankingTier(row);
  return Number.isFinite(tier) ? `tier-${tier}` : "";
}

function rankCellTitle(row) {
  if (!TIER_MODES.has(state.mode)) return ` title="${TIER_TOOLTIP}"`;
  const tier = reboundRankingTier(row);
  const label = TIER_LABEL[tier] ?? `T${tier}`;
  return ` title="${label}\n\n${TIER_TOOLTIP}"`;
}

// Day-over-day Ranking V2 move. Only meaningful while the table is in its
// default Ranking V2 order — comparing a stored Ranking V2 rank against an
// RS-sorted or 거래강도-sorted position would be two different scales.
function rankMoveHtml(row) {
  if (state.sort || state.mode !== "rebound") return "";
  const move = row.rankMove;
  if (!move) return "";
  if (move.isNew) {
    return `<span class="rank-move new" title="직전 거래일(${move.previousSignalDate}) 순위 없음">NEW</span>`;
  }
  if (!Number.isFinite(move.delta)) return "";
  const base = `직전 거래일(${move.previousSignalDate}) ${move.previousRank}위 → 오늘 ${move.rank}위`;
  if (move.delta === 0) return `<span class="rank-move flat" title="${base} (변동 없음)">–</span>`;
  const up = move.delta > 0;
  return `<span class="rank-move ${up ? "up" : "down"}" title="${base}">${up ? "▲" : "▼"}${Math.abs(move.delta)}</span>`;
}

function rs20Tone(rs20) {
  if (!Number.isFinite(rs20)) return "muted";
  if (rs20 >= 90) return "rs-strong";
  if (rs20 >= 80) return "rs-good";
  if (rs20 >= 70) return "rs-mild";
  if (rs20 >= 40) return "rs-neutral";
  return "rs-weak";
}

function signedEok(value) {
  if (!Number.isFinite(Number(value))) return "-";
  const amount = Number(value) / 100000000;
  return `${amount > 0 ? "+" : ""}${fmtNum.format(amount)}억`;
}

const SE_BADGE_TOOLTIP = {
  "SE-MOM": "SE-MOM\nStockEasy 모멘텀 Easy 현재 편입",
  "SE-PEAK": "SE-PEAK\nStockEasy 피크 Easy 현재 편입",
  "SE-VALUE": "SE-VALUE\nStockEasy 밸류 Easy 현재 편입"
};

// Shown when a mode yields nothing. For 진입후보 this is a real answer, not a
// failure: the conditions are never relaxed and no substitute is promoted, so
// the message says so and points at the observation views instead.
//
// The table renders one section per market, so a market with no entries while
// the other has some must not claim there is nothing today — only the
// genuinely empty case gets the full "we do not relax conditions" wording.
function emptyMessage(market) {
  if (!ENTRY_MODES.has(state.mode)) return "조건에 맞는 종목이 없습니다.";
  const labels = {
    "entry-new": "신규 진입신호",
    "entry-maintain": "진입조건 유지",
    "entry-reentry": "재진입 신호",
    "entry-all": "진입조건 충족"
  };
  const otherMarket = market === "KOSPI" ? "KOSDAQ" : "KOSPI";
  const otherHasEntries = market ? visibleRows(otherMarket).length > 0 : false;
  if (otherHasEntries) return `${market} ${labels[state.mode]} 종목이 없습니다.`;
  return `오늘 ${labels[state.mode]} 종목이 없습니다.`
    + "<small>조건을 억지로 완화하지 않습니다. 다른 진입 상태나 종합타이밍·반등우선을 확인할 수 있습니다.</small>";
}

const SIM_BADGE = {
  candidate: { short: "분할", tip: "분할 후보 — 시뮬레이터가 오늘 진입하는 대상 (10일 관찰)" },
  ready: { short: "검토", tip: "우선 검토 — 시뮬레이터가 오늘 진입하는 대상 (5일 관찰)" },
  special: { short: "단기", tip: "단기 특수(강수급 낙주) — 시뮬레이터가 오늘 진입하는 대상 (3일 관찰)" }
};

function transitionOf(row) {
  return state.transitions.get(row) ?? null;
}

function shortSignalDate(value) {
  const text = String(value ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text.slice(5, 7)}/${text.slice(8, 10)}` : (text || "-");
}

function entryHistoryTitle(transition) {
  const recent = (transition?.recentSignalDates ?? []).join(" → ");
  const parts = ["OOS 진입판정 이력"];
  if (transition?.historyGap) {
    parts.push(
      `직전 거래일 ${transition.previousTradingDate ?? "-"} OOS 누락`,
      `가장 최근 기록 ${transition.previousSignalDate ?? "-"}`
    );
  } else {
    parts.push(
      `최초 ${transition?.firstSignalDate ?? "-"}`,
      transition?.historyBasis === "market-calendar"
        ? `연속 ${transition?.streakDays ?? "-"}거래일`
        : `기록상 연속 ${transition?.streakDays ?? "-"}회`,
      `누적 기록 ${transition?.totalSignalDays ?? "-"}회`
    );
  }
  if (transition?.key === "reentry" && transition?.lastSeenBefore) {
    parts.push(`직전 포착 ${transition.lastSeenBefore}`, `공백 ${transition.gapTradingDays ?? 0}거래일`);
  }
  if ((transition?.missingSelectionDates ?? []).length) {
    parts.push(`OOS 거래일 누락 ${transition.missingSelectionDates.join(", ")}`);
  }
  if (recent) parts.push(`최근 ${recent}`);
  return parts.join(" · ");
}

function entryHistorySummary(row) {
  const transition = transitionOf(row);
  if (!row?.simCategory?.actionable || !transition) return "";
  if (transition.historyGap) {
    return `<div class="cell-sub entry-history-line negative" title="${entryHistoryTitle(transition)}">진입이력 확인불가 · 직전 거래일 ${shortSignalDate(transition.previousTradingDate)} OOS 누락</div>`;
  }
  if (transition.key === "unknown") return "";
  const recent = (transition.recentSignalDates ?? []).slice(-4).map(shortSignalDate).join("·");
  const recentText = recent ? ` · 최근 ${recent}` : "";
  const streakText = transition.historyBasis === "market-calendar"
    ? `연속 ${transition.streakDays}거래일`
    : `기록상 연속 ${transition.streakDays}회`;
  return `<div class="cell-sub entry-history-line" title="${entryHistoryTitle(transition)}">진입후보 ${streakText} · 누적 기록 ${transition.totalSignalDays}회${recentText}</div>`;
}

function rowBadges(row) {
  const confirmation = row.confirmation ?? {};
  const stockEasy = row.stockEasy ?? {};
  const sim = row.simCategory ?? null;
  const transition = transitionOf(row);
  const transitionBadge = sim?.actionable && transition
    ? `<span class="strategy-badge ${transition.historyGap ? "danger" : transition.key === "new" ? "buy" : transition.key === "reentry" ? "se" : "hold"}" title="${entryHistoryTitle(transition)}">${transition.label}</span>`
    : "";
  const simBadge = sim?.actionable && SIM_BADGE[sim.key]
    ? `<span class="strategy-badge sim-entry" title="${SIM_BADGE[sim.key].tip}">${SIM_BADGE[sim.key].short}</span>`
    : "";
  const labels = [
    confirmation.minerviniPass ? "MTT" : null,
    confirmation.cafePass ? "CAFE" : null,
    stockEasy.seMomentum ? "SE-MOM" : null,
    stockEasy.sePeak ? "SE-PEAK" : null,
    stockEasy.seValue ? "SE-VALUE" : null
  ].filter(Boolean);
  return transitionBadge + simBadge + labels
    .map((label) => {
      const tone = label.startsWith("SE-") ? "se" : "buy";
      const title = SE_BADGE_TOOLTIP[label] ? ` title="${SE_BADGE_TOOLTIP[label]}"` : "";
      return `<span class="strategy-badge ${tone}"${title}>${label}</span>`;
    })
    .join("");
}

function modeRows(market) {
  const query = state.query.trim().toLowerCase();
  let rows = (state.screener?.rows?.[market] ?? []).filter((row) => !query || row.name.toLowerCase().includes(query) || row.code.includes(query));
  if (state.mode === "cafe") rows = rows.filter((row) => row.confirmation?.cafePass);
  if (state.mode === "mtt") rows = rows.filter((row) => row.confirmation?.minerviniPass);
  if (state.mode === "entry-all") rows = rows.filter((row) => row.simCategory?.actionable);
  if (state.mode === "entry-new") rows = rows.filter((row) => row.simCategory?.actionable && transitionOf(row)?.key === "new");
  if (state.mode === "entry-maintain") rows = rows.filter((row) => row.simCategory?.actionable && transitionOf(row)?.key === "maintain");
  if (state.mode === "entry-reentry") rows = rows.filter((row) => row.simCategory?.actionable && transitionOf(row)?.key === "reentry");
  return rows;
}

function defaultSort(rows) {
  if (state.mode === "rebound") return rankMarketRowsV2(rows);
  if (state.mode === "leader") return [...rows].sort((a, b) => Number(b.leader?.score ?? -1) - Number(a.leader?.score ?? -1)
    || Number(b.combined?.score ?? 0) - Number(a.combined?.score ?? 0));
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

function visibleRows(market) {
  const rows = modeRows(market);
  if (!state.sort) return defaultSort(rows);
  const [field, direction] = state.sort.split("-");
  const multiplier = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => (sortValue(a, field) - sortValue(b, field)) * multiplier || compareReboundRankingV2(a, b));
}

function setSort(field) {
  if (field === "rank") {
    state.sort = null;
    renderExplorer({ toTop: true });
    return;
  }
  const firstDirection = field === "risk" || field === "drawdown" ? "asc" : "desc";
  if (!state.sort || !state.sort.startsWith(`${field}-`)) state.sort = `${field}-${firstDirection}`;
  else state.sort = `${field}-${state.sort.endsWith("-asc") ? "desc" : "asc"}`;
  renderExplorer({ toTop: true });
}

function renderSortState() {
  const [rawField = "", direction = ""] = (state.sort ?? "").split("-");
  const field = rawField || "rank";
  document.querySelectorAll("[data-screener-sort-field]").forEach((button) => button.classList.toggle("active", button.dataset.screenerSortField === field));
  document.querySelectorAll("[data-screener-sort-icon]").forEach((icon) => {
    if (icon.dataset.screenerSortIcon === "rank") { icon.textContent = field === "rank" ? "●" : "↕"; return; }
    icon.textContent = icon.dataset.screenerSortIcon === field ? (direction === "desc" ? "↓" : "↑") : "↕";
  });
}

function scoutStatusLabel(status) {
  return {
    "정찰병 1주": "정찰병",
    "하락 정지 확인": "하락 정지",
    "1차 매수 검토": "반등 확인",
    "추가매수 금지": "고위험",
    "관찰 목록": "관찰"
  }[status] ?? "계산불가";
}

// Mobile shows a 2-character version of the same judgement so the badge
// never gets clipped at the right screen edge. Same source status, no
// change to the judgement itself.
function scoutStatusShort(status) {
  return {
    "정찰병 1주": "정찰",
    "하락 정지 확인": "정지",
    "1차 매수 검토": "반등",
    "추가매수 금지": "위험",
    "관찰 목록": "관찰"
  }[status] ?? "–";
}

function scoutStatusTone(row) {
  if (row.scout?.status === "추가매수 금지" || reboundRankingTier(row) === 6) return "danger";
  if (["1차 매수 검토", "하락 정지 확인"].includes(row.scout?.status)) return "buy";
  return "hold";
}

function renderRow(row, index) {
  const scout = row.scout ?? {};
  const leader = row.leader ?? {};
  const supply = row.supply ?? {};
  const combined = row.combined ?? {};
  return `<tr>
    <td${rankCellTitle(row)}><div class="rank-main ${rankTierClass(row)}">${index + 1}</div>${TIER_MODES.has(state.mode) ? `<div class="cell-sub rank-tier">T${reboundRankingTier(row)}</div>` : ""}${rankMoveHtml(row)}</td>
    <td><div class="stock-title-line">${stockLink(row, "stock-name stock-link")}<span class="strategy-badges">${rowBadges(row)}</span></div><div class="explorer-price-line"><b>${price(row.price)}</b><span class="${toneClass(row.changeRate ?? 0)}">전일 ${pct(row.changeRate)}</span><span class="${toneClass(row.changeRate3d ?? 0)}">3일 ${pct(row.changeRate3d)}</span></div>${entryHistorySummary(row)}</td>
    <td class="col-support"><b class="rs20-value ${rs20Tone(scout.rs20)}" title="${RS20_TOOLTIP}">${Number.isFinite(scout.rs20) ? scout.rs20 : "-"}</b></td>
    <td><span class="leader-badge ${leaderTone(leader.grade)}">${Number.isFinite(leader.score)
      ? `${leader.grade} ${leader.score}`
      : `<i class="judge-full">계산불가</i><i class="judge-short" title="계산불가">–</i>`}</span></td>
    <td class="col-support"><b>${pct(scout.drawdownFromHighPct)}</b></td>
    <td><b class="${Number(scout.riskScore ?? 100) <= 35 ? "good-score" : Number(scout.riskScore ?? 100) >= 65 ? "bad-score" : ""}">${scout.riskScore ?? "-"}</b></td>
    <td><b class="${Number(scout.stabilizeScore ?? 0) >= 65 ? "good-score" : ""}">${scout.stabilizeScore ?? "-"}</b></td>
    <td><div class="score-pill ${scoreTone(supply.liquidityScore ?? 0)}">${supply.liquidityScore ?? 0}</div><div class="cell-sub supply-compact">외 ${signedEok(supply.foreignNetAmount)} · 기 ${signedEok(supply.instNetAmount)}</div></td>
    <td class="col-timing"><b>${combined.score ?? 0}</b><div class="cell-sub">${combined.label ?? "관망"}</div></td>
    <td class="col-judge"><span class="badge judge-badge ${scoutStatusTone(row)}" title="${scoutStatusLabel(scout.status)}"><i class="judge-full">${scoutStatusLabel(scout.status)}</i><i class="judge-short">${scoutStatusShort(scout.status)}</i></span></td>
  </tr>`;
}

function statusText(counts) {
  const { screener, history } = state;
  if (!screener) return state.error ?? "";
  const rows = allRows(screener);
  const cloud = screener.cloud;
  const signalDate = screener.marketDataAsOf ?? "-";
  const parts = [
    `KOSPI ${counts.KOSPI} · KOSDAQ ${counts.KOSDAQ} 표시`,
    `두 시장 ${rows.length}종목 준비됨`,
    dateTime(screener.asOf)
  ];

  const basis = screener.marketDataAsOf ?? cloud?.marketDataAsOf ?? "-";
  if (cloud?.dataMode === "INTRADAY_PARTIAL") parts.push(`장중 시세만 갱신 · 전략판정 기준 ${basis}`);
  if (cloud?.dataMode === "INTRADAY_FULL") parts.push(`장중 전체 재계산 · EOD 미확정 · 기준 ${basis}`);
  if (cloud?.dataMode === "EOD_FULL") parts.push("장마감 확정");

  const actionable = rows.filter((row) => row.simCategory?.actionable);
  if (history) {
    const transitions = actionable.map(transitionOf);
    const count = (key) => transitions.filter((item) => item?.key === key).length;
    const distinct = (values) => [...new Set(values.filter(Boolean))].sort();
    const previous = distinct(transitions.map((item) => item?.previousTradingDate)).join("/") || "-";
    const start = distinct(transitions.map((item) => item?.historyStartDate))[0] ?? "-";
    const gaps = distinct(transitions.flatMap((item) => item?.missingSelectionDates ?? [])).filter((date) => date < signalDate);
    const unknown = transitions.filter((item) => !item || item.key === "unknown").length;
    parts.push(`진입판정 ${signalDate} 종가 ↔ 직전 거래일 ${previous}: 신규 ${count("new")} · 유지 ${count("maintain")} · 재진입 ${count("reentry")} · 이력시작 ${start}`);
    if (gaps.length) parts.push(`⚠ OOS 거래일 누락 ${gaps.length}일(${gaps.slice(-4).join(", ")})`);
    if (unknown) parts.push(`이력미확인 ${unknown}`);
  } else {
    parts.push(`진입판정 ${signalDate} 종가 · ${state.historyPending ? "이력 비교 중" : "이력 비교 준비 안 됨"}`);
  }

  if (state.backgroundRefresh?.status === "running" || (!state.backgroundRefresh && cloud?.refreshStatus === "running")) parts.push("백그라운드 갱신 중");
  if (cloud?.lastError && cloud?.refreshStatus === "error") parts.push("최근 갱신 실패, 기존 정상 데이터 표시 중");
  if (state.error) parts.push(`갱신 실패: ${state.error}`);
  else if (screener.errors?.length) parts.push(`일부 실패 ${screener.errors.length}건`);
  return parts.join(" · ");
}

function renderStatus() {
  const counts = Object.fromEntries(MARKETS.map((market) => [market, visibleRows(market).length]));
  document.querySelector("#screenerStatus").textContent = statusText(counts);
}

const pause = () => new Promise((resolve) => setTimeout(resolve));

async function appendRest(jobs, renderId) {
  for (const { tbody, rows } of jobs) {
    for (let start = FIRST_ROWS; start < rows.length; start += CHUNK_ROWS) {
      await pause();
      if (renderId !== state.renderId) return;
      const chunk = rows.slice(start, start + CHUNK_ROWS);
      tbody.insertAdjacentHTML("beforeend", chunk.map((row, index) => renderRow(row, start + index)).join(""));
    }
  }
}

function renderExplorer({ toTop = false } = {}) {
  const renderId = ++state.renderId;
  const jobs = [];
  for (const market of MARKETS) {
    const section = document.querySelector(`.market-ranking-section[data-market="${market}"]`);
    const wrap = section.querySelector(".screener-wrap");
    const tbody = section.querySelector("tbody");
    const rows = visibleRows(market);
    // A data refresh must not throw away the reader's scroll position.
    const keepScroll = !toTop && wrap.scrollTop > 0;
    const first = keepScroll ? rows : rows.slice(0, FIRST_ROWS);
    const empty = state.screener ? emptyMessage(market) : escapeHtml(state.error);
    section.querySelector(".market-ranking-header span").textContent = `시장 내 독립 순위 · ${rows.length}종목`;
    tbody.innerHTML = first.map(renderRow).join("") || `<tr><td colspan="10" class="loading empty-state">${empty}</td></tr>`;
    if (!keepScroll) {
      wrap.scrollTop = 0;
      jobs.push({ tbody, rows });
    }
  }
  renderSortState();
  renderStatus();
  appendRest(jobs, renderId);
}

function setMode(mode) {
  state.mode = mode;
  state.sort = null;
  document.querySelectorAll("#explorerModes button").forEach((button) =>
    button.classList.toggle("active", button.dataset.explorerMode === mode));
}

// 오늘 처음 발생한 진입신호를 먼저 보여주고, 없으면 재진입→유지 순으로 연다.
// 사용자가 직접 모드를 고른 뒤에는 다시 건드리지 않는다.
function applyDefaultMode({ keepSort }) {
  if (state.modeTouched || (keepSort && state.sort)) return;
  const actionable = allRows(state.screener).filter((row) => row.simCategory?.actionable);
  const has = (key) => actionable.some((row) => transitionOf(row)?.key === key);
  const mode = has("new") ? "entry-new"
    : has("reentry") ? "entry-reentry"
      : has("maintain") ? "entry-maintain"
        : actionable.length ? "entry-all" : "rebound";
  if (mode !== state.mode) setMode(mode);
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
  applyDefaultMode({ keepSort });
  renderExplorer();
}

export function loadEntryHistory() {
  return fetchJson("/api/entry-transition-history", { timeoutMs: 60000 }).catch(() => null);
}

// The entry history can be slow on the server, so the table waits for it only
// briefly and is re-sorted into 신규/유지/재진입 when it does arrive.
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

document.querySelector("#screenerMarkets").addEventListener("click", (event) => {
  const button = event.target.closest("[data-screener-sort-field]");
  if (button && state.screener) setSort(button.dataset.screenerSortField);
});

document.querySelector("#explorerModes").addEventListener("click", (event) => {
  const button = event.target.closest("[data-explorer-mode]");
  if (!button) return;
  state.modeTouched = true;
  setMode(button.dataset.explorerMode);
  if (state.screener) renderExplorer({ toTop: true });
});

let searchTimer = null;
document.querySelector("#screenerSearch").addEventListener("input", (event) => {
  state.query = event.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { if (state.screener) renderExplorer({ toTop: true }); }, 120);
});

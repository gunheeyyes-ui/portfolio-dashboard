import {
  buildEntryReviewCandidates,
  mergeEntryCandidates
} from "./entry-review-candidates.js";
import { basisText } from "./index-entry-review-core.js";
import { fetchJson } from "./lib/api.js";
import { escapeHtml, finite, fmtInt, fmtNum, pct, pctTone, plainPct, price, stockLink } from "./lib/format.js";
import { clearFailure, day, emptyRow, factList, showFailure, updateMore, whenNear, whenOpened } from "./simulator-view.js";
import { PASSWORD_NEEDED, agreementText, marketName, plainWords, reboundStep } from "./lib/words.js";

const FIRST_ROWS = 10;

const state = {
  data: null,
  requested: false,
  failed: null, // the error of the last request
  reviewCandidates: [],
  reviewLoaded: false,
  reviewFailed: false,
  shown: FIRST_ROWS
};

function money(value) {
  return finite(value) ? `${fmtInt.format(Number(value))}원` : "-";
}

async function loadSimulation({ record = false, force = false } = {}) {
  state.requested = true;
  const params = new URLSearchParams();
  if (record) params.set("record", "1");
  if (force) params.set("force", "1");
  if (force) params.set("t", Date.now());
  state.data = await fetchJson(`/api/simulation${params.toString() ? `?${params}` : ""}`, { timeoutMs: 240000 });
  state.failed = null;
  render();
}

function combinedCandidates() {
  return mergeEntryCandidates(state.data?.actionableToday ?? [], state.reviewCandidates);
}

// The server also judges the owner's own holdings, so the count says how many they are.
function entryCount() {
  const rows = state.data?.actionableToday ?? [];
  const held = rows.filter((row) => row.source === "holding").length;
  return `진입판정 ${rows.length}종목${held ? `(보유 ${held} 포함)` : ""}`;
}

function renderMetrics() {
  const summary = state.data?.summary ?? {};
  document.querySelector("#simMetrics").innerHTML = factList([
    ["들고 있는 종목", `${summary.openCount ?? 0}개`, `평가손익 ${money(summary.openPnlAmount ?? 0)}, <span class="${pctTone(summary.openPnlPct ?? 0)}">${pct(summary.openPnlPct ?? 0)}</span>`],
    ["끝난 거래", `${summary.closedCount ?? 0}건`, `실현손익 ${money(summary.realizedPnlAmount ?? 0)}, <span class="${pctTone(summary.realizedPnlPct ?? 0)}">${pct(summary.realizedPnlPct ?? 0)}</span>`],
    ["승률", plainPct(summary.winRate ?? 0), "끝난 거래 기준"],
    ["오늘 기록", state.data?.alreadyRanToday ? "마침" : "아직 안 함", `오늘 ${entryCount()}`]
  ]);
}

function signalChips(row) {
  return [
    row.coreCandidate && "핵심 후보",
    row.strongCandidate && "강한 후보",
    row.actualEntry && "진입판정",
    row.leaderReboundPass && "주도주 반등",
    row.cafePass && "눌림목(CAFE)",
    row.minerviniPass && "장기추세(MTT)"
  ].filter(Boolean).map((label) => `<span class="chip">${label}</span>`).join(" ");
}

function whyListed(row) {
  if (row.coreCandidate) return "시총 100위 안, 주도 순위 10위 안, 전략 5개 이상, 계열 3개 이상";
  if (row.strongCandidate) return "주도력 A, 상대강도 80 이상, 계열 3개 이상";
  return plainWords(row.judgement || row.reasons?.slice(0, 3).join(", ") || "진입판정을 통과함");
}

function number(value) {
  return finite(value) ? fmtInt.format(value) : "-";
}

function todayStatus(rows) {
  if (!state.data && !state.failed) return "오늘 신호를 확인하고 있습니다. 모의 계좌가 이미 들고 있는 종목과는 별개입니다.";
  if (!state.reviewLoaded && !state.reviewFailed) {
    return state.data
      ? `오늘 ${entryCount()}을 찾았고 핵심 후보와 강한 후보를 확인하고 있습니다.`
      : "핵심 후보와 강한 후보를 확인하고 있습니다.";
  }
  if (!rows.length) return "";
  const count = (key) => rows.filter((row) => row[key]).length;
  const parts = [
    state.reviewLoaded && `핵심 후보 ${count("coreCandidate")}종목`,
    state.reviewLoaded && `강한 후보 ${count("strongCandidate")}종목`,
    state.data && entryCount()
  ].filter(Boolean).join(", ");
  // asOf is when the server answered; the prices are from pricedAt, the verdicts may be older.
  const { dataMode, marketDataAsOf, pricedAt } = state.data ?? {};
  const basis = marketDataAsOf ? ` ${basisText({ dataMode, marketDataAsOf, asOf: pricedAt })}.` : "";
  return `모두 ${rows.length}종목입니다. ${parts}이며 한 종목이 여럿에 들 수 있습니다. 모의 계좌가 이미 들고 있는 종목과는 별개입니다.${basis}`;
}

function renderTodayFailure() {
  if (!state.failed && !state.reviewFailed) {
    clearFailure("#todayFailure");
    return;
  }
  const what = !state.reviewFailed ? "진입판정을" : state.failed ? "오늘 검토할 후보를" : "핵심 후보와 강한 후보를";
  showFailure("#todayFailure", what, Boolean((state.failed && state.data) || (state.reviewFailed && state.reviewLoaded)), state.reviewFailed ? null : state.failed);
}

function renderTodayCandidates() {
  const waiting = (!state.data && !state.failed) || (!state.reviewLoaded && !state.reviewFailed);
  const all = combinedCandidates();
  // Stocks that passed today's verdict sort last, so they are never left behind the button.
  const rows = all.filter((row, index) => index < state.shown || row.actualEntry);
  renderTodayFailure();
  document.querySelector("#simStatus").textContent = todayStatus(all);
  document.querySelector("#todayWrap").classList.toggle("loading", waiting);
  updateMore(document.querySelector("#todayMore"), rows.length, all.length);

  document.querySelector("#todayCandidates").innerHTML = rows.map((row) => `
    <tr>
      <td class="l">${stockLink(row, "name")}<span class="sub">${marketName(row.market || row.sourceLabel)} ${escapeHtml(row.code)}, ${price(row.price)} <span class="${pctTone(row.changeRate)}">${pct(row.changeRate)}</span></span></td>
      <td class="l wide">${signalChips(row)}</td>
      <td data-label="주도력">${finite(row.leaderScore) ? `${escapeHtml(row.leaderGrade ?? "-")} ${fmtNum.format(Number(row.leaderScore))}${finite(row.leaderRank) ? `<span class="sub">${row.leaderRank}위</span>` : ""}` : "-"}</td>
      <td data-label="상대강도">${number(row.rs20)}</td>
      <td data-label="겹친 조건">${finite(row.strategyCount) && finite(row.axisCount) ? agreementText(row) : "전략별 목록 참고"}</td>
      <td data-label="위험">${number(row.scoutRiskScore)}</td>
      <td data-label="하락 멈춤">${number(row.scoutStabilizeScore)}</td>
      <td data-label="2년 고점 대비">${pct(row.drawdownFromHighPct)}</td>
      <td data-label="3일 등락" class="${pctTone(row.changeRate3d)}">${pct(row.changeRate3d)}</td>
      <td class="l why" data-label="이유">${escapeHtml(whyListed(row))}</td>
    </tr>`).join("") || emptyRow(10, waiting
    ? "후보를 확인하고 있습니다."
    : state.failed || state.reviewFailed
      ? "후보를 불러오지 못했습니다."
      : "오늘은 핵심 후보, 강한 후보, 진입판정에 드는 종목이 없습니다.");
}

function entryReason(row) {
  const passed = [
    row.cafePass && "눌림목(CAFE)",
    row.minerviniPass && "장기추세(MTT)",
    row.leaderReboundPass && "주도주 반등"
  ].filter(Boolean).map((label) => `<span class="chip">${label}</span>`).join(" ");
  const reason = plainWords(row.judgement || row.reasons?.slice(0, 3).join(", ") || "-");
  return `${escapeHtml(reason)}
    <span class="sub">거래강도 ${row.liquidityScore}, 연속 순매수 외국인 ${row.foreignStreak}일, 기관 ${row.instStreak}일</span>
    <span class="sub">주도력 ${Number.isFinite(row.leaderScore) ? `${escapeHtml(row.leaderGrade)} ${row.leaderScore}` : "기록 없음"}, 반등 ${row.scoutStatus ? reboundStep(row.scoutStatus) : "기록 없음"}, 하락 멈춤 ${row.scoutStabilizeScore ?? "-"}, 위험 ${row.scoutRiskScore ?? "-"}</span>${passed}`;
}

function nameCell(row) {
  return `<td class="l">${stockLink(row, "name")}<span class="sub">${marketName(row.sourceLabel)} ${escapeHtml(row.code)}</span></td>`;
}

function returnCell(row) {
  return `<td class="return" data-label="수익률"><b class="${pctTone(row.pnlPct)}">${pct(row.pnlPct)}</b><span class="sub">${money(row.pnlAmount)}</span></td>`;
}

function renderOpenPositions() {
  document.querySelector("#openPositions").innerHTML = (state.data?.open ?? []).map((row) => `
    <tr>
      ${nameCell(row)}
      ${returnCell(row)}
      <td data-label="산 날과 산 값">${day(row.entryDate)}<span class="sub">${price(row.entryPrice)}</span></td>
      <td data-label="현재가">${price(row.lastPrice)}</td>
      <td data-label="지난 날">${row.targetDays}일 중 ${row.heldDays}일</td>
      <td class="l wide" data-label="산 이유"><b>${escapeHtml(row.category)}</b> ${entryReason(row)}</td>
    </tr>`).join("") || emptyRow(6, "옛 방식으로 들고 있는 종목이 없습니다.");
}

function renderClosedPositions() {
  document.querySelector("#closedPositions").innerHTML = (state.data?.closed ?? []).slice(0, 50).map((row) => `
    <tr>
      ${nameCell(row)}
      ${returnCell(row)}
      <td class="l" data-label="구분">${escapeHtml(row.category)}</td>
      <td class="wide" data-label="산 날과 판 날">${day(row.entryDate)} → ${day(row.exitDate)}</td>
      <td data-label="산 값">${price(row.entryPrice)}</td>
      <td data-label="판 값">${price(row.exitPrice)}</td>
      <td class="l" data-label="결과">${escapeHtml(row.exitReason ?? "관찰 종료")}</td>
    </tr>`).join("") || emptyRow(7, "아직 끝난 거래가 없습니다.");
}

function render() {
  clearFailure("#oldFailure");
  renderMetrics();
  renderTodayCandidates();
  renderOpenPositions();
  renderClosedPositions();
}

function renderFailure(error) {
  console.error(error);
  state.failed = error;
  renderTodayCandidates();
  showFailure("#oldFailure", "옛 방식 기록을", Boolean(state.data), error);
  if (state.data) return;
  document.querySelector("#openPositions").innerHTML = emptyRow(6, "들고 있는 종목을 불러오지 못했습니다.");
  document.querySelector("#closedPositions").innerHTML = emptyRow(7, "끝난 거래를 불러오지 못했습니다.");
}

function recordResult(data) {
  if (data.recordedToday) return `오늘 신호를 기록했습니다. 새로 산 종목은 ${data.opened?.length ?? 0}개입니다.`;
  return data.skippedReason ? "오늘 장 마감 자료가 없어 기록하지 않았습니다. 장이 열린 날 마감 자료가 들어오면 자동으로 기록됩니다." : "오늘 신호는 이미 기록되어 있어 더 하지 않았습니다.";
}

async function recordToday() {
  const button = document.querySelector("#recordBtn");
  const status = document.querySelector("#recordStatus");
  button.disabled = true;
  status.textContent = "오늘 신호를 기록하고 있습니다.";
  try {
    await loadSimulation({ record: true, force: true });
    status.textContent = recordResult(state.data);
  } catch (error) {
    console.error(error);
    status.textContent = error.status === 403 ? PASSWORD_NEEDED : "기록하지 못했습니다. 잠시 뒤 다시 눌러 주세요.";
  } finally {
    button.disabled = false;
  }
}

window.addEventListener("strategy-review-candidates", (event) => {
  const { rows, loaded, failed } = event.detail;
  state.reviewCandidates = buildEntryReviewCandidates(rows);
  state.reviewLoaded = loaded;
  state.reviewFailed = failed;
  renderTodayCandidates();
});

document.querySelector("#todayMore").addEventListener("click", () => {
  state.shown = Infinity;
  renderTodayCandidates();
});

document.querySelector("#refreshBtn").addEventListener("click", () => {
  if (state.requested) loadSimulation({ force: true }).catch(renderFailure);
});
document.querySelector("#recordBtn").addEventListener("click", recordToday);

function loadOnce() {
  if (!state.requested) loadSimulation().catch(renderFailure);
}

whenNear(document.querySelector("#today"), loadOnce);
whenOpened(document.querySelector("#old"), loadOnce);

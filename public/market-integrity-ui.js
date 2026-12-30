import { fetchJson, sharedJson } from "./lib/api.js";
import { escapeHtml, fmtInt, pct, pctTone } from "./lib/format.js";
import { clearFailure, day, emptyRow, factList, showFailure, whenOpened } from "./simulator-view.js";
import { COHORTS, marketName } from "./lib/words.js";

const state = { requested: false, loaded: false };

function reasonText(reason) {
  const labels = {
    TEMPORARY_HALT: "거래정지",
    HALTED_PRICE: "거래가 멈춘 가격으로 난 신호",
    LIQUIDATION_TRADING: "정리매매",
    MANAGED_ISSUE: "관리종목",
    INVESTMENT_CAUTION: "투자유의",
    REFERENCE_PRICE_DISCONTINUITY: "기준가가 끊김",
    ENTRY_REFERENCE_DISCONTINUITY: "산 값이 끊김",
    HARD_PRICE_DISCONTINUITY: "가격이 끊긴 것으로 의심",
    MARKET_STATUS_BLOCK: "특수 종목",
    HARD_SHORT_HORIZON_DISCONTINUITY: "짧은 기간에 가격이 끊긴 것으로 의심",
    EXTREME_RETURN_NEEDS_PRICE_REVIEW: "수익률이 지나치게 커서 가격 확인 필요"
  };
  return labels[reason] ?? "가격 확인 필요";
}

function beforeAfter(block = {}) {
  const raw = block.raw ?? {};
  const comparable = block.comparable ?? {};
  return `<span class="${pctTone(raw.avgReturnPct)}">${pct(raw.avgReturnPct)}</span> → <b class="${pctTone(comparable.avgReturnPct)}">${pct(comparable.avgReturnPct)}</b><span class="sub">${fmtInt.format(raw.n ?? 0)}건 → ${fmtInt.format(comparable.n ?? 0)}건</span>`;
}

function renderIntegrity(integrity, paper) {
  const blocked = (paper?.accounts ?? []).flatMap((account) => account.blocked ?? []);
  const uniqueBlocked = new Set(blocked.map((row) => `${row.signalDate}|${row.market}|${row.code}`));
  document.querySelector("#marketIntegrityMetrics").innerHTML = factList([
    ["종목 상태를 확인한 횟수", `${fmtInt.format(integrity.marketStatusSnapshots ?? 0)}건`],
    ["제외한 기록", `${integrity.quarantineEvents ?? 0}건`],
    ["미리 막은 주문", `${uniqueBlocked.size}종목`],
    ["원래 기록", "그대로 보관"]
  ]);
  document.querySelector("#marketIntegrityStatus").textContent = "원래 기록과 모의 계좌의 손익은 지우지 않습니다. 거래정지나 관리종목으로 알려진 종목은 다음 시가에 사기 전에 막고, 가격이 비정상으로 끊긴 과거 기록은 비교용 수익률에서만 뺍니다.";

  document.querySelector("#marketIntegrityCohorts").innerHTML = COHORTS.map(({ id, label }) => {
    const horizons = integrity.cohorts?.[id]?.horizons ?? {};
    const account = integrity.portfolio?.[id]?.["5"] ?? {};
    const excluded = Number(horizons["3"]?.quarantined ?? 0) + Number(horizons["5"]?.quarantined ?? 0);
    return `<tr>
      <td class="l"><b>${label}</b></td>
      <td class="wide" data-label="3일 뒤, 제외 전과 후">${beforeAfter(horizons["3"])}</td>
      <td class="wide" data-label="5일 뒤, 제외 전과 후">${beforeAfter(horizons["5"])}</td>
      <td class="pair" data-label="5일씩 굴린 계좌"><b class="${pctTone(account.totalReturnPct)}">${pct(account.totalReturnPct)}</b><span class="sub">${account.completedTrades ?? 0}건, 최대 하락폭 ${pct(account.realizedMaxDrawdownPct)}</span></td>
      <td data-label="제외한 기록">${excluded}건</td>
    </tr>`;
  }).join("");

  document.querySelector("#marketIntegrityRecent").innerHTML = (integrity.quarantinedRecent ?? []).slice(0, 30).map((row) => `
    <tr>
      <td class="l"><b>${escapeHtml(row.name || row.code)}</b><span class="sub">${marketName(row.market)} ${escapeHtml(row.code)}</span></td>
      <td class="l" data-label="신호일">${day(row.signalDate)}</td>
      <td data-label="기간">${row.horizon === 0 ? "산 날" : `${row.horizon}일 뒤`}</td>
      <td data-label="원래 수익률" class="${pctTone(row.netReturnPct)}"><b>${pct(row.netReturnPct)}</b></td>
      <td class="l wide" data-label="제외한 이유">${escapeHtml((row.reasons ?? []).map(reasonText).join(", "))}</td>
    </tr>`).join("") || emptyRow(5, "지금은 제외한 기록이 없습니다.");
}

async function loadMarketIntegrity() {
  state.requested = true;
  try {
    const [integrity, paper] = await Promise.all([
      fetchJson("/api/simulation-integrity"),
      sharedJson("/api/paper-auto").catch(() => null)
    ]);
    renderIntegrity(integrity, paper);
    state.loaded = true;
    clearFailure("#integrityFailure");
  } catch (error) {
    console.error(error);
    showFailure("#integrityFailure", "가격 이상과 거래정지 점검 결과를", state.loaded);
    if (state.loaded) return;
    document.querySelector("#marketIntegrityStatus").textContent = "";
    document.querySelector("#marketIntegrityCohorts").innerHTML = emptyRow(5, "점검 결과를 불러오지 못했습니다.");
    document.querySelector("#marketIntegrityRecent").innerHTML = emptyRow(5, "점검 결과를 불러오지 못했습니다.");
  }
}

whenOpened(document.querySelector("#rules"), loadMarketIntegrity);
document.querySelector("#refreshBtn").addEventListener("click", () => {
  if (state.requested) loadMarketIntegrity();
});

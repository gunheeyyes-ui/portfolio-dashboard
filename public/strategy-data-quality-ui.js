import { fetchJson } from "./lib/api.js";
import { dayText, escapeHtml, finite } from "./lib/format.js";
import { byId, cell, count, emptyRow, fillFacts, fullDay, gap2, gateMissingDays, gateReasons, pct2, runPage } from "./research-view.js";
import { evaluateResearchQualityGate } from "./strategy-quality-gate.js";
import { classifyOosGaps } from "./strategy-oos-gap-reasons.js";

// The audit file is written for engineers. Same findings, said plainly; a check
// this map does not know falls back to the text in the file.
const CHECKS = {
  SURVIVORSHIP: ["살아남은 종목만 계산하지 않았나", "2026년에 고른 200종목 명단을 2024년까지 거꾸로 적용했습니다. 그때 상장돼 있던 종목과 사라진 종목을 모두 담은 명단이 없습니다."],
  CORPORATE_ACTION: ["값이 크게 튄 가격을 확인했나", "액면분할이나 권리락 같은 회사 사정을 원본과 맞춰 보기 전에는, 급하게 변한 가격을 자동으로 고치면 안 됩니다."],
  MISSING_OOS: ["실전 기록이 빠진 날이 없나", "2026년 휴장일은 빼고, 실제로 기록이 없는 거래일만 셉니다. 나중에 채워 넣어도 그날 남긴 실전 기록이 되지는 않습니다."],
  FUTURE_LABEL: ["매수와 매도 날짜 순서가 맞나", "신호가 나온 뒤 시가에 사고 그 뒤에 파는 순서를 확인했습니다. 매매 조건끼리 비교할 때는 기간 사이를 21거래일 띄워야 합니다."],
  PIT_FEATURES: ["그때 알 수 없던 정보가 섞이지 않았나", "가격 지표는 그날까지의 자료로 계산했습니다. 그러나 상장주식수는 당시 값이 아니고, 종목도 나중에 고른 명단입니다."]
};
const RESULTS = { PASS: "통과", WARN: "주의", UNKNOWN: "미확인" };

function checkRow(check) {
  const [label, message] = CHECKS[check.id] ?? [check.label, check.message];
  return `<tr>
    <td class="l"><span class="name">${escapeHtml(label)}</span></td>
    <td class="l wide"><span class="chip${check.status === "PASS" ? "" : " caution"}">${RESULTS[check.status] ?? "통과 못 함"}</span></td>
    <td class="l wide text">${escapeHtml(message)}</td>
  </tr>`;
}

function renderChecks(audit, gate) {
  const failed = audit.checks.filter((check) => check.status !== "PASS").length;
  byId("auditVerdict").textContent = `점검 ${audit.checks.length}가지 중 ${failed}가지를 통과하지 못해, 어떤 전략도 실제 자동매매에 쓸 수 없습니다.`;
  byId("auditGate").textContent = `지금 판정은 ${gate.status === "BLOCKED" ? "차단" : "직접 검토 필요"}입니다. ${
    gate.reasons.length ? `이유: ${gateReasons(gate.reasons).join(", ")}. ` : ""}잘못됐을 수 있는 수익이나 빠진 실전 기록이 있는 동안에는, 과거 수익률이 높아도 실제 주문의 근거가 될 수 없습니다.`;
  byId("auditScale").textContent = `미리 정해 둔 ${count(audit.input.matrixUniverse)}종목의 종목과 날짜 자료 ${count(audit.input.matrixRows)}건, 가격을 읽은 일봉 ${count(audit.rawPrices.totals.quoteBarCount)}개입니다.`;
  byId("auditDate").textContent = `점검한 날 ${dayText(audit.generatedAt?.slice(0, 10)) || "확인 불가"}. 원본 가격과 수익은 고치지 않았습니다.`;
  byId("auditChecks").innerHTML = audit.checks.map(checkRow).join("");
}

function renderPitCorrection(report) {
  const rows = byId("pitCorrectionRows");
  if (report?.schema !== "pit-price-only-rs20-v1" || report.realMoneyApproved !== false || !report.coverage || !Array.isArray(report.experiments)) {
    byId("pitCorrectionStatus").textContent = "비교 결과를 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요.";
    rows.innerHTML = emptyRow(4, "확인할 수 있는 결과가 없습니다.");
    return null;
  }
  const cov = report.coverage;
  fillFacts("pitCorrectionMetrics", [
    `${count(cov.tradingSessions)}일`,
    `${count(cov.historicalDistinctStocks)}개`,
    `${count(cov.historicalStocksAbsentFromFutureSample)}개`,
    `${count(cov.historicalMembershipRows)}건`
  ]);
  const average = (universe, topN, hold) => report.experiments
    .find((x) => x.universe === universe && x.topN === topN && x.holdingSessions === hold)?.averageCompletedTradePct;
  const pairs = [5, 10, 20].flatMap((hold) => [3, 5, 10].map((topN) => ({
    topN, hold, then: average("HISTORICAL_AS_OF", topN, hold), now: average("FUTURE_FIXED_CONTROL", topN, hold)
  }))).filter((x) => finite(x.then) && finite(x.now)).map((x) => ({ ...x, gap: Number(x.now) - Number(x.then) }));
  const inflated = pairs.filter((x) => x.gap > 0).length;
  byId("pitCorrectionStatus").textContent = pairs.length
    ? `${pairs.length}가지 비교 중 ${inflated}가지에서 지금 명단으로 계산한 수익이 더 높게 나옵니다`
    : "비교할 만큼 끝난 거래가 없습니다";
  rows.innerHTML = pairs.map((x) => `<tr>
    <td class="l">상위 ${x.topN}종목, ${x.hold}거래일</td>
    <td>${pct2(x.then)}</td><td>${pct2(x.now)}</td>
    <td><b>${gap2(x.gap)}</b></td>
  </tr>`).join("") || emptyRow(4, "비교할 만큼 끝난 거래가 없습니다.");
  byId("pitCorrectionDisclaimer").textContent = `자료는 FinanceData/marcap의 ${fullDay(cov.from)}부터 ${fullDay(cov.through)}까지 ${count(cov.tradingSessions)}거래일입니다. 수익은 왕복 비용 0.23%를 뺀 완료 거래의 평균이며, 복리 계좌 수익이나 107개 전략의 실전 기록이 아닙니다. 큰 주문이 가격을 움직이는 영향, 상장폐지 정산, 액면분할 같은 회사 사정, 추가 매매 비용은 아직 검증하지 못했습니다. 그래서 실제 자동매매는 계속 차단합니다.`;
  return pairs.length ? `${pairs.length}가지 중 ${inflated}가지` : null;
}

function renderGaps(gate, skipped) {
  const gaps = classifyOosGaps(gate.missingDates, skipped);
  const missing = gateMissingDays(gate);
  if (missing === null) {
    byId("auditDatesStatus").textContent = "빠진 날을 확인하지 못했습니다";
    byId("auditLastDate").textContent = "거래일 달력이나 기록한 날짜를 확인하지 못해, 빠진 날이 없다고 볼 수 없습니다.";
    byId("auditMissingDates").replaceChildren();
    byId("auditGapCauses").replaceChildren();
    return;
  }
  const known = gaps.rows.filter((x) => x.status === "CONFIRMED_QUARANTINED");
  byId("auditDatesStatus").textContent = `기록이 없는 거래일 ${count(missing)}일, 그중 원인을 확인한 날 ${count(gaps.confirmedQuarantine)}일`;
  byId("auditLastDate").textContent = `마지막 신호일은 ${dayText(gate.lastSignalDate) || "확인 불가"}입니다. 휴장일은 빼고 셉니다.`;
  byId("auditMissingDates").innerHTML = gate.missingDates.map((date) => `<li>${escapeHtml(dayText(date))}</li>`).join("")
    || "<li>지금 검사한 기간에는 빠진 날이 없습니다. 200종목 명단의 치우침과 가격 검사는 따로 풀어야 합니다.</li>";
  byId("auditGapCauses").innerHTML = `${known.map((x) => `<li><b>${escapeHtml(dayText(x.date))}: 원인 확인.</b> 시장 자료가 모자라 따로 뺐습니다.
    당시 받은 종목은 코스피 ${count(x.marketCounts?.KOSPI)}개, 코스닥 ${count(x.marketCounts?.KOSDAQ)}개였고,
    전략 기록 ${count(x.removed?.strategyRecords)}건과 선택 ${count(x.removed?.strategySelections)}건은 백업한 뒤 제외했습니다.</li>`).join("")
      || "<li><b>원인을 확인한 날이 없습니다.</b></li>"}
    <li><b>나머지 ${count(gaps.unresolved)}일: 원인을 아직 모릅니다.</b> 그날의 실행 기록이나 수집 서버 기록과 맞춰 보지 못했습니다. 다른 날과 같은 장애였다고 짐작하지 않습니다.</li>`;
}

function renderSuspects(audit, evidence) {
  const stocks = evidence?.priorityStocks
    ?? audit.futureReturnExtremes.topCodes.map((x) => ({ ...x, suspiciousLabels: x.n }));
  byId("auditPriceStatus").textContent = `수익률이 지나치게 큰 기록 ${count(audit.futureReturnExtremes.count)}건, ${count(stocks.length)}종목`;
  byId("auditTopCodes").innerHTML = stocks.map((x) => `<tr>
    <td class="l"><span class="name">${escapeHtml(x.name || x.code)}</span>${x.name ? `<span class="sub">${escapeHtml(x.code)}</span>` : ""}</td>
    ${cell("의심 기록", `${count(x.suspiciousLabels)}건`)}
    ${cell("우리 자료 안에서 계산이 맞는 것", evidence ? `${count(x.suspiciousLabels)}건 중 ${count(x.internallyConsistent)}건` : "다른 자료 필요")}
  </tr>`).join("");
  byId("auditPriceEvidence").textContent = evidence
    ? `살펴본 ${count(evidence.summary.extremeLabels)}건 가운데 우리 자료 안에서 매수와 매도 가격 계산이 맞는 것은 ${count(evidence.summary.internalPriceMatches)}건, 다른 곳의 시세로 확인을 마친 것은 ${count(evidence.summary.thirdPartyValidatedCount)}건입니다. 우리 자료를 다시 계산해 본 것만으로는 실제 시장 가격이나 회사 사정이 확인된 것이 아닙니다.`
    : "가격을 다시 맞춰 본 자료를 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요. 검증이 끝나지 않은 상태로 둡니다.";
}

function renderSource(pit) {
  if (!pit) {
    byId("auditPitSummary").textContent = "준비 상태를 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요.";
    byId("auditPitStatus").innerHTML = "<li>거래소 원본을 확인하지 못했으니 실제 매매에 쓸 수 없습니다.</li>";
    return;
  }
  byId("auditPitSummary").textContent = `필요한 파일 ${count(pit.expectedDailyFiles)}개 중 ${count(pit.validatedDailyFiles)}개 확인`;
  byId("auditPitStatus").innerHTML = `
    <li><b>필요한 양.</b> 과거 ${count(pit.requiredDays)}거래일의 코스피와 코스닥 파일입니다. 받지 못한 것 ${count(pit.missingFileCount)}개, 검사를 통과하지 못한 것 ${count(pit.invalidFileCount)}개입니다.</li>
    <li><b>지금 상태.</b> ${pit.readyForPitRebuild
      ? "날짜별 전체 종목 자료가 모두 있습니다. 다음으로 주가 조정을 검증해야 합니다."
      : "거래소에서 직접 받은 원본이 아직 다 모이지 않았습니다. 공개된 전체 시장 자료로 상대강도 종목 고르기의 치우침은 따로 바로잡았지만, 107개 전략은 다시 검증해야 합니다."}</li>
    <li><b>인증키.</b> 자동으로 받는 컴퓨터에 ${pit.credentialConfigured ? "설정되어 있습니다" : "아직 없습니다"}. 키 값은 화면이나 저장소에 남기지 않습니다.</li>`;
}

function render([audit, live, evidence, pit, pitCorrection]) {
  const gate = evaluateResearchQualityGate(audit, live?.meta?.signalDates);
  const missing = gateMissingDays(gate);
  renderChecks(audit, gate);
  fillFacts("auditMetrics", [
    `${count(audit.futureReturnExtremes.count)}건`,
    missing === null ? "확인 못 함" : `${count(missing)}일`,
    renderPitCorrection(pitCorrection) ?? "확인 못 함"
  ]);
  renderGaps(gate, live?.meta?.skipped ?? []);
  renderSuspects(audit, evidence);
  renderSource(pit);
}

const requiredJson = (url) => fetchJson(url, { cache: "no-cache" });
const optionalJson = (url) => requiredJson(url).catch(() => null);

// Fails closed: without the audit nothing is approved.
runPage({
  what: "점검 결과를",
  load: () => Promise.all([
    requiredJson("/strategy-data-quality.json"),
    requiredJson("/api/strategy-validation"),
    optionalJson("/strategy-extreme-price-evidence.json"),
    optionalJson("/strategy-pit-readiness.json"),
    optionalJson("/strategy-pit-price-only.json")
  ]),
  render
});

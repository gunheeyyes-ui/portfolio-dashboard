import { fetchJson } from "./lib/api.js";
import { dayText, toneClass } from "./lib/format.js";
import { byId, cell, count, emptyRow, fillFacts, gapCell, missingTradingDays, nameCell, pct2, returnCell, runPage } from "./research-view.js";

const HOLDS = [3, 5, 10, 20];

function accountCell(account, hold) {
  const label = `${hold}일 계좌`;
  const s = account.holds?.[String(hold)];
  if (!s) return cell(label, "-", { className: "account" });
  const closed = Number(s.closedTrades || 0);
  if (closed === 0) {
    const state = s.openPositions ? `${count(s.openPositions)}종목 보유 중`
      : s.queuedOrders ? `매수 대기 ${count(s.queuedOrders)}건` : "거래 전";
    return cell(label, state, { tone: "muted", className: "account" });
  }
  return returnCell(label, s.comparableReturnPct, {
    className: "account",
    note: [
      `최대 하락폭 ${pct2(s.maxDrawdownPct)}`,
      `${count(closed)}건 완료`,
      s.quarantinedClosedTrades && `따로 뺀 거래 ${count(s.quarantinedClosedTrades)}건`
    ]
  });
}

function stage(account) {
  if (account.shortlisted) return "먼저 비교";
  return account.qualified ? "기준 통과" : "관찰";
}

function buildRow(account, options) {
  const record = account.oos ?? {};
  return `<tr>
    ${nameCell(account, options)}
    ${cell("실전 기록", `${count(record.n)}건`, { note: record.quarantinedTrades ? `${count(record.quarantinedTrades)}건 제외` : "" })}
    ${returnCell("10일 평균 수익", record.netPct)}
    ${gapCell("시장 대비", record.excessPct)}
    ${HOLDS.map((hold) => accountCell(account, hold)).join("")}
  </tr>`;
}

function verdict(shortlist) {
  if (!shortlist.length) return "지금 기준을 통과한 전략이 없습니다. 107개 전략의 모의 계좌는 계속 기록합니다.";
  const traded = shortlist.map((a) => a.holds?.["10"]).filter((s) => Number(s?.closedTrades) > 0);
  if (!traded.length) return `실전 기록이 좋은 전략 ${shortlist.length}개를 골랐지만, 10거래일 계좌에서 끝난 거래가 아직 없습니다.`;
  const winning = traded.filter((s) => toneClass(s.comparableReturnPct) === "up").length;
  const scope = traded.length === shortlist.length ? "" : `거래가 끝난 ${traded.length}개 중 `;
  const result = winning === 0 ? "이익인 곳이 없습니다" : winning === traded.length ? "모두 이익입니다" : `${winning}개만 이익입니다`;
  return `실전 기록이 좋아서 고른 전략 ${shortlist.length}개의 10거래일 모의 계좌는 ${scope}${result}.`;
}

function render(model) {
  const d = model.diagnostics ?? {};
  const shortlist = model.shortlist ?? [];
  const all = model.leaderboard ?? [];
  const weekdays = d.oosMissingSnapshotDates ?? [];
  const missing = missingTradingDays(weekdays);
  byId("labVerdict").textContent = verdict(shortlist);
  fillFacts("labMetrics", [
    `${count(d.shortlistCount)}개`,
    `${count(d.provisionalQualified)}개`,
    dayText(model.startSignalDate) || "-",
    dayText(d.oosLastSignalDate) || "없음",
    missing === null ? "확인 못 함" : `${count(missing)}일`
  ]);
  byId("labScale").textContent = `전략 ${count(all.length)}개, 따로 굴리는 모의 계좌 ${count(d.independentAccountCount)}개입니다.`;
  byId("labMissing").textContent = `기록하지 못한 날은 휴장일까지 세면 평일 ${count(weekdays.length)}일이고, 되살리지 않습니다.`;
  byId("labShortlist").innerHTML = shortlist.map((a) => buildRow(a)).join("")
    || emptyRow(8, "기준을 만족하는 전략이 아직 없습니다. 모의 계좌 기록은 계속됩니다.");
  byId("labAll").innerHTML = all.map((a) => buildRow(a, { note: stage(a), detail: true })).join("") || emptyRow(8, "전략 정보가 없습니다.");
}

runPage({
  what: "모의 계좌 자료를",
  load: () => fetchJson("/api/strategy-paper-lab", { cache: "no-store" }),
  render
});

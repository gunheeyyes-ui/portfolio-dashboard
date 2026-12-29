import { escapeHtml, fmtNum, plainPct, price } from "./lib/format.js";
import { cell, fillFacts, fromHigh, graded, pairs, points, pointsText, rankingPage, risk, signed, stateText, strategyNames } from "./lib/ranking-page.js";
import { reboundStep } from "./lib/words.js";

function stateKey(row) {
  return row.confirmation?.reboundState?.key;
}

const filters = {
  all: () => true,
  ready: (row) => stateKey(row) === "ready",
  stopped: (row) => ["ready", "stopped"].includes(stateKey(row)),
  deep: (row) => row.confirmation?.deepRecoveryPass,
  safe: (row) => Number(row.riskScore ?? 100) < 65,
  "leader-rebound": (row) => row.confirmation?.leaderReboundPass
};

function sortValue(row, key) {
  if (key === "rank") return row.reboundRank;
  if (key === "leaderScore") return row.leader?.score;
  return row[key];
}

function rowsOf(data, market) {
  return (data?.rows?.[market] ?? []).map((row, index) => ({ ...row, reboundRank: index + 1 }));
}

function average(rows, key) {
  const values = rows.map((row) => Number(row[key])).filter(Number.isFinite);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function trend(slope) {
  if (!Number.isFinite(slope)) return "-";
  return slope > 0 ? "회복" : "약세";
}

function sinceLow(row) {
  return Number.isFinite(row.daysSinceLow) ? `${row.daysSinceLow}일` : "-";
}

function renderCells(row) {
  return [
    cell("반등 상태", stateText(row), { cls: "l", core: true }),
    cell("하락 멈춤", points(row.stabilizeScore), { core: true, sort: "stabilizeScore" }),
    cell("위험", risk(row), { core: true, sort: "riskScore" }),
    cell("2년 고점 대비", fromHigh(row.drawdownFromHighPct), { sort: "drawdownFromHighPct" }),
    cell("2년 위치", plainPct(row.pricePositionPct), { sort: "pricePositionPct" }),
    cell("저점 경과", sinceLow(row), { cls: "extra", sort: "daysSinceLow" }),
    cell("시장 대비 20일", signed(row.relative20, "p"), { cls: "extra" }),
    cell("주도력", graded(row.leader), { sort: "leaderScore" }),
    cell("거래강도", row.liquidityScore ?? 0, { cls: "extra", sort: "liquidityScore" }),
    cell("통과한 전략", strategyNames(row, "-"), { cls: "l extra strategies" })
  ];
}

function renderDetail(row) {
  return `
    <div class="detail-grid">
      ${pairs("반등 판단", [
        ["반등 상태", stateText(row)],
        ["반등 매수 단계", reboundStep(row.status)],
        ["하락 멈춤", points(row.stabilizeScore)],
        ["위험", risk(row)],
        ["위험으로 본 이유", escapeHtml((row.riskReasons ?? []).join(", ") || "-")],
        ["싸진 정도", points(row.cheapScore)]
      ])}
      ${pairs("가격 위치", [
        ["2년 고점", price(row.high2y)],
        ["2년 고점 대비", fromHigh(row.drawdownFromHighPct)],
        ["2년 위치", `${plainPct(row.pricePositionPct)}<span class="sub">자료 ${row.dataDays ?? 0}일치</span>`],
        ["저점 경과", `${sinceLow(row)}<span class="sub">${row.noNewLow5 ? "5일 저점 유지" : "저점 확인 필요"}</span>`]
      ])}
      ${pairs("흐름과 종목의 힘", [
        ["5일, 20일 추세", `${trend(row.slope5)}, ${trend(row.slope20)}`],
        ["시장 대비 20일", signed(row.relative20, "p")],
        ["주도력", graded(row.leader)],
        ["거래강도", row.liquidityScore ?? 0],
        ["통과한 전략", strategyNames(row, "없음")]
      ])}
    </div>`;
}

function renderFacts(data, markets) {
  const rows = markets.flatMap((market) => rowsOf(data, market));
  const count = (key) => `${rows.filter((row) => stateKey(row) === key).length}종목`;
  fillFacts({
    stopped: count("stopped"),
    risky: count("risk"),
    averageStop: `${fmtNum.format(average(rows, "stabilizeScore"))}점`,
    averageRisk: `위험은 ${pointsText(average(rows, "riskScore"))}`
  });
}

rankingPage({
  what: "반등 순위를",
  url: "/api/scout?market=ALL&limit=100",
  initialSort: { sortKey: "rank", sortDirection: "asc" },
  ascendingFirst: ["name", "rank", "riskScore", "pricePositionPct", "drawdownFromHighPct"],
  filters,
  rowsOf,
  rankOf: (row) => row.reboundRank,
  sortValue,
  tieBreak: (a, b) => a.reboundRank - b.reboundRank,
  renderCells,
  renderDetail,
  renderFacts
});

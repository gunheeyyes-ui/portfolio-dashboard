import { price } from "./lib/format.js";
import { cell, fromHigh, graded, pairs, points, rankingPage, risk, signed, stateText, strategyNames, timingLabel } from "./lib/ranking-page.js";

const filters = {
  all: () => true,
  deep: (row) => row.confirmation.deepRecoveryPass,
  mtt: (row) => row.confirmation.minerviniPass,
  cafe: (row) => row.confirmation.cafePass,
  "cafe-mtt": (row) => row.confirmation.cafeAndMtt,
  "leader-rebound": (row) => row.confirmation.leaderReboundPass,
  nakju: (row) => row.confirmation.experimentalNakjuPass
};

const SORT_VALUES = {
  rank: (row) => row.reviewRank,
  timing: (row) => row.combined?.score,
  leader: (row) => row.leader?.score,
  stabilize: (row) => row.scout?.stabilizeScore,
  risk: (row) => row.scout?.riskScore,
  drawdown: (row) => row.scout?.drawdownFromHighPct,
  days: (row) => row.changeRate3d,
  liquidity: (row) => row.supply?.liquidityScore ?? 0
};

function strategyCount(row) {
  return row.confirmation?.badges?.length ?? 0;
}

function reviewOrder(a, b) {
  return strategyCount(b) - strategyCount(a)
    || Number(b.confirmation?.leaderReboundPass) - Number(a.confirmation?.leaderReboundPass)
    || Number(b.confirmation?.cafeAndMtt) - Number(a.confirmation?.cafeAndMtt)
    || Number(a.scout?.riskScore ?? 100) - Number(b.scout?.riskScore ?? 100)
    || Number(b.scout?.stabilizeScore ?? 0) - Number(a.scout?.stabilizeScore ?? 0)
    || Number(b.combined?.score ?? 0) - Number(a.combined?.score ?? 0);
}

function checkedRows(data, market) {
  if (market === "ALL") return ["KOSPI", "KOSDAQ"].flatMap((key) => checkedRows(data, key));
  return data?.rows?.[market] ?? [];
}

// Only stocks that passed something are listed.
function rowsOf(data, market) {
  return checkedRows(data, market).filter(strategyCount).sort(reviewOrder)
    .map((row, index) => ({ ...row, reviewRank: index + 1 }));
}

function statusText(data, markets) {
  const count = (pick) => markets.reduce((sum, market) => sum + pick(data, market).length, 0);
  return `. ${count(checkedRows)}종목을 확인해 ${count(rowsOf)}종목이 하나 이상 통과했습니다.`;
}

function renderCells(row) {
  return [
    cell(`통과한 조건 ${strategyCount(row)}개`, strategyNames(row, "-"), { sub: `${strategyCount(row)}개 통과`, cls: "l strategies", core: true }),
    cell("진입 타이밍", `<b class="score">${points(row.combined?.score)}</b>`, { sub: timingLabel(row), core: true, sort: "timing" }),
    cell("위험", risk(row.scout), { core: true, sort: "risk" }),
    cell("하락 멈춤", points(row.scout?.stabilizeScore), { sort: "stabilize" }),
    cell("2년 고점 대비", fromHigh(row.scout?.drawdownFromHighPct), { sort: "drawdown" }),
    cell("주도력", graded(row.leader), { sort: "leader" }),
    cell("3일 등락", signed(row.changeRate3d), { cls: "extra", sort: "days" }),
    cell("거래강도", row.supply?.liquidityScore ?? 0, { cls: "extra", sort: "liquidity" }),
    cell("반등 상태", stateText(row), { cls: "l extra" })
  ];
}

function renderDetail(row) {
  const scout = row.scout ?? {};
  return `
    <div class="detail-grid">
      ${pairs("통과한 조건과 진입", [
        ["통과한 조건", `${strategyNames(row, "없음")}<span class="sub">${strategyCount(row)}개 통과</span>`],
        ["진입 타이밍", `${points(row.combined?.score)}, ${timingLabel(row)}`],
        ["거래강도", row.supply?.liquidityScore ?? 0]
      ])}
      ${pairs("반등 판단", [
        ["반등 상태", stateText(row)],
        ["하락 멈춤", points(scout.stabilizeScore)],
        ["위험", risk(scout)]
      ])}
      ${pairs("가격과 종목의 힘", [
        ["2년 고점", price(scout.high2y)],
        ["2년 고점 대비", fromHigh(scout.drawdownFromHighPct)],
        ["3일 등락", signed(row.changeRate3d)],
        ["주도력", graded(row.leader)]
      ])}
    </div>`;
}

rankingPage({
  what: "전략 조건을",
  url: "/api/strategies?market=ALL&limit=100",
  initialSort: { sortKey: "rank", sortDirection: "asc" },
  ascendingFirst: ["name", "rank", "risk", "drawdown"],
  mergeMarkets: true,
  filters,
  rowsOf,
  rankOf: (row) => row.reviewRank,
  sortValue: (row, key) => SORT_VALUES[key]?.(row),
  tieBreak: (a, b) => a.reviewRank - b.reviewRank,
  statusText,
  renderCells,
  renderDetail
});

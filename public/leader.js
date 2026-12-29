import { escapeHtml, price } from "./lib/format.js";
import { cell, fillFacts, fromHigh, pairs, points, rankingPage, risk, signed, stateText, strategyNames, timingLabel } from "./lib/ranking-page.js";
import { plainWords } from "./lib/words.js";

const GRADES = { A: "A 핵심", B: "B 준주도", C: "C 중립", D: "D 약세" };

function gradeName(leader) {
  return GRADES[leader.grade] ?? "계산 못 함";
}

// Without a score the server leaves the market cap rank in this field.
function leaderRank({ leader }) {
  return Number.isFinite(leader?.score) ? leader.rank : null;
}

function timingRank({ combined }) {
  return combined?.rank ? `시장에서 ${combined.rank}위` : "순위 없음";
}

function monthlyTrend(leader) {
  if (!Number.isFinite(leader.monthMa5)) return "-";
  return `${leader.monthAboveMa5 ? "위에 있음" : "아래에 있음"}, ${leader.monthMa5Rising ? "선이 오르는 중" : "선이 오르지 않음"}`;
}

// The parts have no column: the one the list is sorted by shows under the total.
const PARTS = {
  trendScore: ["장기추세", 30],
  relativeStrengthScore: ["상대강도 점수", 30],
  highRetentionScore: ["고점 유지", 20],
  persistenceScore: ["추세 지속", 20]
};

function partText(leader, key) {
  const [label, max] = PARTS[key] ?? [];
  return label ? `<span class="sub part">${label} ${points(leader[key], max)}</span>` : "";
}

function renderCells(row, sortKey) {
  const leader = row.leader ?? {};
  return [
    cell("주도력", `<b class="score">${points(leader.score)}</b>`, { sub: gradeName(leader) + partText(leader, sortKey), core: true, sort: "score" }),
    cell("상대강도", points(row.scout?.rs20), { core: true, sort: "rs20" }),
    cell("52주 고점 대비", fromHigh(leader.drawdown52wPct), { core: true, sort: "drawdown52wPct" }),
    cell("60일 등락", signed(leader.ret60), { sort: "ret60" }),
    cell("120일 등락", signed(leader.ret120), { cls: "extra" }),
    cell("진입 타이밍", points(row.combined?.score), { sub: timingLabel(row) }),
    cell("반등 상태", stateText(row), { cls: "l" }),
    cell("통과한 전략", strategyNames(row, "-"), { cls: "l extra strategies" })
  ];
}

function renderDetail(row) {
  const leader = row.leader ?? {};
  const scout = row.scout ?? {};
  return `
    <p>${escapeHtml(plainWords(leader.decision ?? "가격 이력을 확인해야 합니다."))}</p>
    <div class="detail-grid">
      ${pairs("주도력 구성", [
        ["장기추세 점수", points(leader.trendScore, 30)],
        ["상대강도 점수", points(leader.relativeStrengthScore, 30)],
        ["고점 유지 점수", points(leader.highRetentionScore, 20)],
        ["추세 지속 점수", points(leader.persistenceScore, 20)],
        ["주도 순위", leaderRank(row) ? `${leader.total}종목 중 ${leaderRank(row)}위` : "순위 없음"]
      ])}
      ${pairs("가격 흐름", [
        ["상대강도", points(scout.rs20)],
        ["52주 고점", price(leader.high52w)],
        ["52주 고점 대비", fromHigh(leader.drawdown52wPct)],
        ["60일 등락", signed(leader.ret60)],
        ["120일 등락", signed(leader.ret120)],
        ["월봉 5개월선", monthlyTrend(leader)]
      ])}
      ${pairs("다른 화면의 판정", [
        ["진입 타이밍", `${points(row.combined?.score)}, ${timingLabel(row)}<span class="sub">${timingRank(row)}</span>`],
        ["반등 상태", stateText(row)],
        ["하락 멈춤", points(scout.stabilizeScore)],
        ["위험", risk(scout)],
        ["거래강도", row.supply?.liquidityScore ?? 0],
        ["통과한 전략", strategyNames(row, "없음")]
      ])}
    </div>`;
}

function renderFacts(data, markets) {
  const sum = (key) => markets.reduce((total, market) => total + Number(data.summary?.[market.toLowerCase()]?.[key] ?? 0), 0);
  fillFacts({
    leaders: `${sum("a") + sum("b")}종목`,
    leadersSub: `A ${sum("a")}, B ${sum("b")}`,
    neutral: `${sum("c")}종목`,
    weak: `${sum("d")}종목`,
    total: `${sum("count")}종목`,
    totalSub: `계산 가능 ${sum("calculable")}, 계산 못 함 ${sum("unavailable")}`
  });
}

rankingPage({
  what: "주도 순위를",
  url: "/api/leader?market=ALL&limit=100",
  initialSort: { sortKey: "score", sortDirection: "desc" },
  ascendingFirst: ["name", "rank"],
  rowsOf: (data, market) => data?.rows?.[market] ?? [],
  rankOf: leaderRank,
  sortValue: (row, key) => {
    if (key === "rank") return leaderRank(row);
    return key === "rs20" ? row.scout?.rs20 : row.leader?.[key];
  },
  // The rank already orders by score and settles equal scores.
  tieBreak: (a, b) => (leaderRank(a) ?? 9999) - (leaderRank(b) ?? 9999),
  renderCells,
  renderDetail,
  renderFacts
});

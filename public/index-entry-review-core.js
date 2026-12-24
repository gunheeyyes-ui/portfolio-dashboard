// Markup of the home shortlist (오늘 진입후보). Selection lives in home-candidates.js.
import { escapeHtml, finite, fmtInt, pct, price, stockLink } from "./lib/format.js";

function pctTone(value) {
  if (!finite(value) || Number(value) === 0) return "muted";
  return Number(value) > 0 ? "positive" : "negative";
}

function candidateLabel(row) {
  return `<span class="strategy-badge buy home-entry-badge">${row.coreCandidate ? "🔥핵심" : "⭐강한"}</span>`;
}

function stockBadges(row) {
  return [
    row.minerviniPass && { label: "MTT", tone: "buy", title: "MTT(미네르비니) 통과" },
    row.cafePass && { label: "CAFE", tone: "buy", title: "CAFE 전략 통과" },
    row.seMomentum && { label: "SE-MOM", tone: "se", title: "StockEasy 모멘텀 Easy 편입" },
    row.sePeak && { label: "SE-PEAK", tone: "se secondary", title: "StockEasy 피크 Easy 편입" },
    row.seValue && { label: "SE-VALUE", tone: "se secondary", title: "StockEasy 밸류 Easy 편입" }
  ].filter(Boolean)
    .map((badge) => `<span class="strategy-badge home-stock-badge ${badge.tone}" title="${badge.title}">${badge.label}</span>`)
    .join("");
}

function reboundSummary(row) {
  const whole = (value) => (finite(value) ? Math.trunc(Number(value)) : null);
  const tier = whole(row.rankingV2Tier);
  const ranking = whole(row.rankingV2Rank);
  const scout = whole(row.scoutRank);
  const rank = (prefix, value, title) => value
    ? `<span class="home-rebound-rank ${value <= 10 ? "top" : ""}" title="${title} ${value}위">${prefix}${value}</span>`
    : `<span class="home-rebound-rank muted">${prefix}-</span>`;
  const state = row.reboundLabel ? ` · ${row.reboundLabel}` : "";
  const tierHtml = tier
    ? `<span class="home-rebound-tier t${Math.min(6, Math.max(1, tier))}" title="Ranking V2 Tier${escapeHtml(state)}">T${tier}</span>`
    : '<span class="home-rebound-rank muted">T-</span>';
  return tierHtml
    + rank("우", ranking, "반등우선(Ranking V2) 시장 내")
    + rank("후", scout, "반등후보(Scout) 시장 내");
}

// data-slot elements are filled in place once freshness and AI answers arrive,
// so late data never re-renders or moves a row.
export function renderShortlistRow(row) {
  const leader = finite(row.leaderScore) ? `${row.leaderGrade ?? "-"}${fmtInt.format(row.leaderScore)}` : "-";
  const leaderTitle = finite(row.leaderRank)
    ? `기존 검증 기준의 ${row.market || "시장"} Leader ${fmtInt.format(row.leaderRank)}위 · 화면에는 등급/점수만 표시`
    : "Leader 등급·점수";
  const whole = (value) => (finite(value) ? fmtInt.format(value) : "-");

  return `
    <tr data-code="${escapeHtml(row.code)}">
      <td class="home-entry-tags ${row.coreCandidate ? "core" : "strong"}"><div>${candidateLabel(row)}<span data-slot="ai"></span><span data-slot="freshness"></span></div></td>
      <td class="home-entry-stock">
        <div class="home-stock-top">${stockLink(row)}<span class="home-stock-badges">${stockBadges(row)}</span></div>
        <div class="home-stock-meta">
          <b>${price(row.price)}</b>
          <span class="${pctTone(row.changeRate)}">전 ${pct(row.changeRate)}</span>
          <span class="${pctTone(row.changeRate3d)}">3일 ${pct(row.changeRate3d)}</span>
        </div>
      </td>
      <td class="home-entry-drawdown" data-label="낙폭" title="최근 2년 고점 대비 현재가 하락률"><b>${pct(row.drawdownFromHighPct)}</b></td>
      <td class="home-entry-leader" data-label="Leader" title="${escapeHtml(leaderTitle)}"><b>${escapeHtml(leader)}</b><span data-slot="trend"></span></td>
      <td class="home-entry-timing" data-label="타이밍"><b>${finite(row.timingScore) ? `${whole(row.timingScore)}점` : "-"}</b></td>
      <td class="home-entry-rs" data-label="RS"><b>${whole(row.rs20)}</b></td>
      <td class="home-entry-consensus" data-label="합의"><b>${row.strategyCount}전략·${row.axisCount}계열</b></td>
      <td class="home-entry-rebound" data-label="반등"><div>${reboundSummary(row)}</div></td>
      <td class="home-entry-risk" data-label="Risk/Stab"><b>${whole(row.scoutRiskScore)}/${whole(row.scoutStabilizeScore)}</b></td>
    </tr>`;
}

export function messageRow(text) {
  return `<tr class="home-entry-message"><td colspan="9" class="loading">${escapeHtml(text)}</td></tr>`;
}

export function shortlistStatus(rows) {
  const core = rows.filter((row) => row.coreCandidate).length;
  return `우선순위순 ${rows.length}종목 · 🔥 핵심 ${core} · ⭐ 강한 ${rows.length - core}`;
}

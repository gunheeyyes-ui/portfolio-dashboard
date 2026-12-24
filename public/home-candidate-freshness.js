// 신규 / 유지 / 재진입 and the Leader rank move for the home shortlist.
import { postJson } from "./lib/api.js";
import { escapeHtml, finite } from "./lib/format.js";
import { allRows, signalDateOf } from "./lib/market-data.js";

function rankTrend(item) {
  if (!finite(item.previousLeaderRank) || !finite(item.currentLeaderRank) || !finite(item.leaderRankDelta)) return null;
  const previous = Math.trunc(Number(item.previousLeaderRank));
  const current = Math.trunc(Number(item.currentLeaderRank));
  const delta = Math.trunc(Number(item.leaderRankDelta));
  if (delta < 0) return { cls: "up", text: `${previous}→${current} ↑${Math.abs(delta)}` };
  if (delta > 0) return { cls: "down", text: `${previous}→${current} ↓${Math.abs(delta)}` };
  return { cls: "flat", text: `${previous}→${current} =` };
}

function presentation(item, meta) {
  if (!meta.earliestSignalDate) {
    return {
      cls: "unknown",
      label: "기록대기",
      title: "후보 OOS 기록이 아직 없어 신규/유지/재진입을 구분하지 않습니다."
    };
  }
  if (item.status === "MAINTAIN") {
    return {
      cls: "maintain",
      label: `유지 ${item.streakTradingDays}일`,
      title: `OOS 기준 ${item.streakTradingDays}거래일 연속 후보 · 직전 거래일 ${item.previousSignalDate || "-"}`
    };
  }
  if (item.status === "REENTRY") {
    return {
      cls: "reentry",
      label: "↩ 재진입",
      title: `OOS 기준 마지막 후보 ${item.lastSeenBefore || "-"} 이후 ${Number(item.gapTradingDays || 0)}거래일 비포착 후 다시 진입`
    };
  }
  return {
    cls: "new",
    label: "🆕 신규",
    title: `OOS 기록 시작일 ${meta.earliestSignalDate} 이후 처음 포착된 후보`
  };
}

export function freshnessBadgeHtml(item, meta) {
  const view = presentation(item, meta);
  return `<span class="home-freshness-badge ${view.cls}" title="${escapeHtml(view.title)}">${escapeHtml(view.label)}</span>`;
}

export function leaderTrendHtml(item) {
  const trend = rankTrend(item);
  if (!trend) return "";
  const title = `직전 OOS 거래일(${item.previousSignalDate || "-"}) Leader ${item.previousLeaderRank}위 → 현재 ${item.currentLeaderRank}위`;
  return `<small class="home-leader-trend ${trend.cls}" title="${escapeHtml(title)}">${trend.text}</small>`;
}

export function loadFreshness(rows, payload) {
  const byCode = new Map(allRows(payload).map((row) => [String(row.code ?? ""), row]));
  const candidates = rows.map(({ code }) => {
    const source = byCode.get(code);
    return source?.market
      ? { code, market: source.market, leaderRank: finite(source.leader?.rank) ? Number(source.leader.rank) : null }
      : null;
  }).filter(Boolean);
  if (!candidates.length) return Promise.resolve({ rows: [] });
  return postJson("/api/candidate-freshness", { signalDate: signalDateOf(payload), candidates });
}

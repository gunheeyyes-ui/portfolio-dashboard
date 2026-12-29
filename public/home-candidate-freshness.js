// New / kept / returned, and the move of the leader rank, for the home shortlist.
import { postJson } from "./lib/api.js";
import { dayText, finite } from "./lib/format.js";
import { allRows, signalDateOf } from "./lib/market-data.js";
import { marketName } from "./lib/words.js";

// Without earlier records nobody can say whether a stock is new.
function statusOf(item, meta) {
  return item && meta?.earliestSignalDate ? item.status : null;
}

// Same words as the Telegram digest (server/alerts/radar-digest.mjs).
export function rankText(row, item) {
  if (!finite(row.leaderRank)) return marketName(row.market);
  const previous = item?.previousLeaderRank;
  const moved = finite(previous) && Number(previous) !== Number(row.leaderRank);
  return `${marketName(row.market)} 주도 ${moved ? `${previous}위에서 ${row.leaderRank}위로` : `${row.leaderRank}위`}`;
}

export function rankDetail(row, item) {
  if (!finite(row.leaderRank)) return "";
  const text = `${marketName(row.market)} 주도 순위 ${row.leaderRank}위`;
  const previous = item?.previousLeaderRank;
  if (!finite(previous)) return text;
  const day = dayText(item.previousSignalDate);
  const change = Number(previous) - Number(row.leaderRank);
  if (!change) return `${text}, ${day}과 같음`;
  return `${text}, ${day} ${previous}위에서 ${change > 0 ? "오름" : "내려옴"}`;
}

export function freshnessView(item, meta) {
  if (meta?.failed) return { detail: "지난 기록을 받지 못해 새로 들어온 종목인지 알 수 없음" };
  const status = statusOf(item, meta);
  if (status === "MAINTAIN") {
    return { text: `${item.streakTradingDays}일째 유지`, detail: `${item.streakTradingDays}거래일째 목록에 유지` };
  }
  if (status === "REENTRY") {
    const gap = Number(item.gapTradingDays || 0);
    const last = dayText(item.lastSeenBefore);
    return { chip: "돌아옴", detail: `${last ? `${last} 뒤로 ` : ""}${gap}거래일 빠졌다가 돌아옴` };
  }
  if (status === "NEW") {
    return { chip: "새로 들어옴", detail: `기록을 시작한 ${dayText(meta.earliestSignalDate)} 뒤로 처음 들어옴` };
  }
  return meta && !meta.earliestSignalDate
    ? { detail: "후보 기록이 아직 없어 새로 들어온 종목인지 알 수 없음" }
    : {};
}

export function freshnessCounts(result) {
  if (!result?.earliestSignalDate) return null;
  const count = (status) => (result.rows ?? []).filter((item) => item.status === status).length;
  return { added: count("NEW"), returned: count("REENTRY") };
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

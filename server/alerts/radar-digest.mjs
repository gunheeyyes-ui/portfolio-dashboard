// Text of the twice-a-day Telegram digest. Pure: same inputs, same answer, no I/O.
//
// action tells the sender what to do with the answer:
//   SEND  deliver=true, `text` is the digest
//   WAIT  data is not ready; ask again until `waitUntil` (KST HH:MM), then send `text` as a warning
//   WARN  data will not get better today; send `text` (one short warning) now
//   SKIP  market closed; send nothing
// `previewText` holds the digest that could be built anyway, for --dry-run and debugging.
//
// `items` is cut like the home page list. Whether a stock is still a candidate, new or gone is
// always decided on the full list.
import { buildHomeEntryCandidates } from "../../public/home-candidates.js";
import {
  closedReason, isDateText, kstDateTime, previousTradingDay, sessionHours, weekdayLabel
} from "./krx-calendar.mjs";

export const DIGEST_SCHEMA_VERSION = "radar-digest-v1";
export const DIGEST_SLOTS = ["morning", "close"];
export const DIGEST_MAX_CHARS = 3500;
export const HOME_LIST_LIMIT = 16;

const TOP_COUNT = 5;
const BIG_MOVE_PCT = { morning: 5, close: 7 };
const RANK_JUMP = 10;
// Same line the radar pages use for 고위험 (public/scout.js, public/app.js).
const HIGH_RISK_SCORE = 65;
const SLOT_LABEL = { morning: "아침", close: "마감" };
const MARKET_LABEL = { KOSPI: "코스피", KOSDAQ: "코스닥" };
const WAIT_UNTIL = { morning: "09:50", close: "16:50" };
// A 10:00 opening looks exactly like a holiday until the first trades are in.
const WAIT_UNTIL_LATE_OPEN = "10:25";

const number = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

function num(value) {
  return value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char]));
}

function clipName(name) {
  const text = String(name ?? "");
  return text.length > 24 ? `${text.slice(0, 23)}…` : text;
}

function shortDate(date) {
  return isDateText(date) ? `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}` : "날짜 미상";
}

function dayLabel(date) {
  return isDateText(date) ? `${shortDate(date)}(${weekdayLabel(date)})` : "날짜 미상";
}

function movedClose(date) {
  return isDateText(date) && sessionHours(date).close > "15:30";
}

// Today's ranking is only final once the close digest is allowed out, and the close refresh at
// 15:50 is too early for a session that ends later.
function rankingBasis(signalDate, today) {
  if (signalDate === today) return "오늘 장중 잠정치";
  return movedClose(signalDate) ? `${shortDate(signalDate)} 기준` : `${shortDate(signalDate)} 마감 기준`;
}

function headline(slot, today) {
  return `📡 <b>주식 레이더 · ${dayLabel(today)} ${SLOT_LABEL[slot]}</b>`;
}

export function digestWarning({ slot, today, message }) {
  return `${headline(slot, today)}\n⚠️ ${escapeHtml(message)}`;
}

export function defaultWaitUntil(slot, today) {
  return slot === "morning" && sessionHours(today).open !== "09:00" ? WAIT_UNTIL_LATE_OPEN : WAIT_UNTIL[slot];
}

function allRows(screener) {
  return [...(screener?.rows?.KOSPI ?? []), ...(screener?.rows?.KOSDAQ ?? [])];
}

// On a day without trading the quote API keeps answering with the last session, so the
// intraday refresh "succeeds" with yesterday's changes. Measured on production data: the
// same session matches for 93% of rows, two consecutive real sessions for at most 21%.
function quotesDidNotMove(screener) {
  let compared = 0;
  let same = 0;
  for (const row of allRows(screener)) {
    const now = num(row?.changeRate);
    const lastSession = num(row?.indicators?.dayChangePct);
    if (now === null || lastSession === null || Math.abs(lastSession) < 1) continue;
    compared += 1;
    if (Math.abs(now - lastSession) <= 0.5) same += 1;
  }
  return compared >= 20 && same / compared >= 0.5;
}

function judge({ slot, screener, today }) {
  const closed = closedReason(today);
  if (closed) return { action: "SKIP", reason: `MARKET_HOLIDAY:${closed}`, message: `${closed}이라 보내지 않습니다.` };

  const cloud = screener?.cloud ?? {};
  const asOf = screener?.marketDataAsOf ?? cloud.marketDataAsOf ?? null;
  const waitUntil = defaultWaitUntil(slot, today);

  if (slot === "close") {
    if (asOf === today && cloud.dataMode === "EOD_FULL") return { action: "SEND", reason: null };
    if (/MARKET_CLOSED_OR_NO_EOD_DATA/.test(String(cloud.lastError ?? ""))) {
      return {
        action: "WARN",
        reason: "NO_EOD_DATA_TODAY",
        message: "오늘 날짜의 마감 시세가 없습니다. 임시 휴장일이면 정상이고, 장이 열린 날이면 레이더 점검이 필요합니다."
      };
    }
    return {
      action: "WAIT",
      reason: "CLOSE_NOT_CONFIRMED",
      waitUntil,
      message: `마감 자료가 확정되지 않아 오늘 종목을 보내지 못했습니다. 레이더에 남은 순위는 ${rankingBasis(asOf, today)}입니다.`
    };
  }

  const refreshed = kstDateTime(cloud.generatedAt);
  const intraday = String(cloud.dataMode ?? "").startsWith("INTRADAY");
  if (!intraday || refreshed?.date !== today || refreshed.time < sessionHours(today).open) {
    return {
      action: "WAIT",
      reason: "NO_INTRADAY_REFRESH_TODAY",
      waitUntil,
      message: `오늘 장이 열린 뒤 레이더 시세가 갱신되지 않아 종목을 보내지 못했습니다.${refreshed ? ` 마지막 갱신은 ${shortDate(refreshed.date)} ${refreshed.time}입니다.` : ""}`
    };
  }
  if (cloud.dataMode === "INTRADAY_PARTIAL" && quotesDidNotMove(screener)) {
    return {
      action: "WAIT",
      reason: "NO_TRADES_TODAY",
      waitUntil: WAIT_UNTIL_LATE_OPEN,
      message: "시세가 전 거래일 그대로라 오늘은 휴장일로 보입니다. 장이 열린 날이면 레이더 점검이 필요합니다."
    };
  }
  return { action: "SEND", reason: null };
}

const FLAG_LABELS = [
  ["temporaryHalt", "거래정지"],
  ["liquidationTrading", "정리매매(상장폐지 전 거래)"],
  ["managedIssue", "관리종목"],
  ["marketWarning", null],
  ["investmentCaution", "투자유의"],
  ["shortTermOverheat", "단기과열"],
  ["referencePriceDiscontinuity", "기준가 급변(액면분할·병합 등)"]
];
const WARNING_LABELS = { "01": "투자주의", "02": "투자경고", "03": "투자위험" };

function flagLabels(status) {
  return FLAG_LABELS
    .filter(([key]) => status?.flags?.[key] === true)
    .map(([key, label]) => label ?? WARNING_LABELS[status.raw?.mrkt_warn_cls_code] ?? "시장경보");
}

function statusByStock(marketStatuses) {
  const rows = marketStatuses instanceof Map ? [...marketStatuses.values()]
    : Array.isArray(marketStatuses) ? marketStatuses
    : Array.isArray(marketStatuses?.rows) ? marketStatuses.rows
    : Object.values(marketStatuses ?? {});
  const latest = new Map();
  for (const row of rows) {
    if (!row?.code || !row.flags) continue;
    const key = `${row.market}|${row.code}`;
    const prior = latest.get(key);
    if (!prior || String(row.checkedAt ?? "") > String(prior.checkedAt ?? "")) latest.set(key, row);
  }
  return latest;
}

function stockKey(row) {
  return `${row.market}|${row.code}`;
}

function buildItems({ screener, freshness, marketStatuses }) {
  const fresh = new Map((freshness?.rows ?? []).map((row) => [`${row.market}|${row.code}`, row]));
  const statuses = statusByStock(marketStatuses);
  const quoteFailed = new Set((screener?.intradayErrors ?? []).map((error) => error?.code).filter(Boolean));
  return buildHomeEntryCandidates(screener).map((row, index) => {
    const freshRow = fresh.get(`${row.market}|${row.code}`) ?? null;
    const status = statuses.get(`${row.market}|${row.code}`) ?? null;
    return {
      position: index + 1,
      code: row.code,
      name: clipName(row.name),
      market: row.market,
      url: `https://stock.naver.com/domestic/stock/${row.code}/price`,
      badge: row.coreCandidate ? "핵심" : "강한",
      entryConditionsMet: row.actualEntry === true,
      price: row.price,
      quoteFailed: quoteFailed.has(row.code),
      changeRate: quoteFailed.has(row.code) ? null : num(row.changeRate),
      leaderRank: row.leaderRank,
      previousLeaderRank: num(freshRow?.previousLeaderRank),
      strategyCount: row.strategyCount,
      axisCount: row.axisCount,
      riskScore: row.scoutRiskScore,
      freshness: freshRow?.status ?? null,
      streakTradingDays: freshRow?.streakTradingDays ?? null,
      gapTradingDays: freshRow?.gapTradingDays ?? null,
      lastSeenBefore: freshRow?.lastSeenBefore ?? null,
      officialFlags: flagLabels(status),
      officialFlagsAsOf: status?.signalDate ?? null,
      officialFlagsCheckedAt: status?.checkedAt ?? null
    };
  });
}

function droppedStocks({ candidates, previousCandidates, screener }) {
  const current = new Set(candidates.map(stockKey));
  // The candidate engine leaves out a stock whose indicators failed in this refresh.
  const failed = new Set((screener?.errors ?? []).map((error) => error?.code));
  const ranked = new Map(allRows(screener).map((row) => [stockKey(row), row]));
  return (previousCandidates?.rows ?? [])
    .filter((row) => !current.has(stockKey(row)))
    .map((row) => {
      const now = ranked.get(stockKey(row));
      return {
        code: row.code,
        market: row.market,
        name: clipName(now?.name ?? row.name ?? row.code),
        dataFailed: failed.has(row.code),
        ranked: Boolean(now),
        leaderRank: num(now?.leader?.rank),
        inTop100: num(now?.scout?.rs20) !== null,
        previousLeaderRank: num(row.previousLeaderRank)
      };
    })
    .sort((a, b) => (a.previousLeaderRank ?? 9999) - (b.previousLeaderRank ?? 9999));
}

function change(item) {
  if (item.changeRate === null) return "등락 미확인";
  const size = Math.abs(item.changeRate).toFixed(1);
  if (size === "0.0") return "보합";
  return `${item.changeRate > 0 ? "▲" : "▼"}${size}%`;
}

function link(item) {
  return `<a href="${item.url}">${escapeHtml(item.name)}</a>`;
}

function badge(item) {
  return item.badge === "핵심" ? "🔥" : "⭐";
}

function priceText(item) {
  if (item.price === null) return `가격 미확인 <b>${change(item)}</b>`;
  return `${number.format(item.price)}원 <b>${item.quoteFailed ? "(이전 시세, 이번 갱신 실패)" : change(item)}</b>`;
}

function rankText(item) {
  if (item.leaderRank === null) return null;
  const market = MARKET_LABEL[item.market] ?? item.market;
  const moved = item.previousLeaderRank !== null && item.previousLeaderRank !== item.leaderRank;
  return `${market} 주도 ${moved ? `${item.previousLeaderRank}→` : ""}${item.leaderRank}위`;
}

function freshText(item) {
  // The records start on 2026-08-24 and have gaps: neither "first time ever" nor a number of
  // days away can be claimed.
  if (item.freshness === "NEW") return "🆕 신규";
  if (item.freshness === "REENTRY") return item.lastSeenBefore ? `↩️ ${shortDate(item.lastSeenBefore)} 이후 복귀` : "↩️ 복귀";
  if (item.freshness === "MAINTAIN") return `${item.streakTradingDays}일째 유지`;
  return null;
}

function join(parts) {
  return parts.filter(Boolean).join(" · ");
}

function nameList(items, limit, describe = (item) => escapeHtml(item.name)) {
  const shown = items.slice(0, limit).map(describe).join(", ");
  return items.length > limit ? `${shown} 외 ${items.length - limit}` : shown;
}

function nameWithChange(item) {
  return `${escapeHtml(item.name)} <b>${change(item)}</b>`;
}

// Core candidates need Leader top 10 plus enough conditions, so a stock that is still
// in the top 10, or no lower than the day before, can only have left for lack of conditions.
function droppedText(item) {
  const why = item.dataFailed ? "지표 수신 실패"
    : !item.ranked ? "순위권 밖"
    : item.leaderRank === null ? "순위 없음"
    : item.leaderRank <= 10 && !item.inTop100 ? "시총 100위 밖"
    : item.leaderRank <= Math.max(10, item.previousLeaderRank ?? 0) ? "조건 부족"
    : `주도 ${item.leaderRank}위로 밀림`;
  return `${escapeHtml(item.name)}(${why})`;
}

function groupFlags(items) {
  const groups = new Map();
  for (const item of items) for (const label of item.officialFlags) {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item);
  }
  return groups;
}

function specialLines({ slot, items, shown, freshness, previousCandidates, signalDate, today, caps }) {
  const lines = [];
  const hidden = items.filter((item) => !shown.has(item.code));

  if (slot === "morning" && signalDate === today) {
    lines.push("순위가 오늘 장중에 다시 계산된 잠정치입니다. 마감 후 바뀔 수 있습니다.");
  } else if (slot === "morning" && signalDate !== previousTradingDay(today)) {
    lines.push(`순위가 오래됐습니다. 직전 거래일(${shortDate(previousTradingDay(today))})이 아니라 ${rankingBasis(signalDate, today)}입니다.`);
  }
  if (slot === "morning" && signalDate !== today && movedClose(signalDate)) {
    lines.push(`${shortDate(signalDate)}은 ${sessionHours(signalDate).close}에 끝난 날이라 순위가 마감 전 값일 수 있습니다.`);
  }
  if (slot === "close" && movedClose(today)) {
    lines.push(`오늘은 ${sessionHours(today).close}에 장이 끝나는 날이라 순위가 장중 잠정치일 수 있습니다.`);
  }

  for (const [label, group] of groupFlags(items)) {
    const older = group.map((item) => item.officialFlagsAsOf).filter((date) => date && date < signalDate).sort()[0];
    lines.push(`거래소 지정 <b>${label}</b>: ${nameList(group, caps.names)}${older ? ` (${shortDate(older)} 확인)` : ""}`);
  }
  const unchecked = items.filter((item) => item.officialFlagsAsOf !== signalDate && !item.officialFlags.length);
  if (unchecked.length === items.length) lines.push("거래소 투자경고·거래정지 지정 여부는 아직 확인 전입니다.");
  else if (unchecked.length) lines.push(`거래소 지정 여부 확인 전: ${nameList(unchecked, caps.names)}`);
  // Designations are checked once per signal date, right after the close, and new ones take
  // effect the next morning: the oldest check is what the whole list can be trusted for.
  const checked = kstDateTime(items.map((item) => item.officialFlagsCheckedAt).filter(Boolean).sort()[0]);
  if (slot === "morning" && checked && unchecked.length < items.length) {
    lines.push(checked.date === today
      ? `거래소 지정은 오늘 ${checked.time} 확인 기준입니다.`
      : `거래소 지정은 ${shortDate(checked.date)} ${checked.time} 확인 기준이며, 그 뒤 바뀐 지정은 반영되지 않았습니다.`);
  }

  const limit = BIG_MOVE_PCT[slot];
  const movers = hidden.filter((item) => item.changeRate !== null && Math.abs(item.changeRate) >= limit)
    .sort((a, b) => Math.abs(b.changeRate) - Math.abs(a.changeRate));
  if (movers.length) lines.push(`위 종목 말고 ${limit}% 이상 움직임: ${nameList(movers, caps.names, nameWithChange)}`);

  const jumps = hidden.filter((item) => item.previousLeaderRank !== null && item.leaderRank !== null
    && item.previousLeaderRank - item.leaderRank >= RANK_JUMP);
  if (jumps.length) lines.push(`주도 순위 급등: ${nameList(jumps, caps.names, (item) => `${escapeHtml(item.name)} ${item.previousLeaderRank}→${item.leaderRank}위`)}`);

  for (const item of [...movers, ...jumps]) shown.add(item.code);

  const risky = items.filter((item) => item.riskScore !== null && item.riskScore >= HIGH_RISK_SCORE);
  if (risky.length) lines.push(`위험 점수 높음(${HIGH_RISK_SCORE}점 이상): ${nameList(risky, caps.names, (item) => `${escapeHtml(item.name)} ${item.riskScore}점`)}`);

  if (!freshness?.rows) lines.push("신규·유지 여부는 이번에 계산하지 못했습니다.");
  else if (isDateText(freshness.previousSignalDate) && isDateText(signalDate)
    && freshness.previousSignalDate !== previousTradingDay(signalDate)) {
    lines.push(`신규·순위 변화는 ${shortDate(freshness.previousSignalDate)} 기록과 비교한 값입니다.`);
  }
  if (slot === "close" && !previousCandidates) lines.push("목록에서 빠진 종목은 이번에 계산하지 못했습니다.");
  return lines;
}

// Followers of the leader list rest in a market that closed below its 120-day average.
function trendLine(marketTrend) {
  const known = Object.entries(MARKET_LABEL).map(([market, label]) => ({ label, ...marketTrend?.[market] })).filter((item) => typeof item.above === "boolean" && Number.isFinite(item.gapPct));
  if (!known.length) return null;
  const states = known.map(({ label, above, changed, gapPct }) =>
    `${label} <b>${above ? "따라가는 구간" : "쉬는 구간"}</b>(120일 평균 ${gapPct > 0 ? "+" : ""}${gapPct.toFixed(1)}%${changed ? ", 이번에 바뀜" : ""})`);
  return `🚦 ${states.join(", ")} · ${shortDate(isoDate(known[0].date))} 마감`;
}

function isoDate(date) {
  return String(date ?? "").replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
}

function restLine({ items, total, shown, caps }) {
  const up = items.filter((item) => item.changeRate !== null && change(item).startsWith("▲")).length;
  const down = items.filter((item) => item.changeRate !== null && change(item).startsWith("▼")).length;
  const core = items.filter((item) => item.badge === "핵심").length;
  const rest = items.filter((item) => !shown.has(item.code));
  const counts = join([`🔥핵심 ${core}`, items.length > core ? `⭐강한 ${items.length - core}` : null, `오름 ${up}`, `내림 ${down}`]);
  return [
    rest.length ? `그 밖의 종목: ${nameList(rest, caps.rest, nameWithChange)}` : null,
    `전체 ${total}종목${total > items.length ? ` 중 앞 ${items.length}종목` : ""} (${counts})`
  ].filter(Boolean);
}

function compose({ slot, today, signalDate, screener, freshness, previousCandidates, candidates, items, dropped, marketTrend, radarUrl, caps }) {
  const lines = [headline(slot, today)];
  const trend = trendLine(marketTrend);
  if (slot === "morning") {
    const at = kstDateTime(screener?.cloud?.generatedAt);
    lines.push(`가격은 ${at && at.date !== today ? `${shortDate(at.date)} ` : ""}${at?.time ?? "시각 미상"}, 종목과 순위는 ${rankingBasis(signalDate, today)}`);
  }
  if (trend) lines.push(trend);
  const radar = radarUrl ? `<a href="${escapeHtml(radarUrl)}">레이더 열기</a>` : null;

  if (!items.length) {
    lines.push(`${slot === "close" ? "오늘은" : `${rankingBasis(signalDate, today)}${signalDate === today ? "로" : "으로"}`} 핵심·강한 조건을 채운 종목이 없습니다.`);
    if (dropped.length && slot === "close") lines.push(`목록에서 빠짐: ${nameList(dropped, caps.names, droppedText)}`);
    if (radar) lines.push(radar);
    return lines.join("\n");
  }

  const top = items.slice(0, TOP_COUNT);
  const shown = new Set(top.map((item) => item.code));
  lines.push("", `🎯 <b>먼저 볼 종목 ${top.length}</b> (레이더 맨 앞 순서)`);
  for (const item of top) {
    lines.push(`${item.position}. ${badge(item)} ${link(item)} ${priceText(item)}`);
    lines.push(`   ${join([rankText(item), `${item.strategyCount}전략·${item.axisCount}계열`, freshText(item), item.entryConditionsMet ? "레이더 진입 조건 충족" : null])}`);
  }

  const isFresh = (item) => ["NEW", "REENTRY"].includes(item.freshness);
  const fresh = items.filter((item) => !shown.has(item.code) && isFresh(item))
    .sort((a, b) => (a.freshness === "NEW" ? 0 : 1) - (b.freshness === "NEW" ? 0 : 1) || a.position - b.position);
  // The evening message already told who left; repeating it next morning is noise.
  const left = slot === "close" ? dropped : [];
  // Below the cut of the list there is room for the names only.
  const others = [...fresh.slice(caps.fresh), ...candidates.slice(items.length).filter(isFresh)];
  if (fresh.length || others.length || left.length) {
    const title = slot === "close" ? "새로 볼 종목" : `${signalDate === today ? "오늘" : `${shortDate(signalDate)}에`} 새로 들어온 종목`;
    lines.push("", `👀 <b>${top.some(isFresh) && (fresh.length || others.length) ? "그 밖에 " : ""}${title}</b>`);
    for (const item of fresh.slice(0, caps.fresh)) {
      lines.push(`• ${link(item)} ${priceText(item)}`);
      lines.push(`   ${join([rankText(item), freshText(item)])}`);
      shown.add(item.code);
    }
    if (others.length) {
      lines.push(`• 그 외: ${nameList(others, caps.names)}`);
      for (const item of others) shown.add(item.code);
    }
    if (left.length) lines.push(`• 목록에서 빠짐: ${nameList(left, caps.names, droppedText)}`);
  }

  const special = specialLines({ slot, items, shown, freshness, previousCandidates, signalDate, today, caps });
  if (special.length) lines.push("", "⚠️ <b>특기 사항</b>", ...special.map((line) => `• ${line}`));

  lines.push("", ...restLine({ items, total: candidates.length, shown, caps }));
  if (radar) lines.push(radar);
  lines.push("<i>주도 = 시장별 주도주 순위, 전략·계열 = 통과한 조건 수와 종류 수. 쉬는 구간은 지난 기록에 맞춘 규칙이며 매매 권유가 아닙니다</i>");
  return lines.join("\n");
}

export function buildRadarDigest({
  slot, screener, freshness = null, previousCandidates = null, marketStatuses = null, marketTrend = null, now = new Date(), radarUrl = null
}) {
  if (!DIGEST_SLOTS.includes(slot)) throw new Error("INVALID_DIGEST_SLOT");
  const at = kstDateTime(now);
  if (!at) throw new Error("INVALID_DIGEST_NOW");
  const today = at.date;
  const signalDate = screener?.marketDataAsOf ?? screener?.cloud?.marketDataAsOf ?? null;
  const verdict = judge({ slot, screener, today });
  const usableFreshness = freshness?.signalDate === signalDate ? freshness : null;

  const usablePrevious = previousCandidates?.signalDate === signalDate ? previousCandidates : null;

  const candidates = buildItems({ screener, freshness: usableFreshness, marketStatuses });
  const items = candidates.slice(0, HOME_LIST_LIMIT);
  const dropped = droppedStocks({ candidates, previousCandidates: usablePrevious, screener });
  let digest = "";
  for (const caps of [{ fresh: 8, names: 6, rest: 11 }, { fresh: 4, names: 4, rest: 5 }, { fresh: 0, names: 2, rest: 2 }]) {
    digest = compose({
      slot, today, signalDate, screener, freshness: usableFreshness, previousCandidates: usablePrevious, candidates, items, dropped, marketTrend, radarUrl, caps
    });
    if (digest.length <= DIGEST_MAX_CHARS) break;
  }

  const deliver = verdict.action === "SEND";
  return {
    schemaVersion: DIGEST_SCHEMA_VERSION,
    slot,
    date: today,
    signalDate,
    generatedAt: new Date(now).toISOString(),
    deliver,
    action: verdict.action,
    reason: verdict.reason,
    waitUntil: verdict.waitUntil ?? null,
    text: deliver ? digest : digestWarning({ slot, today, message: verdict.message }),
    previewText: deliver ? null : digest,
    items,
    dropped
  };
}

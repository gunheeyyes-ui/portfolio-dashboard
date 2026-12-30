// Text of the twice-a-day Telegram digest. Pure: same inputs, same answer, no I/O.
//
// action tells the sender what to do with the answer:
//   SEND  deliver=true, `text` is the digest
//   WAIT  data is not ready; ask again until `waitUntil` (KST HH:MM), then send `text` as a warning
//   WARN  data will not get better today; send `text` (one short warning) now
//   SKIP  market closed; send nothing
// `previewText` holds the digest that could be built anyway, for --dry-run and debugging.
//
// The list is the one of the home page: what the best method of the one-year review buys.
import { buildHomeCandidates, overheatedOut } from "../../public/home-candidates.js";
import { firstMarket, listNote, marketStates, planView, statesOn } from "../../public/today-plan.js";
import {
  closedReason, isDateText, kstDateTime, previousTradingDay, sessionHours, weekdayLabel
} from "./krx-calendar.mjs";
import { flagLabels, statusByStock } from "./official-marks.mjs";

export const DIGEST_SCHEMA_VERSION = "radar-digest-v1";
export const DIGEST_SLOTS = ["morning", "close"];
export const DIGEST_MAX_CHARS = 3500;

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

function stockKey(row) {
  return `${row.market}|${row.code}`;
}

function buildItems({ screener, freshness, marketStatuses, first }) {
  const fresh = new Map((freshness?.rows ?? []).map((row) => [`${row.market}|${row.code}`, row]));
  const statuses = statusByStock(marketStatuses);
  const quoteFailed = new Set((screener?.intradayErrors ?? []).map((error) => error?.code).filter(Boolean));
  return buildHomeCandidates(screener, first).map((row) => {
    const freshRow = fresh.get(`${row.market}|${row.code}`) ?? null;
    const status = statuses.get(`${row.market}|${row.code}`) ?? null;
    return {
      position: row.position,
      code: row.code,
      name: clipName(row.name),
      market: row.market,
      url: `https://stock.naver.com/domestic/stock/${row.code}/price`,
      price: row.price,
      quoteFailed: quoteFailed.has(row.code),
      changeRate: quoteFailed.has(row.code) ? null : num(row.changeRate),
      leaderRank: row.leaderRank,
      previousLeaderRank: num(freshRow?.previousLeaderRank),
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
  const hot = new Set(overheatedOut(screener).map(stockKey));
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
        overheated: hot.has(stockKey(row)),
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

function priceText(item) {
  if (item.price === null) return `가격 미확인 <b>${change(item)}</b>`;
  return `${number.format(item.price)}원 <b>${item.quoteFailed ? "(이전 시세, 이번 갱신 실패)" : change(item)}</b>`;
}

function freshText(item) {
  // The records start on 2026-08-24 and have gaps: neither "first time ever" nor a number of
  // days away can be claimed.
  if (item.freshness === "NEW") return " 🆕 새로 들어옴";
  if (item.freshness === "REENTRY") return " ↩️ 돌아옴";
  return "";
}

function nameList(items, limit, describe = (item) => escapeHtml(item.name)) {
  const shown = items.slice(0, limit).map(describe).join(", ");
  return items.length > limit ? `${shown} 외 ${items.length - limit}` : shown;
}

function nameWithChange(item) {
  return `${escapeHtml(item.name)} <b>${change(item)}</b>`;
}

function droppedText(item) {
  const why = item.dataFailed ? "지표 수신 실패"
    : !item.ranked ? "순위권 밖"
    : item.leaderRank === null ? "순위 없음"
    : !item.inTop100 ? "시총 100위 밖"
    : item.overheated ? "급하게 올라 뺌"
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

function specialLines({ slot, items, freshness, previousCandidates, signalDate, today, caps }) {
  const lines = [];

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
  if (items.some((item) => item.officialFlags.includes("투자경고"))) lines.push(WARNING_NOTE);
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

  if (!freshness?.rows) lines.push("새로 들어온 종목은 이번에 계산하지 못했습니다.");
  else if (isDateText(freshness.previousSignalDate) && isDateText(signalDate)
    && freshness.previousSignalDate !== previousTradingDay(signalDate)) {
    lines.push(`새로 들어옴은 ${shortDate(freshness.previousSignalDate)} 기록과 비교한 값입니다.`);
  }
  if (slot === "close" && !previousCandidates) lines.push("목록에서 빠진 종목은 이번에 계산하지 못했습니다.");
  return lines;
}

// The plan is made from the last close. Before the open it must be the one of the previous
// session, in the evening the one of today; an older one would name the wrong day.
const planDay = (slot, today) => (slot === "close" ? today : previousTradingDay(today));

function usablePlan(plan, { slot, today }) {
  return plan?.ready && plan.basis >= planDay(slot, today) ? plan : null;
}

// After a late close the ranking is there a minute or two before the plan made from it, and what
// to do next is the point of the message. Close to the deadline it goes out without.
function waitForPlan(verdict, { slot, pending, at }) {
  const waitUntil = defaultWaitUntil(slot, at.date);
  if (verdict.action !== "SEND" || slot !== "close" || !pending || at.time >= minutesBefore(waitUntil, 10)) return verdict;
  return { action: "WAIT", reason: "PLAN_NOT_READY", waitUntil, message: "오늘 마감으로 다음 할 일을 계산하고 있습니다." };
}

function minutesBefore(time, minutes) {
  const total = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) - minutes;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

const METHOD = "주도주 + 내릴 때 쉬기";
const WARNING_NOTE = "투자경고는 짧은 기간에 급하게 올라 거래소가 조심하라고 알린 종목입니다. 이 방법은 이 표시만으로는 빼지 않습니다.";

function planLines({ plan, states, expected }) {
  const view = planView(plan);
  const known = marketStates(states).map(({ name, state, gap }) => `${name} <b>${state}</b>${gap ? ` (${gap})` : ""}`);
  if (!known.length) {
    return expected ? ["🚦 <b>오늘 할 일을 정하지 못했습니다</b>", "지수 종가를 아직 받지 못했습니다. 아래 종목은 참고만 해 주세요."] : [];
  }
  return [
    `🚦 <b>${view?.title ?? "오늘 할 일은 아직 계산 전입니다"}</b>`,
    ...(view ? [view.reason] : []),
    ...known,
    ...(view?.stocks ?? []).map(({ label, names }) => `${label}: <b>${names.map(escapeHtml).join(", ")}</b>`),
    ...(view?.steps ?? []).map(({ when, what }) => `• <b>${when}</b>: ${what}`)
  ];
}

function compose({ slot, today, signalDate, screener, freshness, previousCandidates, items, dropped, plan, states, expected, radarUrl, caps }) {
  const lines = [headline(slot, today)];
  if (slot === "morning") {
    const at = kstDateTime(screener?.cloud?.generatedAt);
    lines.push(`가격은 ${at && at.date !== today ? `${shortDate(at.date)} ` : ""}${at?.time ?? "시각 미상"}, 순위는 ${rankingBasis(signalDate, today)}`);
  }
  const radar = radarUrl ? `<a href="${escapeHtml(radarUrl)}">레이더 열기</a>` : null;
  const method = `<i>1,000가지 넘게 견줘 보고 고른 방법(${METHOD})의 규칙입니다. 급하게 오른 종목(5거래일 60%, 15거래일 100% 이상)은 뺍니다. 지난 기록에 맞춘 것이라 앞으로는 더 못할 수 있고 매수 추천이 아닙니다.</i>`;
  const now = planLines({ plan, states, expected });
  if (now.length) lines.push("", ...now);

  // Stocks of a market at rest are bought by nobody who follows the method. With both at rest
  // their names are all there is to tell.
  const followed = Object.values(states ?? {}).some((state) => state?.above);
  const resting = (market) => states?.[market]?.above === false;
  const told = (item) => !followed || !resting(item.market);
  for (const market of new Set(items.map((item) => item.market))) {
    const group = items.filter((item) => item.market === market);
    const name = MARKET_LABEL[market];
    if (resting(market)) {
      lines.push("", followed ? `<b>${name}</b>: 평균선 아래라 사지 않고 쉽니다. 종목은 레이더에서 볼 수 있습니다.` : `<b>${name}</b>: 평균선 아래라 참고만`);
      if (!followed) lines.push(nameList(group, caps.rest, nameWithChange));
      continue;
    }
    lines.push("", `🎯 <b>${name} 먼저 볼 종목 ${group.length}</b>`);
    if (plan) lines.push(listNote(plan, market));
    for (const item of group.slice(0, caps.top)) lines.push(`${item.position}. ${link(item)} ${priceText(item)}${freshText(item)}`);
    if (group.length > caps.top) lines.push(`그 외: ${nameList(group.slice(caps.top), caps.names)}`);
  }
  if (!items.length) lines.push("", "주도 순위를 계산하지 못해 보여 드릴 종목이 없습니다.");

  const named = items.filter((item) => told(item) && resting(item.market) && ["NEW", "REENTRY"].includes(item.freshness));
  // The evening message already told who left; repeating it next morning is noise.
  const left = slot === "close" ? dropped.filter(told) : [];
  if (named.length || left.length) {
    lines.push("", "🔄 <b>목록에서 바뀐 것</b>");
    if (named.length) lines.push(`• 새로 들어오거나 돌아옴: ${nameList(named, caps.names)}`);
    if (left.length) lines.push(`• 빠짐: ${nameList(left, caps.names, droppedText)}`);
  }

  const special = items.length ? specialLines({ slot, items: items.filter(told), freshness, previousCandidates, signalDate, today, caps }) : [];
  const leftKeys = new Set(left.map(stockKey));
  const hot = followed ? overheatedOut(screener).filter((item) => told(item) && !leftKeys.has(stockKey(item))) : [];
  if (hot.length) special.push(`급하게 올라 뺀 종목: ${nameList(hot.map(({ name }) => ({ name: clipName(name) })), caps.names)}`);
  if (special.length) lines.push("", "⚠️ <b>알아 둘 것</b>", ...special.map((line) => `• ${line}`));
  lines.push("", ...(radar ? [radar] : []), method);
  return lines.join("\n");
}

export function buildRadarDigest({
  slot, screener, freshness = null, previousCandidates = null, marketStatuses = null, plan = null, planFailed = false, marketTrend = null, now = new Date(), radarUrl = null
}) {
  if (!DIGEST_SLOTS.includes(slot)) throw new Error("INVALID_DIGEST_SLOT");
  const at = kstDateTime(now);
  if (!at) throw new Error("INVALID_DIGEST_NOW");
  const today = at.date;
  const signalDate = screener?.marketDataAsOf ?? screener?.cloud?.marketDataAsOf ?? null;
  const current = usablePlan(plan, { slot, today });
  const expected = planFailed || Boolean(plan);
  const verdict = waitForPlan(judge({ slot, screener, today }), { slot, pending: !current && expected, at });
  const usableFreshness = freshness?.signalDate === signalDate ? freshness : null;

  const usablePrevious = previousCandidates?.signalDate === signalDate ? previousCandidates : null;

  const states = current?.markets ?? statesOn(marketTrend, planDay(slot, today));
  const items = buildItems({ screener, freshness: usableFreshness, marketStatuses, first: firstMarket(states) });
  const dropped = droppedStocks({ candidates: items, previousCandidates: usablePrevious, screener });
  let digest = "";
  for (const caps of [{ top: 10, names: 6, rest: 10 }, { top: 7, names: 4, rest: 5 }, { top: 4, names: 2, rest: 2 }]) {
    digest = compose({
      slot, today, signalDate, screener, freshness: usableFreshness, previousCandidates: usablePrevious, items, dropped, plan: current, states, expected, radarUrl, caps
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

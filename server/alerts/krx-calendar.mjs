// KRX trading calendar. Pure.
//
// 2027 dates: KASI 월력요항 data (https://astro.kasi.re.kr/kor/life/post/calendarData?year=2027)
// plus the KRX year-end closing day. 2026-12-31 and the 10:00 opening on 2027-01-04:
// KRX notice reported 2026-12-17 (https://news.bizwatch.co.kr/article/market/2026/12/17/0004).
// Holidays declared later are not here. The broker knows them: its answers (server/open-days.mjs)
// are handed in as `openDays`, { "2027-01-04": true, ... }, and come before the table.
const CLOSED_DAYS = new Map(Object.entries({
  "2026-12-25": "성탄절",
  "2026-12-31": "연말 휴장",
  "2027-01-01": "신정",
  "2027-02-08": "설 연휴",
  "2027-02-09": "설 대체공휴일",
  "2027-03-01": "삼일절",
  "2027-05-03": "노동절 대체공휴일",
  "2027-05-05": "어린이날",
  "2027-05-13": "부처님오신날",
  "2027-07-19": "제헌절 대체공휴일",
  "2027-08-16": "광복절 대체공휴일",
  "2027-09-14": "추석 연휴",
  "2027-09-15": "추석",
  "2027-09-16": "추석 연휴",
  "2027-10-04": "개천절 대체공휴일",
  "2027-10-11": "한글날 대체공휴일",
  "2027-12-27": "성탄절 대체공휴일",
  "2027-12-31": "연말 휴장"
}));
const LISTED_FROM = "2026-12-01";
export const CALENDAR_LISTED_THROUGH = "2027-12-31";

// Outside the listed range only the fixed dates are certain; lunar and substitute
// holidays there are left to the broker's answers.
const FIXED_CLOSED = new Map(Object.entries({
  "01-01": "신정", "03-01": "삼일절", "05-01": "노동절", "05-05": "어린이날",
  "06-06": "현충일", "07-17": "제헌절", "08-15": "광복절", "10-03": "개천절",
  "10-09": "한글날", "12-25": "성탄절"
}));

// The exam day (수능, 2027-11-18) has moved the session to 10:00-16:30 every year.
const SHIFTED_SESSIONS = new Map(Object.entries({
  "2027-01-04": { open: "10:00", close: "15:30" },
  "2027-11-18": { open: "10:00", close: "16:30" }
}));

const KST_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});

export function kstDateTime(value) {
  const date = value instanceof Date ? value : new Date(value ?? NaN);
  if (!Number.isFinite(date.getTime())) return null;
  const part = Object.fromEntries(KST_FORMAT.formatToParts(date).map(({ type, value: text }) => [type, text]));
  return { date: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}` };
}

export function isDateText(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ""));
}

function utc(date) {
  return new Date(`${date}T00:00:00Z`);
}

function shiftDays(date, days) {
  const next = utc(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function weekdayLabel(date) {
  return "일월화수목금토"[utc(date).getUTCDay()];
}

function isWeekend(date) {
  return [0, 6].includes(utc(date).getUTCDay());
}

// KRX closes on Dec 31, or on the last weekday before it when Dec 31 is a weekend.
function isYearEndClosing(date) {
  if (date.slice(5, 7) !== "12" || isWeekend(date)) return false;
  let last = `${date.slice(0, 4)}-12-31`;
  while (isWeekend(last)) last = shiftDays(last, -1);
  return date === last;
}

function listedReason(date) {
  if (date >= LISTED_FROM && date <= CALENDAR_LISTED_THROUGH) return CLOSED_DAYS.get(date) ?? null;
  return FIXED_CLOSED.get(date.slice(5)) ?? (isYearEndClosing(date) ? "연말 휴장" : null);
}

export function closedReason(date, openDays) {
  if (isWeekend(date)) return "주말";
  const opens = openDays?.[date];
  return opens ? null : listedReason(date) ?? (opens === false ? "임시 휴장" : null);
}

export function previousTradingDay(date, openDays) {
  let day = shiftDays(date, -1);
  while (closedReason(day, openDays)) day = shiftDays(day, -1);
  return day;
}

export function nextTradingDay(date, count = 1, openDays) {
  let day = date;
  for (let left = count; left > 0; left -= 1) do day = shiftDays(day, 1); while (closedReason(day, openDays));
  return day;
}

export function sessionHours(date) {
  return SHIFTED_SESSIONS.get(date) ?? { open: "09:00", close: "15:30" };
}

/**
 * The KST day of `value`: why it is closed (null when it is not), its hours, whether the
 * session has started or is over, and `lastSession`, the newest day whose session is over.
 */
export function marketDay(value = new Date(), openDays) {
  const { date, time } = kstDateTime(value);
  const closed = closedReason(date, openDays);
  const { open, close } = sessionHours(date);
  const over = !closed && time >= close;
  return {
    date, time, closed, open, close, over,
    started: !closed && time >= open,
    lastSession: over ? date : previousTradingDay(date, openDays)
  };
}

// The index still moves in the closing auction, and its last value arrives a little later.
const FINAL_AFTER_MINUTES = 10;

/** { date, final }: the KST day of `value`, and whether an index value of that moment is a close. */
export function closeState(value = new Date()) {
  const at = kstDateTime(value);
  if (!at) return null;
  const [hour, minute] = sessionHours(at.date).close.split(":").map(Number);
  const [nowHour, nowMinute] = at.time.split(":").map(Number);
  return { date: at.date, final: nowHour * 60 + nowMinute >= hour * 60 + minute + FINAL_AFTER_MINUTES };
}

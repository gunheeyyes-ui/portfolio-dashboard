// Display helpers shared by every page. No DOM access.
import { finite } from "./num.js";

export { finite, numberOrNull } from "./num.js";

export const fmtNum = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });
export const fmtInt = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

export function pct(value) {
  if (!finite(value)) return "-";
  const size = fmtNum.format(Math.abs(Number(value)));
  return size === "0" ? "0%" : `${Number(value) > 0 ? "+" : "-"}${size}%`;
}

export function plainPct(value) {
  return finite(value) ? `${fmtNum.format(Number(value))}%` : "-";
}

export function price(value) {
  return Number(value) > 0 ? `${fmtInt.format(Math.round(Number(value)))}원` : "-";
}

// Korean market convention: red is up, blue is down (.up / .down in ui.css).
export function toneClass(value) {
  if (!finite(value) || Number(value) === 0) return "flat";
  return Number(value) > 0 ? "up" : "down";
}

// Colour of a value drawn with pct(): 0.04 shows as 0%, so it must not be red.
export function pctTone(value) {
  return pct(value) === "0%" ? "flat" : toneClass(value);
}

// A difference between two percentages: +1.6%p
export function gapText(value) {
  const text = pct(value);
  return text === "-" ? text : `${text}p`;
}

/** The word with the particle its last sound asks for: withParticle("상위 5", "은", "는"). */
export function withParticle(word, closed, open) {
  const last = String(word).replace(/['"]/g, "").replace(/\([^)]*\)$/, "").trim().at(-1) ?? "";
  const hangul = last.charCodeAt(0) - 0xac00;
  const isClosed = hangul >= 0 && hangul < 11172 ? hangul % 28 > 0 : /[013678lmnr]/i.test(last);
  return `${word}${isClosed ? closed : open}`;
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
}

export function naverStockUrl(code) {
  return `https://stock.naver.com/domestic/stock/${encodeURIComponent(code)}/price`;
}

export function stockLink(row, className = "stock-link") {
  return `<a class="${className}" href="${naverStockUrl(row.code)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.name)}</a>`;
}

const YMD = /^\d{4}-?(\d{2})-?(\d{2})$/;
const KST_OFFSET = 9 * 60 * 60 * 1000;

// "2026-12-29" or "20261229" -> "12월 29일"
export function dayText(date) {
  const [, month, day] = YMD.exec(date ?? "") ?? [];
  return month ? `${Number(month)}월 ${Number(day)}일` : "";
}

// Any timestamp -> "12월 29일 오후 4:03" in Korean time. Written out by hand because some
// runtimes print AM and PM for the Korean locale.
export function momentText(value) {
  const time = new Date(value ? new Date(value).getTime() + KST_OFFSET : NaN);
  if (Number.isNaN(time.getTime())) return "-";
  const hour = time.getUTCHours();
  const minute = String(time.getUTCMinutes()).padStart(2, "0");
  return `${time.getUTCMonth() + 1}월 ${time.getUTCDate()}일 ${hour < 12 ? "오전" : "오후"} ${hour % 12 || 12}:${minute}`;
}

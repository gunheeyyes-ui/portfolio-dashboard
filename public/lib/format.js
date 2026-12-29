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
const fmtMoment = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "numeric", minute: "2-digit"
});

// "2026-12-29" or "20261229" -> "12월 29일"
export function dayText(date) {
  const [, month, day] = YMD.exec(date ?? "") ?? [];
  return month ? `${Number(month)}월 ${Number(day)}일` : "";
}

// Any timestamp -> "12월 29일 오후 4:03"
export function momentText(value) {
  const time = value ? new Date(value) : null;
  return time && Number.isFinite(time.getTime()) ? fmtMoment.format(time) : "-";
}

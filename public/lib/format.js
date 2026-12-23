// Display helpers shared by every page. No DOM access.
import { finite } from "./num.js";

export { finite, numberOrNull } from "./num.js";

export const fmtNum = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });
export const fmtInt = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const fmtWon = new Intl.NumberFormat("ko-KR", { style: "currency", currency: "KRW", maximumFractionDigits: 0 });

export function pct(value) {
  if (!finite(value)) return "-";
  const n = Number(value);
  return `${n >= 0 ? "+" : ""}${fmtNum.format(n)}%`;
}

export function plainPct(value) {
  return finite(value) ? `${fmtNum.format(Number(value))}%` : "-";
}

export function price(value) {
  return Number(value) > 0 ? `${fmtInt.format(Math.round(Number(value)))}원` : "-";
}

export function won(value) {
  return finite(value) ? fmtWon.format(Math.round(Number(value))) : "-";
}

export function toneClass(value) {
  return finite(value) && Number(value) < 0 ? "negative" : "positive";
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

export function leaderTone(grade) {
  if (grade === "A") return "buy";
  if (grade === "B") return "hold";
  if (grade === "D" || grade === "계산불가") return "danger";
  return "muted";
}

export function scoreTone(score) {
  if (score >= 70) return "buy";
  if (score >= 50) return "watch";
  if (score >= 30) return "hold";
  return "muted";
}

export function confirmationBadges(row) {
  return (row.confirmation?.badges ?? [])
    .map((label) => `<span class="strategy-badge ${label === "실험: 낙주" ? "hold" : "buy"}">${escapeHtml(label)}</span>`)
    .join("");
}

export function dateTime(value) {
  return value ? new Date(value).toLocaleString("ko-KR") : "-";
}

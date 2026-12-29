// Display parts shared by the four research pages. No calculation lives here.
import { dayText, escapeHtml, finite, toneClass } from "./lib/format.js";
import { strategyName, strategyRule } from "./lib/words.js";
import { KRX_2026_HOLIDAYS } from "./strategy-quality-gate.js";

export { strategyName };

export const byId = (id) => document.getElementById(id);
export const count = (value) => Number(value || 0).toLocaleString("ko-KR");

// These pages compare close results, so they keep two decimals.
const rounded = (value) => Number(Number(value).toFixed(2));

export function pct2(value) {
  if (!finite(value)) return "-";
  const n = rounded(value);
  return n === 0 ? "0%" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

// A difference between two percentages.
export function gap2(value) {
  return finite(value) ? `${pct2(value)}p` : "-";
}

export function tone2(value) {
  return finite(value) ? toneClass(rounded(value)) : "";
}

// The past data spans three years, so its dates keep the year.
export function fullDay(value) {
  const day = dayText(value);
  return day ? `${value.slice(0, 4)}년 ${day}` : "-";
}

const subs = (lines) => [lines].flat().filter(Boolean).map((line) => `<span class="sub">${escapeHtml(line)}</span>`).join("");

/** detail adds what the strategy buys, for the long tables. */
export function nameCell(strategy, { note = "", detail = false } = {}) {
  return `<td class="l"><span class="name">${escapeHtml(strategyName(strategy.name))}</span>${subs([note, detail && strategyRule(strategy)])}</td>`;
}

export function cell(label, text, { tone = "", note = "", className = "" } = {}) {
  const value = tone ? `<span class="${tone}">${escapeHtml(text)}</span>` : escapeHtml(text);
  return `<td data-label="${escapeHtml(label)}"${className ? ` class="${className}"` : ""}>${value}${subs(note)}</td>`;
}

export function returnCell(label, value, options = {}) {
  return cell(label, pct2(value), { tone: tone2(value), ...options });
}

export function gapCell(label, value, options = {}) {
  return cell(label, gap2(value), { tone: tone2(value), ...options });
}

export function emptyRow(columns, text) {
  return `<tr><td class="empty" colspan="${columns}">${escapeHtml(text)}</td></tr>`;
}

/** The labels are in the HTML, so filling the values moves nothing. */
export function fillFacts(id, values) {
  byId(id).querySelectorAll("dd").forEach((node, index) => {
    const { text, tone = "" } = Object(values[index]) === values[index] ? values[index] : { text: values[index] };
    node.textContent = text ?? "-";
    node.className = tone;
  });
}

/** One choice out of a .seg group; onPick gets the button's dataset. */
export function wirePicker(id, onPick) {
  const buttons = [...byId(id).querySelectorAll("button")];
  for (const button of buttons) {
    button.addEventListener("click", () => {
      for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
      onPick(button.dataset);
    });
  }
}

function showFailure(text) {
  byId("loadFailure").textContent = text;
  byId("loadFailure").hidden = !text;
}

// Nothing arrived: give back the space kept for rows and stop saying "loading".
function showNothing() {
  document.body.classList.add("no-data");
  for (const node of document.querySelectorAll("td.empty, [data-none]")) {
    node.textContent = node.dataset.none || "표시할 자료가 없습니다.";
  }
}

/**
 * Loads the page now and on every press of the refresh button. what is the subject with
 * its particle ("과거 계산 결과를"). render may return a sentence about a missing part.
 */
export function runPage({ what, load, render }) {
  const button = byId("refreshBtn");
  let shown = false;
  async function refresh() {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      const data = await load();
      document.body.classList.remove("no-data");
      const missing = render(data);
      shown = true;
      showFailure(missing ?? "");
    } catch (error) {
      console.warn(error);
      if (!shown) showNothing();
      showFailure(`${what} 불러오지 못했습니다. ${shown ? "앞서 받은 자료를 보여 주는 중입니다. " : ""}위쪽 새로고침을 눌러 주세요.`);
    } finally {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  }
  button.addEventListener("click", refresh);
  return refresh();
}

/** Weekdays without a record, minus market holidays; null when the year has no holiday list. */
export function missingTradingDays(weekdays) {
  if (!weekdays?.every((date) => date.startsWith("2026-"))) return null;
  return weekdays.filter((date) => !KRX_2026_HOLIDAYS.includes(date)).length;
}

const UNCHECKED = "AUDIT_OR_LIVE_CALENDAR_UNAVAILABLE";

const GATE_REASONS = {
  SURVIVORSHIP: "지금 남아 있는 종목만 써서 계산함",
  CORPORATE_ACTION: "값이 크게 튄 가격을 확인하지 못함",
  MISSING_OOS: "실전 기록이 빠진 거래일이 있음",
  MISSING_OOS_SNAPSHOTS: "실전 기록이 빠진 거래일이 있음",
  FUTURE_LABEL: "매수와 매도 날짜 순서가 맞지 않음",
  PIT_FEATURES: "그때는 알 수 없던 정보가 섞임",
  [UNCHECKED]: "점검 자료나 거래일 달력을 확인하지 못함"
};

export function gateReasons(reasons) {
  return [...new Set(reasons.map((code) => GATE_REASONS[code] ?? code))];
}

/** The gate gives an empty list of missing days when it could not check them. */
export function gateMissingDays(gate) {
  return gate.reasons.includes(UNCHECKED) ? null : gate.missingDates.length;
}

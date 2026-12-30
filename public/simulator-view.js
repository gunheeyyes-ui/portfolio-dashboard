// Small DOM helpers shared by the modules of simulator.html.
import { dayText, finite, pct } from "./lib/format.js";
import { PASSWORD_NEEDED } from "./lib/words.js";

export function day(date) {
  return dayText(date) || "-";
}

// A difference between two returns.
export function pctPoint(value) {
  return finite(value) ? `${pct(value)}p` : "-";
}

// Stays on screen until clearFailure(), whatever else is redrawn. A refusal (403) is no
// passing failure: another try does not help.
export function showFailure(id, what, stale = false, error = null) {
  const box = document.querySelector(id);
  box.textContent = error?.status === 403 ? PASSWORD_NEEDED : `${what} 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요.${stale ? " 지금 보이는 내용은 앞서 받은 자료입니다." : ""}`;
  box.hidden = false;
}

export function clearFailure(id) {
  document.querySelector(id).hidden = true;
}

// Runs once, just before the element scrolls into view.
export function whenNear(element, run) {
  if (!element) return;
  if (!("IntersectionObserver" in globalThis)) {
    run();
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    run();
  }, { rootMargin: "500px" });
  observer.observe(element);
}

// Runs once, when a closed <details> is opened for the first time.
export function whenOpened(details, run) {
  details?.addEventListener("toggle", run, { once: true });
}

export function emptyRow(colspan, html) {
  return `<tr><td class="empty" colspan="${colspan}">${html}</td></tr>`;
}

export function factList(items) {
  return items.map(([label, value, sub = "", tone = ""]) => `
    <div><dt>${label}</dt><dd class="${tone}">${value}${sub ? `<small>${sub}</small>` : ""}</dd></div>`).join("");
}

// append keeps the rows on screen, so what was opened inside them stays open.
export function fillRows(body, rows, { shown, draw, empty, append = false }) {
  const from = append ? body.children.length : 0;
  const html = rows.slice(from, shown).map(draw).join("");
  if (append) body.insertAdjacentHTML("beforeend", html);
  else body.innerHTML = html || empty;
}

// Fills a "show more" button, or hides it when everything is on screen.
export function updateMore(button, shown, total) {
  button.hidden = shown >= total;
  button.textContent = `더 보기 (${Math.min(shown, total)}/${total})`;
}

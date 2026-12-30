// The top of the home page: what the best method of the one-year review does next.
// Also hands the market states and the exchange warnings to the shortlist below.
import { fetchJson, sharedJson } from "./lib/api.js";
import { escapeHtml } from "./lib/format.js";
import { BEST, earnedText, moneyText } from "./scoreboard-year.js";
import { marketStates, planView } from "./today-plan.js";

const page = globalThis.document;
const byId = (id) => page?.querySelector(`#${id}`);
export const kstToday = (now = Date.now()) => new Date(now + 9 * 3600_000).toISOString().slice(0, 10);

export function whyText(review) {
  const { year } = review.methods.find(({ id }) => id === BEST);
  return `지난 1년을 이 방법으로 했다면 1,000만원이 평균 ${moneyText(year.avg)}이었습니다. ${earnedText(review)} 앞으로도 번다는 뜻이 아닙니다.`;
}

export function marketsHtml(states) {
  return marketStates(states).map(({ name, above, state, gap }) =>
    `<div class="${above ? "follow" : "rest"}"><dt>${escapeHtml(name)}</dt><dd><b>${state}</b> <span>${escapeHtml(gap)}</span></dd></div>`).join("");
}

export function stocksHtml(stocks) {
  return stocks.map(({ label, names }) => `<div><dt>${escapeHtml(label)}</dt><dd>${names.map(escapeHtml).join(", ")}</dd></div>`).join("");
}

export function stepsHtml(steps) {
  return steps.map(({ when, what }) => `<li><b>${escapeHtml(when)}</b><span>${escapeHtml(what)}</span></li>`).join("");
}

/** Puts an answer of loadToday() on the page; `plan` is null while the shown data has none yet. */
export function paintToday(answer, plan, states = plan?.markets ?? answer?.trend) {
  if (!answer) {
    byId("todayTitle").textContent = "오늘 할 일을 불러오지 못했습니다";
    byId("todayReason").textContent = "잠시 뒤 저절로 다시 받습니다.";
    return;
  }
  const view = planView(plan, kstToday());
  const working = answer.plan || answer.planFailed;
  byId("todayMarkets").innerHTML = marketsHtml(states);
  byId("todayTitle").textContent = view?.title ?? (working ? "다음 할 일을 계산하고 있습니다" : "오늘 할 일을 정할 자료가 모자랍니다");
  byId("todayReason").textContent = view?.reason ?? (working ? "새 마감 자료를 기다리거나 계산하는 중입니다. 끝나면 저절로 바뀝니다." : "기록이 더 쌓이면 나타납니다.");
  byId("todaySteps").innerHTML = stepsHtml(view?.steps ?? []);
  byId("todayStocks").innerHTML = stocksHtml(view?.stocks ?? []);
  byId("todayStocks").hidden = !view?.stocks.length;
  byId("todayLate").hidden = !view?.late;
  if (view?.late) byId("todayLate").textContent = "최근 마감 자료로 다시 계산하지 못해 지난 날짜의 할 일입니다. 다음 마감 뒤에 바뀝니다.";
}

let asked = 0;
let answered = 0;

/** { plan, trend, marks, checked }; null when it could not be had or a newer answer is here. */
export async function loadToday() {
  const id = asked += 1;
  try {
    const answer = await fetchJson("/api/today", { timeoutMs: 150_000 });
    if (id < answered) return null;
    answered = id;
    return answer;
  } catch (error) {
    console.warn("[home-today]", error);
    return null;
  }
}

if (page) {
  sharedJson("/year-review.json").then((review) => { byId("todayWhy").textContent = whyText(review); })
    .catch((error) => { console.warn("[home-today]", error); byId("todayWhy").textContent = ""; });
}

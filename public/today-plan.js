// What the best method of the one-year review does next, in words: for the top of the home
// page and for the Telegram digest. Pure: no DOM, no fetch; the server imports this file too.
// `plan` is followPlan() of strategy-scoreboard.js.
import { dayText, fmtNum } from "./lib/format.js";
import { FOLLOW_STATE, marketName } from "./lib/words.js";

export const LIST_SIZE = 10;
const MARKETS = ["KOSPI", "KOSDAQ"];
const NEAR_LINE_PCT = 3;
const HOLDS = ["BUY", "SWITCH", "KEEP"];

const weekday = (date) => "일월화수목금토"[new Date(`${date}T00:00:00Z`).getUTCDay()];
export const dayWithWeekday = (date) => `${dayText(date)}(${weekday(date)})`;

// In the order they are done: selling pays for buying.
const ACTIONS = [
  ["SELL", (names) => `${names} 모두 팔기`],
  ["SWITCH", (names) => `${names} 새 목록으로 갈아타기`],
  ["BUY", (names, each) => `${names} ${LIST_SIZE}종목${each} 사기`]
];

const joined = (names) => (names.length > 1 ? "두 시장" : marketName(names[0]));

/** The market to show first: the one the method follows. */
export function firstMarket(states) {
  return !states?.KOSPI?.above && states?.KOSDAQ?.above ? "KOSDAQ" : "KOSPI";
}

export function gapWords(gapPct) {
  if (!Number.isFinite(gapPct)) return "";
  const near = Math.abs(gapPct) < NEAR_LINE_PCT ? ", 곧 바뀔 수 있음" : "";
  return `${fmtNum.format(Math.abs(gapPct))}% 차이${near}`;
}

/** The market states without those from before `date`: an old one can be the wrong way round. */
export function statesOn(trend, date) {
  return Object.fromEntries(Object.entries(trend ?? {}).filter(([, state]) => String(state?.date ?? "").replaceAll("-", "") >= date.replaceAll("-", "")));
}

/** Both markets in the order of the list: { market, name, above, state, gap }. */
export function marketStates(states) {
  const first = firstMarket(states);
  return [first, ...MARKETS.filter((market) => market !== first)]
    .filter((market) => typeof states?.[market]?.above === "boolean")
    .map((market) => {
      const { above, gapPct } = states[market];
      return { market, name: marketName(market), above, state: above ? FOLLOW_STATE.follow : FOLLOW_STATE.rest, gap: gapWords(gapPct) };
    });
}

/** The names of the plan, what goes first on top: [{ label, names }]. */
function planStocks(markets) {
  return MARKETS.flatMap((market) => {
    const { order, stocks } = markets[market];
    const keep = order === "KEEP" ? "들고 있는 종목" : "계속 가질 종목";
    return [["sell", "팔 종목"], ["buy", "살 종목"], ["keep", keep]]
      .filter(([kind]) => stocks?.[kind]?.length)
      .map(([kind, label]) => ({ label: `${marketName(market)}에서 이 방법이 ${label}`, names: stocks[kind] }));
  });
}

const EACH = "1,000만원이면 한 종목에 50만원쯤이고, 한 주가 그보다 비싼 종목은 건너뜁니다.";

/**
 * { title, reason, stocks, steps: [{ when, what }], late } — `today` is a KST date. `late` when the open
 * the plan is about has passed by a day or more: newer data did not arrive.
 */
export function planView(plan, today = "") {
  if (!plan) return null;
  const { orderDate, decisionDate, buyDate, switchDays, markets } = plan;
  const by = (...orders) => MARKETS.filter((market) => orders.includes(markets[market].order));
  const acting = ACTIONS.map(([order, words]) => [by(order), words]).filter(([names]) => names.length)
    .map(([names, words]) => words(joined(names), names.length > 1 ? "씩" : "")).join(", ");
  const holding = by(...HOLDS);
  const decision = `${dayWithWeekday(decisionDate)} 마감 뒤`;

  const title = acting ? `${dayWithWeekday(orderDate)} 아침: ${acting}`
    : holding.length ? "이 방법은 지금 그대로 들고 있습니다"
      : "지금은 사지 않고 기다립니다";
  const selling = by("SELL");
  // Above the line only a stock that could not be traded on its day is still to be sold.
  const rests = selling.some((market) => markets[market].above === false);
  const reasons = [
    ...(selling.length ? [rests ? "지수가 평균선 아래에서 마감한 시장은 팔고 쉽니다." : "앞서 팔았어야 했는데 못 판 종목을 팝니다."] : []),
    ...(by("KEEP").some((market) => markets[market].stocks?.sell?.length) ? ["거래가 멈춰 팔지 못한 종목은 거래가 다시 되는 날 아침에 팝니다."] : []),
    ...(by("BUY", "SWITCH").length ? [`시장마다 전체 돈의 절반까지, 종목마다 같은 금액으로 삽니다. ${EACH}`] : []),
    ...(by("SWITCH").length ? ["계속 가질 종목은 금액이 15% 넘게 벗어났을 때만 다시 맞춥니다. 처음 따라 하는 경우라면 계속 가질 종목도 함께 사는 것이 이 방법입니다."] : [])
  ];
  const next = `이 방법은 종목을 ${switchDays}거래일에 한 번만 정합니다. 다음은 ${decision}입니다.${holding.length ? " 아직 안 샀다면 그때까지 기다립니다." : ""}`;
  const reason = [...reasons, ...(acting ? [] : [next])].join(" ");

  const steps = [];
  if (holding.length) {
    steps.push({ when: `${dayWithWeekday(decisionDate)}까지`, what: `${holding.length > 1 ? "코스피나 코스닥" : marketName(holding[0])} 지수가 평균선 아래에서 마감하면 다음 날 아침 그 시장 종목만 모두 팔기` });
  }
  if (!holding.length && !acting) steps.push({ when: "그때까지", what: "할 일이 없습니다" });
  steps.push({ when: decision, what: `레이더가 평균선 위에서 마감한 시장의 ${LIST_SIZE}종목을 정합니다. 저녁에 여기서 확인하면 됩니다` });
  steps.push({
    when: `${dayWithWeekday(buyDate)} 아침`,
    what: holding.length ? "평균선 위인 시장은 전체 돈의 절반씩 새 목록으로 맞추기. 아래인 시장은 모두 팔고 쉬기" : `정해진 시장마다 전체 돈의 절반으로 ${LIST_SIZE}종목을 똑같이 나눠 사기. ${EACH} 정해진 시장이 없으면 계속 쉬기`
  });
  return { title, reason, stocks: planStocks(markets), steps, late: Boolean(today) && today > orderDate };
}

/** What the list of one market is for, under its heading. */
export function listNote(plan, market, above = plan?.markets?.[market]?.above) {
  if (above === false) return "평균선 아래라 이 방법은 사지 않고 쉽니다. 참고로만 봅니다.";
  if (above === undefined) return "지수 자료를 받지 못해 살지 쉴지 알 수 없습니다.";
  if (!plan) return "이 방법이 따라가는 시장입니다.";
  const { order } = plan.markets[market];
  if (["BUY", "SWITCH"].includes(order)) return `${dayWithWeekday(plan.basis)} 마감 순위로 정한 살 종목은 맨 위에 있습니다. 이 목록은 지금 순위라 다를 수 있습니다.`;
  if (order === "SELL") return "이 방법은 이 시장 종목을 팝니다. 참고로만 봅니다.";
  const decision = `${dayWithWeekday(plan.decisionDate)} 마감`;
  return order === "KEEP" ? `지금 순위라 들고 있는 종목과 다를 수 있습니다. 순위가 바뀌어도 ${decision}까지는 바꾸지 않습니다.` : `아직 사지 않습니다. 지금 정한다면 이 종목들이고, 실제로는 ${decision} 순위로 정합니다.`;
}

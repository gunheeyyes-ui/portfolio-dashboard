import assert from "node:assert/strict";
import test from "node:test";
import { firstMarket, gapWords, listNote, marketStates, planView, statesOn } from "./public/today-plan.js";
import { marketsHtml, stepsHtml, stocksHtml, whyText } from "./public/home-today.js";
import { followPlan } from "./strategy-scoreboard.js";
import { oddsText, riskText } from "./public/scoreboard-year.js";
import { readFileSync } from "node:fs";

const market = (order, above = order !== "NONE" && order !== "SELL", gapPct = above ? 5 : -5) => ({ order, above, gapPct, held: ["KEEP", "SELL", "SWITCH"].includes(order) });
const plan = (KOSPI, KOSDAQ, dates = {}) => ({ basis: "2026-12-30", orderDate: "2027-01-04", decisionDate: "2027-01-05", buyDate: "2027-01-06", switchDays: 10, ready: true, ...dates, markets: { KOSPI, KOSDAQ } });

test("waiting: says why, then the day to decide and the day to buy", () => {
  const view = planView(plan(market("NONE"), market("NONE", true, 0.9)), "2026-12-31");
  assert.equal(view.title, "지금은 사지 않고 기다립니다");
  assert.equal(view.reason, "이 방법은 종목을 10거래일에 한 번만 정합니다. 다음은 1월 5일(화) 마감 뒤입니다.");
  assert.deepEqual(view.steps.map(({ when }) => when), ["그때까지", "1월 5일(화) 마감 뒤", "1월 6일(수) 아침"]);
  assert.match(view.steps[1].what, /레이더가 .*정합니다/, "the reader does not have to pick");
  assert.match(view.steps[2].what, /전체 돈의 절반으로 10종목을 똑같이 나눠 사기.*한 종목에 50만원.*없으면 계속 쉬기/);
  assert.deepEqual(view.stocks, []);
  assert.deepEqual([view.late, planView(plan(market("NONE"), market("NONE")), "2027-01-05").late], [false, true]);
});

test("an order names the market, sells first, and says how much", () => {
  const view = planView(plan(market("SELL"), market("BUY")));
  assert.equal(view.title, "1월 4일(월) 아침: 코스피 모두 팔기, 코스닥 10종목 사기");
  assert.match(view.reason, /전체 돈의 절반까지/);
  assert.match(planView(plan(market("BUY"), market("BUY"))).title, /두 시장 10종목씩 사기$/);
  assert.match(planView(plan(market("SELL"), market("NONE"))).reason, /평균선 아래에서 마감한 시장은 팔고 쉽니다/);
  assert.match(planView(plan(market("SELL"), market("BUY"))).reason, /팔고 쉽니다\. 시장마다/, "both reasons");
  assert.match(planView(plan(market("SELL", true, 1), market("NONE"))).reason, /앞서 팔았어야 했는데 못 판/);
});

test("holding: keep, and the rule that would end it", () => {
  const view = planView(plan(market("KEEP"), market("NONE")));
  assert.equal(view.title, "이 방법은 지금 그대로 들고 있습니다");
  assert.match(view.reason, /아직 안 샀다면 그때까지 기다립니다/);
  assert.match(view.steps[0].what, /코스피 지수가 평균선 아래에서 마감하면 다음 날 아침 그 시장 종목만 모두 팔기/);
  assert.equal(view.steps[0].when, "1월 5일(화)까지");
  assert.match(planView(plan(market("KEEP"), market("KEEP"))).steps[0].what, /^코스피나 코스닥 지수가/, "each market on its own");
  assert.match(view.steps.at(-1).what, /절반씩 새 목록으로 맞추기\. 아래인 시장은 모두 팔고 쉬기/);
});

test("without a plan there are no invented words", () => {
  assert.equal(planView(null), null);
  assert.match(listNote(null, "KOSPI"), /알 수 없습니다/);
  assert.match(listNote(null, "KOSPI", false), /평균선 아래라/);
  assert.equal(marketsHtml(null), "");
});

test("the followed market comes first, and closeness to the line is said", () => {
  const states = { KOSPI: market("NONE"), KOSDAQ: market("NONE", true, 0.9) };
  assert.equal(firstMarket(states), "KOSDAQ");
  assert.equal(firstMarket({ KOSPI: { above: true }, KOSDAQ: { above: true } }), "KOSPI");
  assert.equal(firstMarket(undefined), "KOSPI");
  assert.deepEqual(marketStates(states).map(({ name, state }) => [name, state]), [["코스닥", "평균선 위"], ["코스피", "평균선 아래"]]);
  assert.equal(gapWords(0.9), "0.9% 차이, 곧 바뀔 수 있음");
  assert.equal(gapWords(null), "");
});

test("the list says whether it is bought, kept or only for reference", () => {
  const note = (item) => listNote(plan(item, market("NONE")), "KOSPI");
  assert.match(note(market("BUY")), /12월 30일\(수\) 마감 순위로 정한 살 종목은 맨 위에 있습니다/);
  assert.match(note(market("KEEP")), /들고 있는 종목과 다를 수 있습니다.*1월 5일\(화\) 마감까지는 바꾸지 않습니다/);
  assert.match(note(market("NONE", true)), /실제로는 1월 5일\(화\) 마감 순위로 정합니다/);
  assert.match(note(market("SELL")), /참고로만/);
});

test("the page says the money, the bad year and that it is over", () => {
  const review = JSON.parse(readFileSync(new URL("./public/year-review.json", import.meta.url), "utf8"));
  assert.match(whyText(review), /평균 1,577만원.*5월까지 났고, 7월 뒤로는 대부분 현금.*앞으로도 번다는 뜻이 아닙니다/);
  assert.equal(stepsHtml([{ when: "<a>", what: "b" }]), "<li><b>&lt;a&gt;</b><span>b</span></li>");
});

test("the bad news stands on the home page in plain sight, with the numbers of the review", () => {
  const review = JSON.parse(readFileSync(new URL("./public/year-review.json", import.meta.url), "utf8"));
  const home = readFileSync(new URL("./public/index.html", import.meta.url), "utf8");
  assert.match(riskText(review), /818만원.*2010~2019년.*767만원으로 줄었습니다/);
  assert.ok(home.includes(`<span id="todayRisk">${riskText(review)}</span>`), "written by hand, so it must be renewed with the review");
  assert.match(oddsText(review), /100번 중 18번은 손해/);
  assert.ok(home.includes(`class="today-odds">${oddsText(review)}</p>`));
  assert.ok(home.indexOf('id="todayRisk"') < home.indexOf('id="picks"'));
});

test("what to sell, buy and keep is told by name", () => {
  const stocks = (sell, buy, keep) => ({ sell, buy, keep });
  const view = planView(plan({ ...market("SWITCH"), stocks: stocks(["가"], ["나"], ["다", "라"]) }, { ...market("KEEP"), stocks: stocks([], [], ["마"]) }));
  assert.deepEqual(view.stocks.map(({ label }) => label), ["팔", "살", "계속 가질"].map((what) => `코스피에서 이 방법이 ${what} 종목`).concat("코스닥에서 이 방법이 들고 있는 종목"));
  assert.match(view.reason, /처음 따라 하는 경우라면 계속 가질 종목도/);
  const halted = planView(plan({ ...market("KEEP"), stocks: stocks(["가"], [], ["나"]) }, market("NONE")));
  assert.match(halted.reason, /거래가 다시 되는 날 아침에 팝니다\. 이 방법은 종목을/);
  assert.equal(stocksHtml([{ label: "x", names: ["<b>", "나"] }]), "<div><dt>x</dt><dd>&lt;b&gt;, 나</dd></div>");
});

test("the days of the plan are trading days", () => {
  const follow = { valuedDate: "2026-12-30", switchDays: 20, above: { KOSPI: false, KOSDAQ: true }, rest: { holding: { KOSPI: false, KOSDAQ: false }, held: { KOSPI: [], KOSDAQ: [] }, orders: { KOSPI: "NONE", KOSDAQ: "NONE" } } };
  const trend = { KOSPI: { date: "20261230", gapPct: -14.9 }, KOSDAQ: { date: "20261229", gapPct: 0.9 } };
  const days = (sessionsLeft, lastSession = "20261230", openDays = undefined) => {
    const { basis, orderDate, decisionDate, buyDate } = followPlan({ lastSession, sessionsLeft }, follow, trend, openDays);
    return [basis, orderDate, decisionDate, buyDate];
  };
  assert.deepEqual(days(2), ["2026-12-30", "2027-01-04", "2027-01-05", "2027-01-06"]);
  assert.deepEqual(days(0), ["2026-12-30", "2027-01-04", "2027-01-04", "2027-01-05"]);
  assert.deepEqual(days(0, "20270104"), ["2026-12-30", "2027-01-04", "2027-01-04", "2027-01-05"], "a session without a record yet decides");
  assert.deepEqual(days(2, "20261230", { "2027-01-05": false }), ["2026-12-30", "2027-01-04", "2027-01-06", "2027-01-07"], "a holiday declared later");
  const { markets } = followPlan({ lastSession: "20261230", sessionsLeft: 2 }, follow, trend);
  assert.deepEqual([markets.KOSPI.gapPct, markets.KOSDAQ.gapPct], [-14.9, null], "a gap of another day is not shown");
  assert.equal(followPlan({}, null, trend), null);
});

test("without the index close of the day the plan is not ready", () => {
  const follow = { valuedDate: "2026-12-30", switchDays: 20, above: {}, rest: { holding: {}, held: { KOSPI: [], KOSDAQ: [] }, orders: { KOSPI: "NONE", KOSDAQ: "NONE" } } };
  const ready = (KOSPI, KOSDAQ) => followPlan({ lastSession: "20261230", sessionsLeft: 2 }, follow, { KOSPI: KOSPI && { date: KOSPI }, KOSDAQ: KOSDAQ && { date: KOSDAQ } }).ready;
  assert.deepEqual([ready("20261230", "20261230"), ready("20261230", "20261229"), ready("20261230", null)], [true, false, false]);
  const index = { KOSPI: { date: "20261230" }, KOSDAQ: { date: "20261230" } };
  assert.equal(followPlan({ lastSession: "20261230", sessionsLeft: 2, opensMissing: true }, follow, index).ready, false, "the evaluation of the day before failed");
  assert.deepEqual(Object.keys(statesOn({ KOSPI: { date: "20261229" }, KOSDAQ: { date: "20261230" }, X: null }, "2026-12-30")), ["KOSDAQ"]);
});

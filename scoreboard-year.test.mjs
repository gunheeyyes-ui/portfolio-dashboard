import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bestLine } from "./public/home-best.js";
import { METHOD_NAMES } from "./public/lib/words.js";
import { BEST, YEAR_COLUMNS, barsHtml, betterYears, chanceHtml, chanceText, followedHtml, followedText, followHtml, followText, headline, higherText, moneyText, monthsHtml, neverSure, peakText, startMonthsHtml, strategiesHtml, trendHtml, wideText, yearAnswer, yearsHtml, yearsText } from "./public/scoreboard-year.js";

const review = JSON.parse(readFileSync(new URL("./public/year-review.json", import.meta.url), "utf8"));
const page = readFileSync(new URL("./public/scoreboard.html", import.meta.url), "utf8");
const of = (id) => review.methods.find((item) => item.id === id);
const state = (gapPct) => ({ date: "20261230", close: 100, average: 100, gapPct, above: gapPct > 0 });

test("the numbers still say what the headline on the page says", () => {
  const [january, may] = ["202601", "202605"].map((month) => review.startMonths.find(([name]) => name === month));
  assert.equal(january[2], january[1], "every start in January won");
  assert.equal(may[3], may[1], "every start in May lost");
  assert.match(headline(review), /1월에 시작했다면 벌었고, 5월에 시작했다면 잃었습니다/);
  assert.ok(page.includes(`<h2 id="yearTitle">${headline(review)}</h2>`), "the page starts with the same heading");
  assert.match(yearAnswer(review), /반등 우선은 1등이 아니었습니다.*6개 가운데 다섯째.*1주 단위로만 살 수 있는 실제 계좌라면 평균 1,502만원/);
  assert.ok(of("rebound").year.avg < of(BEST).year.avg);
  assert.ok(of(BEST).long.winPct < 100 && of(BEST).long.worstPct < 0, "no method won every year");
  assert.deepEqual(betterYears(review), ["2022", "2026"]);
  assert.match(yearsText(review), /7년 가운데 5년은 오히려 덜 벌었습니다. 대신 2022년에는 -35.0%를 -3.3%로 줄였습니다. 2025년까지 6년을 이으면 쉬나 쉬지 않으나 비슷했고/);
  assert.match(higherText(review), /핵심 후보 \+71.0%/, "higher results are named, not hidden");
  for (const { id, long } of review.methods) assert.ok(long.mddPct <= long.worstPct, `${id}: the largest fall is at least the worst year`);
  assert.match(neverSure(review), /무조건 버는 방법은 없었습니다/);
});

test("every compared way of following has a name and complete numbers", () => {
  for (const { id, year, long } of review.methods) {
    assert.ok(METHOD_NAMES[id], id);
    assert.ok(year.min <= year.avg && year.avg <= year.max, id);
    assert.equal(Object.keys(long.years).length, 7);
  }
  for (const id of YEAR_COLUMNS) assert.ok(of(id));
  for (const html of [barsHtml(review), chanceHtml(review), yearsHtml(review), strategiesHtml(review), yearAnswer(review), monthsHtml(review), peakText(review), startMonthsHtml(review), chanceText(review), yearsText(review), wideText(review), higherText(review)]) assert.doesNotMatch(html, /undefined|NaN|null/);
});

test("money is what 1,000만원 became", () => {
  assert.deepEqual([moneyText(0), moneyText(65.7), moneyText(-23.6)], ["1,000만원", "1,657만원", "764만원"]);
});

test("the home line names the state of each market, and stays silent when unknown", () => {
  assert.match(bestLine(review, { trend: { KOSPI: state(-5), KOSDAQ: state(1) } }), /^지금 코스피는 <b>쉬는 구간<\/b>, 코스닥은 <b>따라가는 구간<\/b>입니다\. /);
  assert.match(bestLine(review, { trend: { KOSPI: state(-5), KOSDAQ: state(-1) } }), /두 시장 모두 <b>쉬는 구간<\/b>입니다\(.*현금으로 기다림\)/);
  assert.doesNotMatch(bestLine(review, {}), /지금/);
});

test("a market near its average is said to be close to changing", () => {
  const html = trendHtml({ KOSPI: state(-15), KOSDAQ: state(0.9) });
  assert.equal(html.match(/경계에 가까워/g).length, 1);
  assert.match(trendHtml(undefined), /아직 알 수 없습니다/);
  assert.match(followedHtml(null, null), /고른 종목이 없습니다/);
});

test("the account since the first record says what is real about it", () => {
  const result = { returnPct: 0, maxDrawdownPct: 0, bought: false, oldPrices: 0, holding: { KOSPI: false, KOSDAQ: false } };
  const follow = {
    startDate: "2026-08-24", valuedDate: "2026-12-23", recordedDays: 71, sessions: 84, daysToSwitch: 6, rest: result,
    always: { ...result, returnPct: -23, bought: true, oldPrices: 2, holding: { KOSPI: true, KOSDAQ: false } },
    index: { KOSPI: { returnPct: -22, maxDrawdownPct: -33.7 }, KOSDAQ: null }
  };
  assert.match(followText(follow), /84거래일 가운데 기록이 남은 71일.*한 번도 사지 않은.*실제로 지켜 낸 성적은 아닙니다.*2종목은 며칠 전 가격/);
  assert.doesNotMatch(followText({ ...follow, rest: { ...result, bought: true } }), /한 번도 사지 않은/);
  const html = followHtml(follow);
  assert.match(html, /모두 현금[^]*-23\.0%[^]*코스피만 주식/);
  assert.doesNotMatch(html, /undefined|NaN|null/);
  assert.match(followHtml(null), /아직 보여 줄 성적이 없습니다/);
});

test("the list says when the method would not buy it", () => {
  const followed = { signalDate: "2026-12-30", rows: [] };
  assert.match(followedText(followed, { KOSPI: state(-5), KOSDAQ: state(-1) }), /두 시장 모두 쉬는 구간이라 이 방법대로면 지금은 사지 않습니다/);
  assert.match(followedText(followed, { KOSPI: state(-5), KOSDAQ: state(1) }), /코스피는 쉬는 구간이라/);
  assert.doesNotMatch(followedText(followed, { KOSPI: state(5), KOSDAQ: state(1) }), /쉬는/);
});

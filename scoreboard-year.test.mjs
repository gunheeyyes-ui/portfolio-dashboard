import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FOLLOW_SWITCH_DAYS } from "./follow-account.js";
import { METHOD_NAMES } from "./public/lib/words.js";
import { BEST, YEAR_COLUMNS, barsHtml, betterYears, chanceHtml, chanceText, followHtml, followText, higherText, indexTestHtml, indexText, moneyText, monthsHtml, neverSure, peakText, startMonthsHtml, strategiesHtml, wideText, yearAnswer, yearFacts, yearFactsHtml, yearsHtml, yearsText } from "./public/scoreboard-year.js";

const review = JSON.parse(readFileSync(new URL("./public/year-review.json", import.meta.url), "utf8"));
const page = readFileSync(new URL("./public/scoreboard.html", import.meta.url), "utf8");
const of = (id) => review.methods.find((item) => item.id === id);

test("the numbers still say what the headline on the page says", () => {
  const [january, june] = ["202601", "202606"].map((month) => review.startMonths.find(([name]) => name === month));
  assert.equal(january[2], january[1], "every start in January won");
  assert.equal(june[3], june[1], "every start in June lost");
  assert.ok(page.includes('<h2 id="yearTitle">벌 때가 더 많았지만, 무조건 버는 방법은 아니었습니다.</h2>'));
  assert.deepEqual(yearFacts(review).map(([, figure]) => figure), ["1,577만원", "100번 중 82번", "-18.2%"]);
  assert.match(yearAnswer(review), /5월까지 났고, 7월 뒤로는 대부분 현금으로 쉬었습니다\. 2026년 12월 30일에 규칙을 고쳐 다시 계산.*고치기 전 규칙으로는 평균 1,502만원.*100번 중 74번.*-28\.7%/);
  assert.ok(of("rebound").year.avg < of(BEST).year.avg);
  assert.ok(of(BEST).long.winPct < 100 && of(BEST).long.worstPct < 0, "no method won every year");
  assert.deepEqual(betterYears(review), ["2022", "2023", "2024", "2026"]);
  assert.match(yearsText(review), /7년 가운데 3년은 오히려 덜 벌었습니다. 대신 2022년에는 -40.6%를 -4.4%로 줄였습니다/);
  assert.match(higherText(review), /주도 순위 상위 1 \+73.8%/, "higher results are named, not hidden");
  for (const { id, long } of review.methods) assert.ok(long.mddPct <= long.worstPct, `${id}: the largest fall is at least the worst year`);
  assert.match(neverSure(review), /1월에 시작해 12월 말까지 했다면 모두 벌었지만, 6월에 시작했다면 모두 잃었습니다.*1,000만원이 767만원으로 줄었습니다\(들고만 있었다면 1,296만원\)/);
  assert.match(chanceText(review), /쉬지 않고 계속 산 쪽이 더 벌었고\(\+16.5%, 쉬면 \+15.3%\), 쉬는 쪽은 크게 잃는 일이 적었습니다/);
  assert.match(indexText(review), /1990~1999년, 2000~2009년에 쉬는 쪽이 나았습니다.*2010~2019년에는 쉬는 쪽이 1,000만원을 코스피에서 767만원, 코스닥에서 645만원으로 줄였습니다/, "the decade in which the rule lost is named");
  assert.equal(review.holdDays, FOLLOW_SWITCH_DAYS, "the page and the account follow the same rule");
  const poor = review.strategies.filter((item) => item.poor).map(({ id }) => id);
  assert.ok(poor.includes("REBOUND_READY") && poor.includes("RANKING_V2_TOP10"));
  assert.ok(!poor.includes("CAFE") && !poor.some((id) => /^LEADER_TOP/.test(id)), "no data is not a bad result");
  assert.match(page, /매수 추천이 아닙니다/);
});

test("every compared way of following has a name and complete numbers", () => {
  for (const { id, year, long } of review.methods) {
    assert.ok(METHOD_NAMES[id], id);
    assert.ok(year.min <= year.avg && year.avg <= year.max, id);
    assert.equal(Object.keys(long.years).length, 7);
  }
  for (const id of YEAR_COLUMNS) assert.ok(of(id));
  for (const html of [indexTestHtml(review), barsHtml(review), chanceHtml(review), yearsHtml(review), strategiesHtml(review), yearAnswer(review), yearFactsHtml(review), monthsHtml(review), peakText(review), startMonthsHtml(review), chanceText(review), yearsText(review), wideText(review), higherText(review)]) assert.doesNotMatch(html, /undefined|NaN|null/);
});

test("money is what 1,000만원 became", () => {
  assert.deepEqual([moneyText(0), moneyText(65.7), moneyText(-23.6)], ["1,000만원", "1,657만원", "764만원"]);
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

test("every place on the page that waits for data is filled by the script", () => {
  const page = readFileSync(new URL("./public/scoreboard.html", import.meta.url), "utf8");
  const script = readFileSync(new URL("./public/scoreboard.js", import.meta.url), "utf8");
  const ids = [...page.matchAll(/ id="([A-Za-z]+)"/g)].map((match) => match[1]).filter((id) => !["yearTitle", "method", "refreshBtn", "themeBtn", "loadFailure"].includes(id));
  assert.ok(ids.includes("indexTest"));
  assert.deepEqual(ids.filter((id) => !script.includes(`"${id}"`)), []);
});

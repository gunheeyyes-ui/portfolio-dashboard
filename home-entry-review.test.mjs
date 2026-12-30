import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { buildHomeCandidates, overheatedOut } from "./public/home-candidates.js";
import { isOverheated } from "./public/lib/overheat.js";
import { followList } from "./follow-account.js";
import { freshnessView } from "./public/home-candidate-freshness.js";
import { basisText, marketFacts, noteWords, reasonHtml, renderDetail, renderShortlist, renderShortlistRow, summaryHtml, whyHtml } from "./public/index-entry-review-core.js";

const read = (path) => readFileSync(new URL(`./public/${path}`, import.meta.url), "utf8");
const html = read("index.html");
const css = read("css/index.css");

const candidate = {
  code: "000001", name: "테스트<전자>", market: "KOSPI", position: 3,
  price: 10000, changeRate: 1.2, changeRate3d: -3, drawdownFromHighPct: -7.5,
  leaderScore: 91, leaderGrade: "A", leaderRank: 3, timingScore: 40, rs20: 88,
  strategyCount: 7, axisCount: 3, rankingV2Tier: 3, rankingV2Rank: 4, scoutRank: 12,
  scoutRiskScore: 15, scoutStabilizeScore: 100,
  minerviniPass: true, cafePass: true, seMomentum: true, sePeak: true, seValue: true
};

const text = (markup) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const source = (tone, label, simCategory = {}) => ({ combined: { tone, label }, simCategory, scout: { status: "관찰 목록" }, confirmation: { reboundState: { key: "ready", label: "반등 1차후보" } } });
const kept = { status: "MAINTAIN", streakTradingDays: 18, previousLeaderRank: 5, previousSignalDate: "2026-12-28" };
const meta = { earliestSignalDate: "2026-08-24" };

test("what to do comes first, then the shortlist, then the market explorer, with one detail view and one glossary", () => {
  assert.ok(html.indexOf('id="todayTitle"') < html.indexOf('id="picksTitle"'));
  assert.equal(html.match(/<h1/g).length, 1);
  assert.match(html, /<ol id="homeEntryCandidates"/);
  assert.equal(html.match(/id="pickDetail"/g).length, 1);
  assert.ok(html.indexOf("homeEntryCandidates") < html.indexOf('<details id="explorer"'));
  assert.ok(html.indexOf('<details id="explorer"') < html.indexOf('id="portfolioArea"'));
  const help = html.slice(html.indexOf("picks-help"), html.indexOf('<details id="explorer"'));
  for (const words of ["최근 2년의 가장 높은 종가",
    "기본 70점", "반등 30점", "위험 65 이상", "40점 이상만 순위", "직전 확정 거래일과 비교"]) {
    assert.ok(help.includes(words), words);
  }
});

test("every asset index.html names exists", () => {
  for (const [, path] of html.matchAll(/(?:href|src)="\/([\w./-]+\.(?:js|css))"/g)) {
    assert.ok(existsSync(new URL(`./public/${path}`, import.meta.url)), path);
  }
});

test("a row says what, how much and why", () => {
  const row = renderShortlistRow({ ...candidate, ...marketFacts(source("hold", "관망", { label: "관심 관찰" })) });
  assert.match(row, /<button class="pick" type="button" aria-expanded="false" aria-controls="pickDetail">/);
  assert.match(row, /테스트&lt;전자&gt;/);
  assert.match(text(row), /^3 테스트&lt;전자&gt; 10,000원 오늘 \+1\.2%$/);
  assert.match(row, /pick-change up/);
  assert.match(renderShortlistRow({ ...candidate, changeRate: 0 }), /pick-change flat"><span class="sr-only">오늘 <\/span>0%/);
});

test("진입판정 is the simulator's, and the detail view shows it", () => {
  const verdict = (row) => marketFacts(row).verdict;
  const highRisk = marketFacts(source("danger", "매수보류", { actionable: true, label: "분할 후보" }));
  assert.deepEqual(highRisk.verdict, { label: "분할 후보", tone: "strong" }, "진입판정 is the simulator's verdict");
  const overheat = marketFacts(source("danger", "추격주의", { tone: "danger", label: "추격주의" }));
  assert.deepEqual(overheat.verdict, { label: "추격 주의", tone: "caution" });
  assert.deepEqual(verdict(source("buy", "종합 분할후보", { actionable: true, label: "분할 후보" })), { label: "분할 후보", tone: "strong" });
  assert.deepEqual(verdict(source("hold", "관망", { label: "관심 관찰" })), { label: "관심 관찰" }, "the word the simulator shows");
  assert.match(text(renderDetail({ ...candidate, ...marketFacts(source("hold", "관망", { label: "관심 관찰" })) })), /진입판정 관심 관찰 모의투자가 쓰는 다른 기준.*진입 타이밍 관망 40/);
  assert.match(renderDetail({ ...candidate, ...marketFacts(source("danger", "매수보류", { tone: "danger", label: "매수보류" })) }), /class="chip caution">매수 보류</);
});

test("notes of the server lose their shorthand", () => {
  assert.equal(noteWords("R2 여유 부족"), "위쪽 저항선까지 여유가 적음");
  assert.equal(noteWords("RSI 과열"), "단기 과열");
  for (const note of ["급락 후 회복 부족이라 신규매수/물타기 보류", "물타기 금지", "강수급 낙주", "수급우호 2/3", "외/기 연속 눌림", "낙주 반등확인", "낙주반등 확인", "낙주 확인", "낙주 대기", "큰손 주도율 양호",
    "손실 구간이라 물타기 근거 필요", "급락 후 VWAP 회복, 외/기관 연속수급 확인. 1~3일 단기만"]) {
    assert.doesNotMatch(noteWords(note), /[A-Z/]|물타기|낙주|큰손|외\/기/, note);
  }
});

test("a row says only what changed and what the exchange warns of", () => {
  assert.equal(reasonHtml(candidate, kept, meta), "18일째 목록에 있음");
  assert.match(reasonHtml(candidate, { status: "NEW" }, meta), /^<span class="chip">새로 들어옴<\/span> $/);
  assert.match(reasonHtml(candidate, { status: "REENTRY" }, meta), /chip">돌아옴</);
  assert.match(reasonHtml({ ...candidate, marks: ["투자경고"] }), /chip caution">투자경고</);
  assert.match(reasonHtml({ ...candidate, unchecked: true }), /투자경고인지 확인 전/, "not checked does not look clean");
  assert.match(reasonHtml({ ...candidate, quoteFailed: true }), /chip caution">이전 가격</);
});

test("nothing is called new without earlier records", () => {
  assert.equal(freshnessView({ status: "NEW" }, {}).chip, undefined);
  assert.doesNotMatch(reasonHtml(candidate, { status: "NEW" }, {}), /새로 들어옴/);
});

test("the detail view keeps every figure of the old table", () => {
  const detail = text(renderDetail({ ...candidate, axisLabels: ["주도", "RS", "CAFE/MTT"], foreignStreak: 5, instStreak: 0, liquidityScore: 50, ...marketFacts(source("hold", "관망")),
    judgement: "매수 핵심 조건은 아직 부족 · 연속 외5·기0 · VWAP/5일선 위", reasons: ["3일 -3%", "VWAP 위", "수급점수 69점"] }, { item: kept, meta }));
  for (const words of ["코스피 000001", "10,000원 +1.2%", "3일 등락 -3.0%", "거래강도 50", "주도 순위 3위, 12월 28일 5위에서 오름", "전략 7개, 계열 3개 통과: 주도력, 상대강도, 눌림목이나 장기추세",
    "18거래일째", "주도력 A등급 91", "상대강도 88", "진입 타이밍 관망 40", "하락 멈춤 100", "위험 낮을수록 좋음 15", "2년 고점 대비 -7.5%", "외국인 5일 연속 순매수", "기관 연속 순매수 없음",
    "반등 우선 3단계, 4위", "반등 화면 순위 12위", "반등 상태 반등 1차 후보", "반등 매수 단계 지켜보기", "진입판정 관망", "눌림목(CAFE) 통과", "장기추세(MTT) 통과", "스탁이지 모멘텀, 피크, 밸류",
    "매수 핵심 조건은 아직 부족", "당일 평균가와 5일선보다 위, 수급 점수 69점"]) {
    assert.ok(detail.includes(words), words);
  }
  assert.doesNotMatch(detail, /Leader|VWAP|RS|·/);
  assert.match(renderDetail(candidate), /href="https:\/\/stock\.naver\.com\/domestic\/stock\/000001\/price"/);
  assert.match(text(renderDetail({ ...candidate, rs20: null, rankingV2Tier: null, rankingV2Rank: null })), /상대강도 - .*반등 우선 - /);
});

test("the two markets are set apart, each with what the method does there", () => {
  const other = { ...candidate, code: "000002", market: "KOSDAQ", position: 1 };
  const states = { KOSPI: { above: false }, KOSDAQ: { above: true } };
  const list = renderShortlist([other, { ...other, position: 2 }, candidate], null, states);
  assert.equal(list.match(/<li class="picks-group/g).length, 2);
  assert.match(text(list), /^코스닥 2종목 평균선 위 .*코스피 1종목 평균선 아래 평균선 아래라 이 방법은 사지 않고 쉽니다/);
  assert.equal(list.match(/class="rest-row"/g).length, 1, "the market at rest is folded");
  assert.match(list, /<button class="picks-more" type="button" aria-expanded="false">코스피 1종목<\/button>/);
  assert.doesNotMatch(renderShortlist([candidate], null, { KOSPI: { above: false }, KOSDAQ: { above: false } }), /rest-row|picks-more/);
  assert.doesNotMatch(renderShortlist([candidate]), /undefined|null/);
  assert.match(whyHtml(candidate), /코스피 시총 100위 안에서 주도 순위 3번째/);
});

test("the line under the title names the basis and counts what changed", () => {
  const closed = { marketDataAsOf: "2026-12-29", asOf: "2026-12-29T07:00:00Z", cloud: { dataMode: "EOD_FULL" } };
  const intraday = { marketDataAsOf: "2026-12-28", asOf: "2026-12-29T02:45:00Z", cloud: { dataMode: "INTRADAY_PARTIAL" } };
  assert.equal(basisText(closed), "12월 29일 마감 기준");
  assert.equal(basisText(intraday), "12월 28일 마감 순위에 오전 11:45 가격");
  assert.equal(basisText({ ...intraday, marketDataAsOf: "2026-12-29" }), "12월 29일 장중 잠정 순위에 오전 11:45 가격");
  const holiday = (cloud) => basisText({ ...intraday, cloud: { ...cloud, closedToday: { reason: "연말 휴장", lastSession: "2026-12-30" } } });
  assert.equal(holiday({ dataMode: "EOD_FULL", marketDataAsOf: "2026-12-30" }), "오늘은 휴장일입니다(연말 휴장). 12월 30일 종가입니다.");
  assert.equal(holiday({ dataMode: "INTRADAY_PARTIAL", marketDataAsOf: "2026-12-29" }), "오늘은 휴장일입니다(연말 휴장). 12월 30일 종가를 아직 받지 못했습니다. 위쪽 새로고침을 누르면 받습니다.");
  const rows = [candidate, candidate, { ...candidate, changeRate: -2 }, { ...candidate, changeRate: 0 }];
  assert.equal(text(summaryHtml(rows, closed, null)), "12월 29일 마감 기준");
  const failed = text(summaryHtml(rows, closed, { failed: true }));
  assert.match(failed, /지난 기록을 받지 못해 새로 들어온 종목은 알 수 없음/);
  assert.equal(text(summaryHtml(rows, closed, meta)), "12월 29일 마감 기준");
  assert.match(text(summaryHtml([{ ...rows[0], marks: ["투자경고"] }], closed, meta)), /표시가 있어도 이 방법은 빼지 않습니다/);
  assert.equal(text(summaryHtml([], closed, null)), "12월 29일 마감 기준");
});

test("candidate selection is pure and tolerates an empty payload", () => {
  assert.equal(typeof globalThis.document, "undefined");
  assert.deepEqual(buildHomeCandidates({ rows: { KOSPI: [], KOSDAQ: [] } }), []);
  assert.doesNotMatch(read("home-candidates.js"), /\b(document|window|localStorage)\.|\bfetch\(/);
});

test("the list is the one the one-year review followed", () => {
  const rows = Object.fromEntries(["KOSPI", "KOSDAQ"].map((market, side) => [market, Array.from({ length: 16 }, (_, index) => ({
    code: String(100000 + side * 100 + index), name: `s${index}`, market, price: 1000, changeRate: 1, live: true, quote: { price: 1000, changeRate: 1 },
    // Two stocks are ranked for their turnover only, so they have no rs20.
    leader: { rank: index + 1, score: 90 - index, grade: "A" }, scout: { rs20: index % 7 === 2 ? null : 80, ret5: index === 1 ? 70 : 3, ret15: index === 12 ? 120 : 5, riskScore: 10, stabilizeScore: 50 }, combined: {}, confirmation: {}, strategy: { flags: {} }, supply: {}, indicators: {}
  }))]));
  const list = buildHomeCandidates({ rows }, "KOSDAQ");
  const records = Object.values(rows).flat().map((row) => ({ market: row.market, code: row.code, factors: { leaderRank: row.leader.rank, rs20: row.scout.rs20, overheated: isOverheated(row.scout) } }));
  assert.deepEqual(list.map((row) => row.code), ["KOSDAQ", "KOSPI"].flatMap((market) => followList(records, market).map((row) => row.code)));
  assert.ok(!list.some((row) => row.code.endsWith("01") || row.code.endsWith("12")), "the stocks that shot up are out, also on the way to the tenth");
  assert.deepEqual(overheatedOut({ rows }).map((row) => row.code), ["100001", "100012", "100101", "100112"]);
  assert.match(text(summaryHtml(list, { rows }, null, overheatedOut({ rows }))), /급하게 올라 뺀 종목: s1, s12, s1, s12/);
  assert.deepEqual(list.map((row) => row.position), [...Array(20)].map((_, index) => index % 10 + 1));
});

test("the list keeps the height of the last visit while data loads", () => {
  assert.match(html, /setProperty\("--shortlist-rows", localStorage\.getItem\("shortlistRows"\)/);
  assert.match(css, /\.picks-list \{[^}]*min-height: calc\(var\(--shortlist-rows, 20\) \* var\(--pick-h\) \+ 2 \* 68px\)/);
  assert.match(read("index-entry-review.js"), /localStorage\.setItem\("shortlistRows"/);
});

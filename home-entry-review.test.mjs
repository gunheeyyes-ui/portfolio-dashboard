import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { buildHomeEntryCandidates } from "./public/home-candidates.js";
import { renderShortlistRow, shortlistStatus } from "./public/index-entry-review-core.js";

const read = (path) => readFileSync(new URL(`./public/${path}`, import.meta.url), "utf8");
const html = read("index.html");
const css = read("home-entry-compact.css");

const candidate = {
  code: "000001", name: "테스트<전자>", market: "KOSPI", coreCandidate: true, strongCandidate: false,
  price: 10000, changeRate: 1.2, changeRate3d: -3, drawdownFromHighPct: -7.5,
  leaderScore: 91, leaderGrade: "A", leaderRank: 3, timingScore: 40, rs20: 88,
  strategyCount: 7, axisCount: 3, rankingV2Tier: 3, rankingV2Rank: 4, scoutRank: 12,
  scoutRiskScore: 15, scoutStabilizeScore: 100,
  minerviniPass: true, cafePass: true, seMomentum: true, sePeak: true, seValue: true
};

test("the shortlist stands before the market explorer and keeps its table and mode buttons", () => {
  assert.match(html, /<h2>오늘 진입후보<\/h2>/);
  assert.match(html, /<table class="holdings-table home-entry-table">/);
  assert.match(html, /<tbody id="homeEntryCandidates">/);
  assert.ok(html.indexOf("homeEntryCandidates") < html.indexOf("screenerMarkets"));
  for (const label of ["종목 · 가격/등락", "낙폭(2년)", "Leader", "타이밍", "RS", "반등"]) {
    assert.ok(html.includes(`>${label}</th>`), label);
  }
  assert.doesNotMatch(html, />기존진입<\/th>/);
  assert.match(html, /직전 확정 거래일과 비교해 ‘신규·유지·재진입’/);
  for (const mode of ["entry-new", "entry-reentry", "entry-maintain", "entry-all"]) {
    assert.ok(html.includes(`data-explorer-mode="${mode}"`), mode);
  }
});

test("every asset index.html names exists", () => {
  for (const [, path] of html.matchAll(/(?:href|src)="\/([\w./-]+\.(?:js|css))"/g)) {
    assert.ok(existsSync(new URL(`./public/${path}`, import.meta.url)), path);
  }
});

test("a row shows price moves beside the stock and drawdown in its own column", () => {
  const row = renderShortlistRow(candidate);
  assert.equal(row.match(/<td/g).length, 9);
  assert.match(row, /전 \+1\.2%/);
  assert.match(row, /3일 -3%/);
  assert.match(row, /home-entry-drawdown[^>]*최근 2년 고점 대비 현재가 하락률"><b>-7\.5%/);
  assert.match(row, /테스트&lt;전자&gt;/);
});

test("a row shows the Leader grade and score, with the market rank only in the tooltip", () => {
  const row = renderShortlistRow(candidate);
  assert.match(row, /<b>A91<\/b>/);
  assert.match(row, /KOSPI Leader 3위 · 화면에는 등급\/점수만 표시/);
});

test("a row shows the confirmation badges, tier and both rebound ranks", () => {
  const row = renderShortlistRow(candidate);
  for (const label of ["MTT", "CAFE", "SE-MOM", "SE-PEAK", "SE-VALUE", "T3", "우4", "후12", "7전략·3계열"]) {
    assert.ok(row.includes(`>${label}<`), label);
  }
});

test("the status counts core and strong candidates", () => {
  const rows = [candidate, candidate, { ...candidate, coreCandidate: false, strongCandidate: true }];
  assert.equal(shortlistStatus(rows), "우선순위순 3종목 · 🔥 핵심 2 · ⭐ 강한 1");
});

test("candidate selection is pure and tolerates an empty payload", () => {
  assert.equal(typeof globalThis.document, "undefined");
  assert.deepEqual(buildHomeEntryCandidates({ rows: { KOSPI: [], KOSDAQ: [] } }), []);
  assert.doesNotMatch(read("home-candidates.js"), /\b(document|window|localStorage)\.|\bfetch\(/);
});

test("selection still goes through the engines the simulator uses", () => {
  const source = read("home-candidates.js");
  for (const name of ["buildStrategyCandidates", "buildEntryReviewCandidates", "mergeEntryCandidates"]) {
    assert.ok(source.includes(name), name);
  }
});

test("the table stays a nine-column layout without horizontal scrolling", () => {
  assert.match(css, /9-column shortlist/);
  assert.match(css, /overflow-x: hidden !important/);
  assert.match(css, /th:nth-child\(9\)/);
  assert.doesNotMatch(css, /th:nth-child\(10\)/);
});

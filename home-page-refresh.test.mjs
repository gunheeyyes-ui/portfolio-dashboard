// The home page modules on a minimal document: what they do when data arrives late,
// fails or changes while something else is still running.
import assert from "node:assert/strict";
import test from "node:test";

const elements = new Map();
function element(selector) {
  if (!elements.has(selector)) {
    const listeners = {};
    elements.set(selector, {
      textContent: "", innerHTML: "", scrollTop: 0, dataset: {}, style: { setProperty() {} }, classList: { toggle() {} },
      querySelector: (child) => element(`${selector} ${child}`),
      querySelectorAll: () => [],
      insertAdjacentHTML() {},
      addEventListener: (type, listener) => { listeners[type] = listener; },
      fire: (type, event) => listeners[type](event)
    });
  }
  return elements.get(selector);
}
globalThis.document = { hidden: true, querySelector: element, querySelectorAll: () => [], addEventListener() {}, documentElement: element("html") };
globalThis.IntersectionObserver = class { observe() {} };

const status = () => element("#screenerStatus").textContent;
const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise(setImmediate); };
const row = (code) => ({ code, market: "KOSPI", name: `종목${code}`, simCategory: { actionable: true, key: "x", label: "y" } });
const screener = (marketDataAsOf, extra = {}) => ({ marketDataAsOf, asOf: `${marketDataAsOf}T07:00:00Z`, rows: { KOSPI: [row("000001")], KOSDAQ: [] }, ...extra });
const history = (dates) => ({
  selections: dates.map((signalDate) => ({ strategyId: "ACTIONABLE_ALL", market: "KOSPI", signalDate, members: [{ code: "000001" }] })),
  tradingDatesByMarket: { KOSPI: dates, KOSDAQ: dates }
});
const clickSort = (field) => element("#screenerMarkets").fire("click", { target: { closest: () => ({ dataset: { screenerSortField: field } }) } });

// One fake server for the whole page; `answers` maps a path to a body or a function.
const answers = {};
const requests = [];
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).split("?")[0];
  requests.push({ path, body: init.body ? JSON.parse(init.body) : null });
  const answer = answers[path];
  const { status: code = 200, body, etag = null } = await (typeof answer === "function" ? answer() : answer);
  return { ok: code < 400, status: code, headers: { get: () => etag }, json: async () => body };
};
const count = (path) => requests.filter((request) => request.path === path).length;

test("a new day never keeps the history of the day before", async (t) => {
  const { showScreener } = await import("./public/home-explorer.js");
  await showScreener(screener("2026-12-22"), Promise.resolve(history(["2026-12-18", "2026-12-21"])));
  assert.match(status(), /직전 거래일 2026-12-21: 신규 0 · 유지 1/);
  await showScreener(screener("2026-12-22"), Promise.resolve(null));
  assert.match(status(), /유지 1/, "the same day keeps the last good history");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let arrive;
  const shown = showScreener(screener("2026-12-23"), new Promise((resolve) => { arrive = resolve; }));
  t.mock.timers.tick(1200);
  await shown;
  assert.match(status(), /2026-12-23 종가 · 이력 비교 중/);
  arrive(null);
  await settle();
  assert.match(status(), /2026-12-23 종가 · 이력 비교 준비 안 됨/);
  assert.doesNotMatch(status(), /직전 거래일/);
});

test("a history that arrives late keeps the sort chosen meanwhile", async (t) => {
  const { showScreener } = await import("./public/home-explorer.js");
  const badge = () => element('.market-ranking-section[data-market="KOSPI"] tbody').innerHTML;
  const late = async (date, sort) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let arrive;
    const shown = showScreener(screener(date), new Promise((resolve) => { arrive = resolve; }));
    t.mock.timers.tick(1200);
    await shown;
    if (sort) clickSort("rs20");
    arrive(history(["2026-12-21", "2026-12-22", "2026-12-23"]));
    await settle();
    t.mock.timers.reset();
  };
  const icon = Object.assign(element("rs-icon"), { dataset: { screenerSortIcon: "rs20" } });
  document.querySelectorAll = (selector) => (selector === "[data-screener-sort-icon]" ? [icon] : []);
  t.after(() => { document.querySelectorAll = () => []; });
  await late("2026-12-24", true);
  assert.equal(icon.textContent, "↓");
  assert.match(status(), /유지 1/);
  assert.match(badge(), /종목000001/);
});

test("a shortlist that changes during an AI review is reviewed right after it", async () => {
  const { reviewCandidates, reviewBadgeHtml } = await import("./public/home-ai-review.js");
  const pending = [];
  answers["/api/ai-review/status"] = { body: { enabled: true, maxCandidates: 5 } };
  answers["/api/ai-review"] = () => new Promise((resolve) => { pending.push(resolve); });
  const finish = (codes) => pending.shift()({ body: { reviews: codes.map((code) => ({ code, verdict: "POSITIVE", confidence: 80, summary: "" })) } });
  const list = (...codes) => [codes.map(row), { marketDataAsOf: "2026-12-23", rows: { KOSPI: codes.map(row), KOSDAQ: [] } }, () => {}];
  const first = reviewCandidates(...list("000001"));
  await settle();
  await reviewCandidates(...list("000002"));
  await reviewCandidates(...list("000003"));
  finish(["000001"]);
  await settle();
  assert.deepEqual(requests.filter((item) => item.path === "/api/ai-review").map((item) => item.body.candidates[0].code), ["000001", "000003"]);
  await reviewCandidates(...list("000003"));
  finish(["000003"]);
  await first;
  assert.match(reviewBadgeHtml("000003", 0), /AI 긍정 80/);
  assert.equal(count("/api/ai-review"), 2, "an unchanged list is not reviewed twice");
});

test("the page follows the newest refresh and asks once more for missing rank moves", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let version = 0;
  let refreshId = 0;
  let state = {};
  answers["/api/entry-transition-history"] = { body: history(["2026-12-22"]) };
  answers["/api/market-screener"] = () => { version += 1; return { etag: `v${version}`, body: screener("2026-12-23", { rankMovesPending: true }) }; };
  answers["/api/refresh"] = () => { refreshId += 1; return { status: 202, body: { refreshId: `r${refreshId}` } }; };
  answers["/api/refresh-status"] = () => ({ body: state });
  const loads = () => count("/api/market-screener");
  const click = async () => { await element("#screenerRefresh").fire("click"); await settle(); };
  const pass = async (ms) => { t.mock.timers.tick(ms); await settle(); };

  await import("./public/app.js");
  await settle();
  assert.equal(loads(), 1);
  await pass(10_000);
  assert.equal(loads(), 2);
  await pass(10_000);
  assert.equal(loads(), 2, "only once");

  await click();
  await click();
  assert.equal(loads(), 4);
  state = { status: "running", refreshId: "r2" };
  await pass(5000);
  assert.match(status(), /백그라운드 갱신 중/);
  state = { status: "success", refreshId: "r2" };
  await pass(5000);
  assert.equal(loads(), 5, "the result of the second refresh is loaded");
  const polls = count("/api/refresh-status");
  await pass(5000);
  assert.equal(count("/api/refresh-status"), polls, "polling ends with it");
});

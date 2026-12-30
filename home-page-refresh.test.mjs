// The home page modules on a minimal document: what they do when data arrives late,
// fails or changes while something else is still running.
import assert from "node:assert/strict";
import test from "node:test";

const elements = new Map();
function element(selector) {
  if (!elements.has(selector)) {
    const listeners = {};
    elements.set(selector, {
      textContent: "", innerHTML: "", hidden: false, attributes: {}, dataset: {}, style: { setProperty() {} }, classList: { toggle() {}, remove() {} },
      append() {}, contains: () => false,
      querySelector: (child) => element(`${selector} ${child}`),
      querySelectorAll: () => [],
      setAttribute(name, value) { this.attributes[name] = value; },
      insertAdjacentHTML() {},
      addEventListener: (type, listener) => { listeners[type] = listener; },
      fire: (type, event) => listeners[type](event)
    });
  }
  return elements.get(selector);
}
globalThis.document = { hidden: true, querySelector: element, querySelectorAll: () => [], addEventListener() {}, documentElement: element("html") };
globalThis.IntersectionObserver = class { observe() {} };
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });

const status = () => element("#screenerStatus").textContent;
const problem = () => (element("#explorerProblem").hidden ? "" : element("#explorerProblem").textContent);
const dataState = () => element("#explorerDataList").innerHTML;
const shownRows = () => element("#explorerRows").innerHTML;
const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise(setImmediate); };
const row = (code) => ({ code, market: "KOSPI", name: `종목${code}`, simCategory: { actionable: true, key: "x", label: "y" } });
const screener = (marketDataAsOf, extra = {}) => ({ marketDataAsOf, asOf: `${marketDataAsOf}T07:00:00Z`, rows: { KOSPI: [row("000001")], KOSDAQ: [] }, ...extra });
const history = (dates) => ({
  selections: dates.map((signalDate) => ({ strategyId: "ACTIONABLE_ALL", market: "KOSPI", signalDate, members: [{ code: "000001" }] })),
  tradingDatesByMarket: { KOSPI: dates, KOSDAQ: dates }
});
const clickExplorer = (dataset) => element("#explorer").fire("click", { target: { closest: () => ({ dataset, closest: () => null }) } });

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
  assert.match(dataState(), /비교한 거래일<\/dt><dd>12월 21일</);
  assert.match(dataState(), /새로 통과 0, 다시 통과 0, 계속 통과 1,/);
  assert.equal(problem(), "");
  await showScreener(screener("2026-12-22"), Promise.resolve(null));
  assert.match(dataState(), /계속 통과 1,/, "the same day keeps the last good history");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let arrive;
  const shown = showScreener(screener("2026-12-23"), new Promise((resolve) => { arrive = resolve; }));
  t.mock.timers.tick(1200);
  await shown;
  assert.match(status(), /12월 23일/);
  assert.match(dataState(), /12월 23일 종가 기준.*비교하는 중/);
  assert.equal(problem(), "");
  arrive(null);
  await settle();
  assert.match(dataState(), /12월 23일 종가 기준.*받지 못함/);
  assert.doesNotMatch(dataState(), /비교한 거래일/);
  assert.match(problem(), /지난 진입판정 기록을 불러오지 못해/, "a real problem is said outside the details");
});

test("a history that arrives late keeps the sort chosen meanwhile", async (t) => {
  const { showScreener } = await import("./public/home-explorer.js");
  const late = async (date, sort) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let arrive;
    const shown = showScreener(screener(date), new Promise((resolve) => { arrive = resolve; }));
    t.mock.timers.tick(1200);
    await shown;
    if (sort) clickExplorer({ screenerSortField: "rs20" });
    arrive(history(["2026-12-21", "2026-12-22", "2026-12-23"]));
    await settle();
    t.mock.timers.reset();
  };
  const heading = element("rs-heading");
  const sortButton = { dataset: { screenerSortField: "rs20" }, closest: () => heading };
  document.querySelectorAll = (selector) => (selector.includes("[data-screener-sort-field]") ? [sortButton] : []);
  t.after(() => { document.querySelectorAll = () => []; });
  await late("2026-12-24", true);
  assert.equal(heading.attributes["aria-sort"], "descending");
  assert.match(dataState(), /계속 통과 1,/);
  assert.match(shownRows(), /종목000001/);
});

test("one market is shown at a time and an empty one points at the other", async () => {
  const { showScreener } = await import("./public/home-explorer.js");
  const payload = screener("2026-12-24");
  payload.rows = { KOSPI: [], KOSDAQ: [{ ...row("000002"), market: "KOSDAQ" }] };
  await showScreener(payload, Promise.resolve({
    selections: [{ strategyId: "ACTIONABLE_ALL", market: "KOSDAQ", signalDate: "2026-12-23", members: [] }],
    tradingDatesByMarket: { KOSPI: ["2026-12-23"], KOSDAQ: ["2026-12-23"] }
  }));
  assert.match(shownRows(), /종목000002/, "the page opens on the market that has a new entry");
  clickExplorer({ explorerMarket: "KOSPI" });
  assert.doesNotMatch(shownRows(), /종목000002/);
  assert.match(shownRows(), /코스피에는 오늘 진입판정을 새로 통과한 종목이 없습니다/);
  assert.match(shownRows(), /data-explorer-market="KOSDAQ">코스닥 1종목 보기/);
  clickExplorer({ explorerMode: "timing" });
  clickExplorer({ explorerMarket: "KOSDAQ" });
  assert.match(shownRows(), /종목000002/);
});

test("a search looks through both markets and every view, and clearing it brings the view back", async (t) => {
  const { showScreener } = await import("./public/home-explorer.js");
  const payload = screener("2026-12-24");
  const quiet = { simCategory: { actionable: false, key: "none", label: "관망" } };
  const investor = { available: true, investorAmountSource: "estimate" };
  payload.rows = {
    KOSPI: [{ ...row("005930"), ...quiet, investor }],
    KOSDAQ: [{ ...row("000002"), market: "KOSDAQ" }, { ...row("005931"), ...quiet, market: "KOSDAQ", investor: { ...investor, investorAmountSource: "daily-confirmed" } }]
  };
  await showScreener(payload, Promise.resolve(history(["2026-12-23"])));
  clickExplorer({ explorerMarket: "KOSDAQ" });
  clickExplorer({ explorerMode: "entry-all" });
  assert.match(shownRows(), /종목000002/);
  assert.doesNotMatch(shownRows(), /종목005930/);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const search = (value) => { element("#screenerSearch").fire("input", { target: { value } }); t.mock.timers.tick(120); };
  search(" 00593 ");
  assert.match(shownRows(), /종목005930<\/a><span class="muted">코스피 005930/);
  assert.match(shownRows(), /종목005931<\/a><span class="muted">코스닥 005931/);
  assert.equal(shownRows().match(/추정 외국인/g).length, 1, "only an estimate is called one");
  assert.equal(element("#explorerFound").hidden, false);
  assert.match(element("#explorerFoundText").textContent, /3종목에서 ‘00593’ 2종목을 찾았습니다/);
  search("없는이름");
  assert.match(element("#explorerFoundText").textContent, /찾지 못했습니다/);
  search("");
  assert.equal(element("#explorerFound").hidden, true);
  assert.match(shownRows(), /종목000002/);
  assert.doesNotMatch(shownRows(), /종목005930/);
  search("00593");
  clickExplorer({ explorerMarket: "KOSPI" });
  assert.equal(element("#explorerFound").hidden, true, "choosing a market ends the search");
});

test("the data state counts every day without a record and hides the words of the server", async () => {
  const { showScreener, showScreenerError } = await import("./public/home-explorer.js");
  const days = Array.from({ length: 14 }, (_, index) => `2026-11-${String(index + 10)}`);
  const errors = ["가", "나"].map((name) => ({ name, type: "scout", message: "초당 거래건수를 초과하였습니다." }));
  const past = history([days[0]]);
  past.tradingDatesByMarket = { KOSPI: [...days, "2026-12-24"], KOSDAQ: [] };
  await showScreener(screener("2026-12-24", { errors }), Promise.resolve(past));
  assert.match(dataState(), /진입판정 기록이 빠진 거래일<\/dt><dd>13일 \(11월 11일,/);
  assert.match(dataState(), /요청이 몰려 2종목\(가, 나\)의 과거 시세를 받지 못했습니다\. 잠시 뒤 새로고침해 주세요\./);
  showScreenerError("raw");
  assert.match(problem(), /앞서 받은 자료를 보여 드립니다\. 위쪽 새로고침/);
  assert.doesNotMatch(problem() + dataState(), /raw|초당/);
});

test("on a closed day the page says so, and nothing about a refresh that brought nothing", async () => {
  const { showBackgroundRefresh, showScreener } = await import("./public/home-explorer.js");
  const cloud = {
    dataMode: "EOD_FULL", marketDataAsOf: "2026-12-30", refreshStatus: "idle", lastError: "MARKET_CLOSED_OR_NO_EOD_DATA",
    closedToday: { reason: "연말 휴장", lastSession: "2026-12-30" }
  };
  const closed = "오늘은 휴장일입니다(연말 휴장). 12월 30일 종가입니다.";
  await showScreener(screener("2026-12-30", { cloud }), Promise.resolve(history(["2026-12-29"])));
  assert.deepEqual([status(), problem()], [closed, ""]);
  showBackgroundRefresh({ status: "running" });
  assert.equal(status(), `${closed} 서버가 새로 계산하는 중입니다.`);
  showBackgroundRefresh({ status: "idle", error: "MARKET_CLOSED_OR_NO_EOD_DATA" });
  assert.deepEqual([status(), problem()], [closed, ""]);
});

test("the page names the session and the close only where they were", async () => {
  const { showScreener } = await import("./public/home-explorer.js");
  const said = async (dataMode, asOf) => {
    await showScreener(screener("2026-12-30", { asOf, cloud: { dataMode, marketDataAsOf: "2026-12-30" } }), Promise.resolve(history(["2026-12-29"])));
    return status();
  };
  assert.equal(await said("INTRADAY_FULL", "2027-01-03T23:50:00Z"), "마감 전에 다시 계산한 값, 1월 4일 오전 8:50 갱신. 오늘 종가는 아직 확정되지 않았습니다");
  assert.equal(await said("INTRADAY_PARTIAL", "2027-01-04T01:00:00Z"), "장중 시세 1월 4일 오전 10:00 갱신, 전략 판정은 12월 30일 종가 기준");
  assert.equal(await said("INTRADAY_PARTIAL", "2026-12-30T01:40:00Z"), "장중 시세 오전 10:40 갱신, 전략 판정은 12월 30일 장중 값 기준", "after a refresh pressed during the session");
});

test("the account panel tells holdings kept from earlier and none received from an empty account", async () => {
  const { loadHoldings } = await import("./public/home-holdings.js");
  const answered = async (answer) => {
    answers["/api/snapshot"] = answer;
    await loadHoldings();
    const text = (selector) => (element(selector).hidden ? null : element(selector).textContent);
    return { panel: !element("#holdingPanel").hidden, table: !element("#holdingBody").hidden, problem: text("#holdingProblem") };
  };
  const load = (rows, errors, source = "kis-balance", dataMode = "EOD_FULL") => answered({ body: {
    source, asOf: "2026-12-30T07:00:00Z", rows, errors, summary: {}, cloud: { dataMode, marketDataAsOf: "2026-12-30" }
  } });
  const refused = [{ type: "balance", message: "raw" }];
  const nothing = { panel: true, table: false, problem: "계좌 잔고를 받지 못했습니다. 잠시 뒤 위쪽 새로고침을 눌러 주세요." };
  assert.deepEqual(await load([], []), { panel: false, table: false, problem: null });
  assert.deepEqual(await load([], refused, "none"), nothing);
  assert.deepEqual(await load([row("000001")], []), { panel: true, table: true, problem: null });
  assert.equal(element("#sourceLabel").textContent, "한국투자 실계좌 잔고, 12월 30일 오후 4:00 기준, 12월 30일 종가");
  await load([row("000001")], [], "kis-balance", "INTRADAY_PARTIAL");
  assert.match(element("#sourceLabel").textContent, /기준, 장중 시세로 계산한 값$/, "the holdings are asked for anew each time");
  assert.deepEqual(await load([row("000001")], refused), {
    panel: true, table: true, problem: "12월 30일 오후 4:00에 받은 보유 종목입니다. 지금 잔고는 받지 못했습니다. 잠시 뒤 위쪽 새로고침을 눌러 주세요."
  });
  assert.doesNotMatch(element("#sourceLabel").textContent, /종가|raw/, "what is shown may be older than the close");
  assert.deepEqual(await load([row("000001")], refused, "kis"), nothing, "a list typed in by hand did not come from the account");
  assert.deepEqual(await answered({ status: 403, body: { error: "PASSWORD_REQUIRED", message: "raw" } }), {
    panel: true, table: false, problem: "비밀번호를 정하거나 사설망(Tailscale) 주소로 열어야 다른 기기에서 볼 수 있습니다."
  });
});

test("a shortlist that changes during an AI review is reviewed right after it", async () => {
  const { reviewCandidates, reviewDetailHtml } = await import("./public/home-ai-review.js");
  const pending = [];
  answers["/api/ai-review/status"] = { body: { enabled: true, maxCandidates: 5 } };
  answers["/api/ai-review"] = () => new Promise((resolve) => { pending.push(resolve); });
  const finish = (codes) => pending.shift()({ body: { reviews: codes.map((code) => ({ code, verdict: "POSITIVE", confidence: 80, summary: "요약", bull_case: "좋음", bear_case: "나쁨", key_risks: ["<급락>"], invalidation: "무효" })) } });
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
  assert.match(reviewDetailHtml("000003", 0), />긍정</);
  assert.match(reviewDetailHtml("000003", 0), /확신 80/);
  assert.match(reviewDetailHtml("000003", 0), /요약[\s\S]*좋음[\s\S]*나쁨[\s\S]*&lt;급락&gt;[\s\S]*무효/);
  assert.match(reviewDetailHtml("000009", 5), /5번째 종목까지만/);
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
  const click = async () => { await element("#refreshBtn").fire("click"); await settle(); };
  const busy = () => element("#refreshBtn").attributes["aria-busy"];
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
  assert.match(status(), /서버가 새로 계산하는 중/);
  assert.equal(busy(), "true");
  state = { status: "success", refreshId: "r2" };
  await pass(5000);
  assert.equal(loads(), 5, "the result of the second refresh is loaded");
  assert.equal(busy(), "false");
  const polls = count("/api/refresh-status");
  await pass(5000);
  assert.equal(count("/api/refresh-status"), polls, "polling ends with it");

  await click();
  state = { status: "idle", refreshId: "r3" };
  await pass(5000);
  assert.equal(busy(), "false", "a refresh that brought nothing on a closed day ends the waiting too");
});

test("the next plan is waited for on the evening of the close only", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-30T15:52:00+09:00") });
  const resting = { above: false, gapPct: -5, order: "NONE" };
  answers["/api/today"] = { body: { trend: {}, plan: {
    ready: true, basis: "2026-12-29", orderDate: "2026-12-30", decisionDate: "2027-01-05", buyDate: "2027-01-06", switchDays: 10, markets: { KOSPI: resting, KOSDAQ: resting }
  } } };
  answers["/api/market-screener"] = { body: { marketDataAsOf: "2026-12-30", rows: {}, cloud: { dataMode: "EOD_FULL" } } };
  const { loadMarketScreener } = await import("./public/lib/market-data.js");
  await import("./public/index-entry-review.js");
  const top = async () => {
    await loadMarketScreener({ refresh: true });
    await settle();
    return { title: element("#todayTitle").textContent, late: element("#todayLate").hidden ? "" : element("#todayLate").textContent };
  };
  assert.deepEqual(await top(), { title: "다음 할 일을 계산하고 있습니다", late: "" });
  t.mock.timers.setTime(Date.parse("2026-12-31T11:00:00+09:00"));
  assert.deepEqual(await top(), {
    title: "지금은 사지 않고 기다립니다", late: "최근 마감 자료로 다시 계산하지 못해 지난 날짜의 할 일입니다. 다음 마감 뒤에 바뀝니다."
  }, "a close not recorded on its day never gets one");
});

// What must not come back to the holdings panel: words without evidence behind them, a list typed
// in by hand in place of the account, made-up prices, and an answer to any device that asks.
// A made-up broker, the real routes and the real page module.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Set before the server modules read them: no real key, account, password or data is touched.
const dir = mkdtempSync(path.join(os.tmpdir(), "removed-words-"));
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dir, "none.env"), DASHBOARD_DATA_DIR: dir, DASHBOARD_CACHE_DIR: dir, DASHBOARD_USERNAME: "lab-user",
  KIS_APP_KEY: "test-key", KIS_APP_SECRET: "test-secret", KIS_ACCOUNT_NO: "12345678-01", KIS_REQUEST_GAP_MS: "0"
});
for (const name of ["DASHBOARD_PASSWORD", "DASHBOARD_RUNTIME_MODE", "CLOUD_DASHBOARD"]) delete process.env[name];
test.after(() => rmSync(dir, { recursive: true, force: true }));

const elements = new Map();
function element(selector) {
  if (!elements.has(selector)) elements.set(selector, { textContent: "", innerHTML: "", hidden: false, addEventListener() {} });
  return elements.get(selector);
}
globalThis.document = { querySelector: element, querySelectorAll: () => [], addEventListener() {} };
globalThis.IntersectionObserver = class { observe() {} };

const { portfolio } = await import("./server/holdings.mjs");
const { createRequestHandler, createRoutes } = await import("./server/routes.mjs");
const { loadHoldings } = await import("./public/home-holdings.js");
const { showFailure } = await import("./public/simulator-view.js");

// What the evening's refresh has stored: /api/simulation answers from it, as on the server.
let stored = null;
const handler = createRequestHandler({ routes: createRoutes({ cloudManager: { getSnapshot: () => stored } }) });

// Where the connection comes from, and what whoever passed the request on has added.
const HERE = { from: "127.0.0.1" };
const ELSEWHERE = { from: "192.0.2.10" };
const PASSED_ON = { ...HERE, headers: { "x-forwarded-for": "192.0.2.10" } }; // by Funnel or another proxy
const NAMED = { ...HERE, headers: { ...PASSED_ON.headers, "tailscale-user-login": "made-up-user" } }; // by tailscale serve

/** Asks the routes the way a device at that address would. */
async function ask(url, { from, headers = {} } = HERE) {
  let status;
  const body = await new Promise((resolve, reject) => {
    const res = { writeHead(code) { status = code; }, end: resolve };
    Promise.resolve(handler({ method: "GET", url, headers, socket: { remoteAddress: from } }, res)).catch(reject);
  });
  return new Response(body, { status });
}

const REFUSED = { rt_cd: "1", msg1: "refused" };
const EMPTY = { output1: [], output2: [{}] };
const balance = (...stocks) => ({
  output1: stocks.map(([code, name, qty, invested]) => ({ pdno: code, prdt_name: name, hldg_qty: String(qty), pchs_amt: String(invested), prpr: "600" })),
  output2: [{}]
});

/** The evening of 2026-12-30: 600 won at the close after a month at 500. `answers` may be changed by the last part of a path. */
function madeUpBroker(t) {
  const day = (age) => `202612${String(30 - age).padStart(2, "0")}`;
  const answers = {
    tokenP: { access_token: "token" },
    "inquire-balance": balance(["900001", "시험하나", 10, 10_000]),
    "inquire-price": { output: { stck_prpr: "600", stck_prdy_clpr: "594", prdy_ctrt: "1", acml_vol: "2500", acml_tr_pbmn: "1500000", lstn_stcn: "100000" } },
    "inquire-daily-itemchartprice": { output2: Array.from({ length: 30 }, (_, age) => ({ stck_bsop_date: day(age), stck_clpr: age ? "500" : "600", acml_vol: "1000" })) },
    "investor-trade-by-stock-daily": { output2: [{ stck_bsop_date: day(0), frgn_ntby_qty: "-9", orgn_ntby_qty: "-9", frgn_ntby_tr_pbmn: "-300", orgn_ntby_tr_pbmn: "-120" }] }
  };
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-30T15:51:00+09:00") });
  t.mock.method(globalThis, "setTimeout", (work) => setImmediate(work)); // no wait before the second try
  t.mock.method(globalThis, "fetch", async (url) => (String(url).startsWith("/")
    ? ask(url, answers.visitor)
    : Response.json({ rt_cd: "0", ...answers[new URL(url).pathname.split("/").at(-1)] ?? { output: [], output2: [] } })));
  return answers;
}

const drawn = (selector) => element(selector).innerHTML;
const readable = (html) => html.replace(/<[^>]+>|&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/** What the owner reads in the panel after the page has asked for the holdings. */
async function panel() {
  await loadHoldings(true);
  const open = !element("#holdingPanel").hidden;
  const table = open && !element("#holdingBody").hidden;
  return {
    problem: open && !element("#holdingProblem").hidden ? element("#holdingProblem").textContent : "",
    source: element("#sourceLabel").textContent,
    facts: table ? readable(drawn("#holdingFacts")) : "",
    rows: table ? drawn("#holdings").split("</tr>").map(readable).filter(Boolean) : []
  };
}

const REMOVED = /손절|익절|신호|장세|거래강도|비중축소|매수|판단|검토/;

test("the panel has none of the removed words, and the home page around it none of the worst", () => {
  const read = (name) => readFileSync(new URL(`./public/${name}`, import.meta.url), "utf8");
  const page = read("index.html");
  const area = page.slice(page.indexOf('id="portfolioArea"'), page.indexOf("</main>"));
  assert.match(area, /id="holdingTable"/);
  assert.doesNotMatch(area.replaceAll("순매수", ""), REMOVED);
  assert.doesNotMatch(read("home-holdings.js"), REMOVED);
  for (const name of readdirSync(new URL("./public/", import.meta.url)).filter((file) => /^(app|home-|index)/.test(file))) {
    assert.doesNotMatch(read(name), /손절|익절|단기 신호|장세/, name);
  }
});

test("a stock shows what the account and the market data say; the labels made for the records stay in the data", async (t) => {
  madeUpBroker(t)["inquire-balance"] = balance(["900001", "시험하나", 10, 10_000], ["900002", "시험둘", 100, 40_000]);
  const market = "600원 전일 +1% 3일 +20% 외국인 -3억 기관 -1.2억 12월 30일 확정 3배 20일 평균 대비";
  assert.deepEqual(await panel(), {
    problem: "",
    source: "한국투자 실계좌 잔고, 12월 30일 오후 3:51 기준",
    facts: "평가금액 66,000원 2종목 총 손익 16,000원 +32%",
    rows: [
      `시험둘 900002 60,000원 100주, 평균 400원 +50% 20,000원 ${market}`,
      `시험하나 900001 6,000원 10주, 평균 1,000원 -40% -4,000원 ${market}`
    ]
  }, "the largest holding first");
  assert.doesNotMatch(drawn("#holdingFacts") + drawn("#holdings") + drawn("#themeList"), REMOVED);

  const { rows } = await (await ask("/api/snapshot?live=1")).json();
  assert.deepEqual(rows.map(({ code, action }) => [code, action]), [["900001", "손절 검토"], ["900002", "익절/축소"]]);
  for (const row of rows) assert.ok(row.judgement && row.reasons.length && row.riskPlan.stopLoss && row.strategy.label, row.code);
});

test("no answer from the account, no holdings: a list typed in by hand does not stand in for it", async (t) => {
  const answers = madeUpBroker(t);
  portfolio.push({ code: "900009", name: "적어 둔 종목", qty: 7, avgPrice: 1000, fallbackPrice: 900 });
  t.after(() => portfolio.pop());
  const nothing = { problem: "", source: "", facts: "", rows: [] };
  answers["inquire-balance"] = EMPTY;
  assert.deepEqual(await panel(), nothing, "an account without holdings has answered");
  answers["inquire-balance"] = REFUSED;
  assert.deepEqual(await panel(), { ...nothing, problem: "계좌 잔고를 받지 못했습니다. 잠시 뒤 위쪽 새로고침을 눌러 주세요." });
  for (const url of ["/api/snapshot?live=1&t=1", "/api/snapshot?live=0"]) {
    const { source, rows, errors, summary } = await (await ask(url)).json();
    assert.deepEqual([source, rows, errors.map(({ type }) => type), summary.totalValue], ["none", [], ["balance"], 0], url);
  }

  delete process.env.KIS_ACCOUNT_NO;
  t.after(() => { process.env.KIS_ACCOUNT_NO = "12345678-01"; });
  const { source, rows } = await panel();
  assert.match(source, /^한국투자 시세, 보유 수량은 화면 캡처 기준, /, "without an account the list is used, and the page says so");
  assert.ok(rows.some((text) => text.startsWith("적어 둔 종목 900009 4,200원 ")));
});

test("no daily candles, nothing worked out from them", async (t) => {
  const answers = madeUpBroker(t);
  answers["inquire-balance"] = balance(["900003", "시험셋", 10, 10_000]);
  answers["inquire-daily-itemchartprice"] = REFUSED;
  const { source, rows } = await panel();
  assert.match(source, /자료 1건 받지 못함$/);
  assert.deepEqual(rows, ["시험셋 900003 6,000원 10주, 평균 1,000원 -40% -4,000원 600원 전일 +1% 3일 - 외국인 -3억 기관 -1.2억 12월 30일 확정 -"]);

  const { rows: [{ indicators: { synthetic, ...indicators }, strategy }] } = await (await ask("/api/snapshot?live=1")).json();
  assert.equal(synthetic, true);
  assert.deepEqual(Object.entries(indicators).filter(([, value]) => value !== null), []);
  assert.equal(strategy.change3dPct, null, "unknown, not 0%");
});

test("prices made up by an earlier version stay off the screen until its saved snapshot is replaced", async (t) => {
  const row = {
    code: "900004", name: "시험넷", qty: 1, avgPrice: 1000, value: 600, price: 600, live: true, quote: { changeRate: 1, prevClose: 594 },
    indicators: { change3dPct: 12.3, tradingValue20: 1 }, supply: { tradingValue: 5, tradingValueRatio20: 45.6 }
  };
  const errors = [{ type: "holding-history", code: "900004" }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ source: "kis-balance", asOf: "2026-12-30T06:50:00Z", rows: [row], errors, summary: {} }));
  assert.match((await panel()).rows[0], /^시험넷 900004 .* 3일 - - -$/);
});

/** The addresses that give the owner's holdings away, once both have some to give. */
async function holdingsAddresses(t) {
  const refreshed = await (await ask("/api/snapshot?live=1&t=1")).json(); // t: not the balance of the test before
  stored = { portfolio: refreshed, marketScreener: { rows: {} } };
  t.after(() => { stored = null; });
  return ["/api/snapshot?live=1", "/api/snapshot?live=0&cached=1", "/api/simulation"];
}

test("without a password the holdings go to this computer and to a visitor Tailscale names; a page elsewhere says why not", async (t) => {
  const answers = madeUpBroker(t);
  const said = "비밀번호를 정하거나 사설망(Tailscale) 주소로 열어야 다른 기기에서 볼 수 있습니다.";
  const seen = [HERE, { from: "::1" }, { from: "::ffff:127.0.0.1" }, NAMED];
  const turnedAway = [
    ELSEWHERE, { from: "::ffff:192.0.2.10" }, { from: undefined }, PASSED_ON,
    { ...HERE, headers: { ...PASSED_ON.headers, "tailscale-user-login": "" } },
    { ...ELSEWHERE, headers: { "tailscale-user-login": "made-up-user" } }, { ...ELSEWHERE, headers: NAMED.headers }
  ];
  for (const url of await holdingsAddresses(t)) {
    for (const who of seen) {
      const answer = await ask(url, who);
      assert.equal(answer.status, 200, `${url} ${JSON.stringify(who)}`);
      assert.match(await answer.text(), /"code":"900001"/, url);
    }
    for (const who of turnedAway) {
      const answer = await ask(url, who);
      assert.deepEqual([answer.status, await answer.json()], [403, { error: "PASSWORD_REQUIRED", message: said }], `${url} ${JSON.stringify(who)}`);
    }
  }

  answers.visitor = NAMED;
  assert.equal((await panel()).rows.length, 1, "the owner's phone");
  answers.visitor = PASSED_ON;
  assert.deepEqual(await panel(), { problem: said, source: "", facts: "", rows: [] });
  showFailure("#oldFailure", "옛 방식 기록을", false, Object.assign(new Error("raw"), { status: 403 }));
  assert.equal(element("#oldFailure").textContent, said);
});

test("with a password everyone logs in, a visitor Tailscale names too", async (t) => {
  madeUpBroker(t);
  const addresses = await holdingsAddresses(t);
  process.env.DASHBOARD_PASSWORD = "only-test";
  t.after(() => { delete process.env.DASHBOARD_PASSWORD; });
  const login = (password) => ({ authorization: `Basic ${Buffer.from(`lab-user:${password}`).toString("base64")}` });
  for (const url of addresses) {
    for (const who of [HERE, ELSEWHERE, PASSED_ON, NAMED]) {
      const statuses = [];
      for (const extra of [{}, login("wrong"), login("only-test")]) statuses.push((await ask(url, { ...who, headers: { ...who.headers, ...extra } })).status);
      assert.deepEqual(statuses, [401, 401, 200], `${url} ${JSON.stringify(who)}`);
    }
  }
});

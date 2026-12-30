// Whole refreshes against a made-up broker, on a closed day and with an account that fails.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { previousTradingDay } from "./server/alerts/krx-calendar.mjs";

const dir = mkdtempSync(path.join(os.tmpdir(), "cloud-refresh-"));
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dir, "none.env"), DASHBOARD_DATA_DIR: dir, DASHBOARD_CACHE_DIR: dir, DASHBOARD_RUNTIME_MODE: "cloud",
  KIS_APP_KEY: "test-key", KIS_APP_SECRET: "test-secret", KIS_ACCOUNT_NO: "12345678-01", KIS_REQUEST_GAP_MS: "0",
  KIS_QUOTE_MARKET: "NX", // still set on the server, no longer read
  CLOUD_SCREENER_LIMIT: "60", CLOUD_MIN_MARKET_ROWS: "50"
});
const { cloudManager, refreshPortfolio } = await import("./server/cloud.mjs");
const { onTrackersIdle } = await import("./server/live-trackers.mjs");
after(() => rmSync(dir, { recursive: true, force: true }));

const SESSIONS = ["2026-12-30"];
while (SESSIONS.length < 520) SESSIONS.push(previousTradingDay(SESSIONS.at(-1)));
const candles = ({ FID_INPUT_DATE_1: from, FID_INPUT_DATE_2: to }) => SESSIONS
  .map((date, age) => ({ stck_bsop_date: date.replaceAll("-", ""), stck_clpr: String(2000 - age), stck_oprc: "1900", stck_hgpr: "2100", stck_lwpr: "1800", acml_vol: "1000" }))
  .filter(({ stck_bsop_date: date }) => date >= from && date <= to).slice(0, 100);
const companies = (market) => Array.from({ length: 60 }, (_, index) => ({
  itemcode: String((market === "KOSPI" ? 1000 : 2000) + index).padStart(6, "0"), itemname: `${market}${index}`
}));

function mockBroker(t) {
  const broker = { balance: null, volume: "1000", quoteMarkets: new Set() };
  const answers = {
    tokenP: () => ({ access_token: "token" }),
    "inquire-price": ({ FID_COND_MRKT_DIV_CODE: market }) => {
      broker.quoteMarkets.add(market);
      return { output: { stck_prpr: "2000", stck_prdy_clpr: "1999", prdy_ctrt: "0.05", acml_vol: broker.volume, acml_tr_pbmn: "2000000", lstn_stcn: "100000" } };
    },
    "inquire-daily-itemchartprice": (query) => ({ output2: candles(query) }),
    "inquire-balance": () => broker.balance
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const query = Object.fromEntries(searchParams);
    if (query.orderType === "marketSum") return Response.json(companies(query.marketType));
    if (!hostname.includes("koreainvestment")) return new Response("");
    return Response.json({ rt_cd: "0", ...answers[pathname.split("/").at(-1)]?.(query) ?? { output: [], output2: [] } });
  });
  return broker;
}

// A full refresh leaves child processes that work on the records in the data directory.
const recordsIdle = () => new Promise((resolve) => { onTrackersIdle(resolve); });

const held = { output1: [{ pdno: "001000", prdt_name: "KOSPI0", hldg_qty: "10", pchs_amt: "10000", prpr: "1000", evlu_amt: "10000" }], output2: [{}] };
const refused = { rt_cd: "1", msg1: "refused" };

test("the close goes to the records on its evening; a refresh on the closed day after it brings the same close", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const recordings = () => log.mock.calls.filter(({ arguments: [line] }) => line.includes("STRATEGY_OOS_SNAPSHOT")).length;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-30T15:51:00+09:00") });
  const broker = mockBroker(t);
  async function refresh(kind, balance, reason = "manual") {
    broker.balance = balance;
    t.mock.timers.tick(60_000); // the balance is remembered for 20 seconds
    const idle = kind === "full" ? recordsIdle() : null;
    const { portfolio, marketScreener, dataMode, marketDataAsOf, generatedAt } = await cloudManager.run(kind, reason).promise;
    await idle;
    assert.equal(marketScreener.rows.KOSPI.length, 60);
    assert.equal(generatedAt, new Date().toISOString(), "the market data is new each time");
    return { dataMode, marketDataAsOf, codes: portfolio.rows.map(({ code }) => code), failed: portfolio.errors.filter(({ type }) => type === "balance").length };
  }
  const close = { dataMode: "EOD_FULL", marketDataAsOf: "2026-12-30" };
  assert.deepEqual(await refresh("full", refused, "schedule"), { ...close, codes: [], failed: 1 });
  assert.equal(recordings(), 1);

  t.mock.timers.setTime(Date.parse("2026-12-31T11:00:00+09:00"));
  assert.deepEqual(await refresh("full", held), { ...close, codes: ["001000"], failed: 0 });
  assert.equal(recordings(), 1, "only a close of the same day goes there");
  const { status, dataMode, closedToday } = cloudManager.getState();
  assert.deepEqual({ status, dataMode, closedToday }, { status: "success", dataMode: "EOD_FULL", closedToday: { reason: "연말 휴장", lastSession: "2026-12-30" } });

  assert.deepEqual((await refresh("intraday", refused)).codes, ["001000"], "the earlier holdings stay");
  assert.deepEqual(await refresh("full", refused), { ...close, codes: ["001000"], failed: 1 });
  assert.deepEqual(await refresh("full", { output1: [], output2: [{}] }), { ...close, codes: [], failed: 0 }, "everything was sold");
  assert.deepEqual([...broker.quoteMarkets], ["J"]);

  const kept = cloudManager.getSnapshot();
  const bringsNothing = async (reason, error) => {
    const idle = recordsIdle();
    await assert.rejects(cloudManager.run("full", reason).promise, error);
    await idle;
    assert.equal(cloudManager.getState().status, "idle", "on a closed day a refresh that brings nothing did not fail");
    assert.equal(cloudManager.getSnapshot(), kept);
  };
  await bringsNothing("schedule", /MARKET_CLOSED_OR_NO_EOD_DATA/);
  broker.volume = "0";
  await bringsNothing("manual", /Incomplete quote coverage/);
});

test("holdings stay while the account does not answer, and leave when it answers without them", async () => {
  const before = { source: "kis-balance", rows: [{ code: "001000" }], errors: [{ type: "balance", message: "older" }, { type: "reprice" }] };
  const failure = { type: "balance", message: "refused" };
  const empty = { source: "kis-balance", rows: [], errors: [] };
  assert.equal(await refreshPortfolio(before, async () => empty), empty);
  const kept = { ...before, errors: [{ type: "reprice" }, failure] };
  const typedIn = (price) => ({ source: "kis", rows: [{ code: "002000", price }], errors: [failure] });
  assert.deepEqual(await refreshPortfolio(before, async () => typedIn(110)), kept);
  assert.deepEqual(await refreshPortfolio(typedIn(100), async () => typedIn(110)), typedIn(110), "a list typed in by hand comes with its newest prices");
  assert.deepEqual(await refreshPortfolio(before, async () => { throw new Error("refused"); }), kept);
  assert.deepEqual(await refreshPortfolio(undefined, async () => { throw new Error("refused"); }), { rows: [], errors: [failure] });
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Set before the server modules read them: no real key, account or token file is touched.
const cacheDir = mkdtempSync(path.join(os.tmpdir(), "portfolio-"));
Object.assign(process.env, {
  KIS_APP_KEY: "test-key", KIS_APP_SECRET: "test-secret", KIS_ACCOUNT_NO: "12345678-01", DASHBOARD_CACHE_DIR: cacheDir,
  KIS_REQUEST_GAP_MS: "0", KIS_QUOTE_MARKET: "NX" // still set on the server, no longer read
});
const { buildSnapshot, fetchAccountHoldings } = await import("./server/portfolio.mjs");
test.after(() => rmSync(cacheDir, { recursive: true, force: true }));

const row = (pdno, qty) => ({ pdno, prdt_name: pdno, hldg_qty: String(qty), pchs_amt: "1000", prpr: "110", evlu_amt: "1100" });

// Answers by the last part of the path; everything else is an empty list.
function mockBroker(t, answers) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams } = new URL(url);
    const name = pathname.split("/").at(-1);
    asked.push({ name, market: searchParams.get("FID_COND_MRKT_DIV_CODE"), code: searchParams.get("FID_INPUT_ISCD") });
    return new Response(JSON.stringify(name === "tokenP" ? { access_token: "token" } : { rt_cd: "0", ...answers[name] ?? { output: [], output2: [] } }));
  });
  return asked;
}

test("every holding of the balance is listed, ETFs with letters in the code included", async (t) => {
  mockBroker(t, { "inquire-balance": { output1: [row("005930", 10), row("0000A0", 10), row("035720", 0), row("KR7005930003", 1)], output2: [{}] } });
  const { holdings } = await fetchAccountHoldings(true);
  assert.deepEqual(holdings.map(({ code }) => code), ["005930", "0000A0"]);
});

test("an account without holdings is an answer, one without the list is not", async (t) => {
  const answers = { "inquire-balance": { output1: [], output2: [{ evlu_amt_smtl_amt: "0", pchs_amt_smtl_amt: "0" }] } };
  mockBroker(t, answers);
  assert.deepEqual((await fetchAccountHoldings(true)).holdings, []);
  const empty = await buildSnapshot(true, true);
  assert.deepEqual([empty.source, empty.rows, empty.errors, empty.summary.totalValue], ["kis-balance", [], [], 0]);

  answers["inquire-balance"] = { output2: [{}] };
  await assert.rejects(fetchAccountHoldings(true), /without a holdings list/);
  const { source, rows, errors } = await buildSnapshot(true, true);
  assert.deepEqual([source, rows, errors.map(({ type }) => type)], ["none", [], ["balance"]]);

  answers["inquire-balance"] = { output1: [], output2: [{ pchs_amt_smtl_amt: "1,000" }] };
  await assert.rejects(fetchAccountHoldings(true), /empty list although money is invested/);
  answers["inquire-balance"].output1 = [row("KR7005930003", 1)];
  assert.deepEqual((await fetchAccountHoldings(true)).holdings, [], "what is left is not a stock");
});

test("one KRX quote per holding gives its value and its signals", async (t) => {
  const asked = mockBroker(t, {
    "inquire-balance": { output1: [row("005930", 10)], output2: [{ evlu_amt_smtl_amt: "1100", pchs_amt_smtl_amt: "1000", evlu_pfls_smtl_amt: "100" }] },
    "inquire-price": { output: { stck_prpr: "120", stck_prdy_clpr: "100", prdy_ctrt: "20", acml_vol: "50", acml_tr_pbmn: "6000", lstn_stcn: "1000" } }
  });
  const { rows: [held], accountSummary, errors } = await buildSnapshot(true, true);
  assert.deepEqual(asked.filter(({ name }) => name === "inquire-price"), [{ name: "inquire-price", market: "J", code: "005930" }]);
  assert.deepEqual([held.price, held.value, held.pnl, held.quote.market, held.quote.changeRate, held.supply.marketCap], [120, 1200, 200, "J", 20, 120_000]);
  assert.deepEqual([accountSummary.totalValue, accountSummary.source, errors], [1100, "kis-balance", []], "the account line is the broker's own");
});

test("a holding whose quote is empty keeps the price of the balance", async (t) => {
  mockBroker(t, { "inquire-balance": { output1: [row("005930", 10)], output2: [] }, "inquire-price": { output: { stck_prpr: "0" } } });
  const { rows: [held], accountSummary, errors } = await buildSnapshot(true, true);
  assert.deepEqual([held.price, held.value, errors.map(({ type }) => type)], [110, 1100, ["reprice"]]);
  assert.equal(accountSummary.totalValue, 1100, "added up when the broker gives no account line");
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Set before the server modules read them: no real key, account or token file is touched.
const cacheDir = mkdtempSync(path.join(os.tmpdir(), "portfolio-"));
Object.assign(process.env, {
  KIS_APP_KEY: "test-key", KIS_APP_SECRET: "test-secret", KIS_ACCOUNT_NO: "12345678-01", DASHBOARD_CACHE_DIR: cacheDir
});
const { fetchAccountHoldings } = await import("./server/portfolio.mjs");
test.after(() => rmSync(cacheDir, { recursive: true, force: true }));

test("every holding of the balance is listed, ETFs with letters in the code included", async (t) => {
  const row = (pdno, qty) => ({ pdno, prdt_name: pdno, hldg_qty: String(qty), pchs_amt: "1000", prpr: "110", evlu_amt: "1100" });
  const balance = { rt_cd: "0", output1: [row("005930", 10), row("0000A0", 10), row("035720", 0), row("KR7005930003", 1)], output2: [{}] };
  t.mock.method(globalThis, "fetch", async (url) => new Response(JSON.stringify(
    String(url).includes("oauth2") ? { access_token: "token" } : balance
  )));
  const { holdings } = await fetchAccountHoldings(true);
  assert.deepEqual(holdings.map(({ code }) => code), ["005930", "0000A0"]);
});

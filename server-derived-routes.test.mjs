import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The routes with the real derived store, on small hand-written history files.
const dir = mkdtempSync(path.join(os.tmpdir(), "server-derived-"));
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dir, "none.env"),
  DASHBOARD_DATA_DIR: dir,
  DASHBOARD_CACHE_DIR: path.join(dir, "cache"),
  DASHBOARD_RUNTIME_MODE: "cloud"
});
for (const name of ["OPENAI_API_KEY", "DASHBOARD_PASSWORD", "KIS_APP_KEY", "KIS_APP_SECRET"]) delete process.env[name];

const jsonl = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
const selection = (strategyId, codes) => ({
  signalDate: "2026-09-04", market: "KOSPI", strategyId, members: codes.map((code) => ({ code }))
});
writeFileSync(path.join(dir, "strategy-oos-selections.jsonl"), jsonl([
  selection("LEADER_TOP10", ["000001"]),
  selection("CONSENSUS_5S_3A", ["000001"]),
  selection("LEADER_A_AND_RS80", []),
  selection("CONSENSUS_AXIS_3_PLUS", [])
]));
writeFileSync(path.join(dir, "strategy-oos-history.jsonl"), jsonl([
  { signalDate: "2026-09-04", market: "KOSPI", code: "000001", factors: { leaderRank: 8, rs20: 90 } }
]));
writeFileSync(path.join(dir, "market-status-history.jsonl"), "");
writeFileSync(path.join(dir, "strategy-oos-summary.json"), JSON.stringify({
  meta: { lastDate: "2026-10-08", missingSnapshotDates: [] }, markets: { ALL: [] }
}));

const { createDerivedStore } = await import("./server/derived/index.mjs");
const { createRequestHandler, createRoutes } = await import("./server/routes.mjs");
const derived = createDerivedStore({ dataDir: dir, cacheDir: process.env.DASHBOARD_CACHE_DIR });
let server;
let base;

before(async () => {
  server = http.createServer(createRequestHandler({ routes: createRoutes({ derived, views: {}, cloudManager: null }) }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await derived.close();
  rmSync(dir, { recursive: true, force: true });
});

test("strategy paper lab returns 107x4 forward accounts and never uses the real order API", async () => {
  const response = await fetch(`${base}/api/strategy-paper-lab`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.diagnostics.strategyCount, 107);
  assert.equal(result.diagnostics.independentAccountCount, 428);
  assert.equal(result.diagnostics.noBackfillBefore, "2026-10-12");
  assert.equal(result.policy.realOrderApiUsed, false);
  assert.equal(result.leaderboard.length, 107);
  assert.ok(result.leaderboard.every((account) => Object.keys(account.holds).length === 4));
  assert.ok(result.leaderboard.every((account) => account.holds["10"].closedTrades === 0));
});

test("candidate freshness works from existing OOS files even without an OpenAI key", async () => {
  const post = (body) => fetch(`${base}/api/candidate-freshness`, { method: "POST", body: JSON.stringify(body) });
  const response = await post({ signalDate: "2026-09-05", candidates: [{ code: "000001", market: "KOSPI", leaderRank: 5 }] });
  assert.equal(response.status, 200);
  const [row] = (await response.json()).rows;
  assert.deepEqual([row.status, row.streakTradingDays, row.leaderRankDelta], ["MAINTAIN", 2, -3]);
  assert.equal((await post({ signalDate: "yesterday", candidates: [] })).status, 400);
});

test("today answers what is known, even without an index history", async () => {
  const response = await fetch(`${base}/api/today`);
  assert.equal(response.status, 200);
  const { plan, planFailed, trend, marks, checked } = await response.json();
  assert.equal(plan, null);
  assert.deepEqual([planFailed, trend, marks, checked], [undefined, { KOSPI: null, KOSDAQ: null }, {}, []]);
});

test("the other history-based pages answer, and revalidate with an ETag", async () => {
  for (const target of [
    "simulation-integrity", "paper-auto", "strategy-validation?market=KOSPI", "strategy-validation/detail?id=CAFE",
    "ranking-validation", "simulation-v2", "entry-transition-history", "ai-review/summary"
  ]) {
    const response = await fetch(`${base}/api/${target}`);
    assert.equal(response.status, 200, target);
    await response.json();
    const again = await fetch(`${base}/api/${target}`, { headers: { "if-none-match": response.headers.get("etag") } });
    assert.equal(again.status, 304, target);
  }
});

test("a screener sent before the previous ranks are ready says so, and only then", async (t) => {
  const { createMarketViews } = await import("./server/market-views.mjs");
  const snapshot = { marketScreener: { marketDataAsOf: "2026-09-04", rows: { KOSPI: [{ code: "000001" }], KOSDAQ: [] } } };
  let arrive;
  const views = createMarketViews({
    derived: { getObject: () => new Promise((resolve) => { arrive = resolve; }) },
    cloudManager: { getSnapshot: () => snapshot, getState: () => ({ status: "idle" }) }
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = views.screenerObject();
  t.mock.timers.tick(2500);
  assert.equal((await first).rankMovesPending, true);
  arrive({ signalDate: "2026-09-03", ranks: { "KOSPI|000001": 4 } });
  await new Promise(setImmediate);
  const second = await views.screenerObject();
  assert.equal("rankMovesPending" in second, false);
  assert.equal(second.rows.KOSPI[0].rankMove.previousRank, 4);
});

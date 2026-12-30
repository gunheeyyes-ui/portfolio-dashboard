import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { kstParts } from "./cloud-dashboard-runtime.js";

const COMMIT = "c".repeat(40);
const dataDir = mkdtempSync(path.join(os.tmpdir(), "server-routes-"));
const TODAY = kstParts().date;
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dataDir, "none.env"),
  DASHBOARD_DATA_DIR: dataDir,
  DASHBOARD_CACHE_DIR: dataDir,
  DASHBOARD_RUNTIME_MODE: "cloud",
  DASHBOARD_GIT_COMMIT: COMMIT,
  DASHBOARD_USERNAME: "lab-user",
  DASHBOARD_PASSWORD: "only-test"
});
for (const name of ["OPENAI_API_KEY", "KIS_APP_KEY", "KIS_APP_SECRET"]) delete process.env[name];

function row(market, code, { flags = {}, score = 10, rank = 1 } = {}) {
  return {
    market,
    code,
    name: `종목${code}`,
    price: 10_000,
    live: true,
    changeRate: 1,
    changeRate3d: 2,
    quote: { price: 10_000, changeRate: 1 },
    supply: { liquidityScore: 60, foreignStreak: 0, instStreak: 0, tradingValue: 1, marketCap: 1 },
    strategy: { score, flags },
    scout: { status: "관찰 목록", cheapScore: 10, stabilizeScore: 50, riskScore: 20, drawdownFromHighPct: -25 },
    leader: { score: 100 - rank, grade: "A", rank },
    combined: { score: 50, tier: 2, rankable: true },
    confirmation: { cafePass: false, minerviniPass: false, badges: [] }
  };
}

const snapshot = {
  schemaVersion: "portfolio-cloud-snapshot-1",
  generatedAt: "2026-09-04T07:00:00.000Z",
  marketDataAsOf: TODAY,
  dataMode: "EOD_FULL",
  marketScreener: {
    asOf: "2026-09-04T07:00:00.000Z",
    marketDataAsOf: TODAY,
    limit: 100,
    market: "ALL",
    errors: [],
    rows: {
      KOSPI: [row("KOSPI", "000001", { flags: { R: true }, rank: 1 }), row("KOSPI", "000002", { rank: 2 })],
      KOSDAQ: [row("KOSDAQ", "000003", { flags: { F: true, I: true } })]
    },
    summary: {}
  },
  portfolio: { asOf: "2026-09-04T07:00:00.000Z", rows: [], errors: [], summary: {} }
};
writeFileSync(path.join(dataDir, "latest-snapshot.json"), JSON.stringify(snapshot));
writeFileSync(path.join(dataDir, "strategy-oos-state.json"), JSON.stringify({ recordedDates: ["2026-09-03", "2026-09-04"] }));

const { createRequestHandler, createRoutes } = await import("./server/routes.mjs");
const { createMarketViews } = await import("./server/market-views.mjs");
const { createEntity } = await import("./server/http.mjs");
const { cloudManager } = await import("./server/cloud.mjs");

const derivedCalls = [];
const derived = {
  async get(name, params) {
    derivedCalls.push({ name, params });
    if (params.signalDate === "bad") throw new Error("INVALID_CANDIDATE_FRESHNESS_SIGNAL_DATE");
    if (params.cohort === "explode") throw new Error("worker failed");
    const { etag, body, gzip } = await createEntity(JSON.stringify({ name, params }));
    return { etag: `"${etag}"`, json: body, gzip };
  },
  async getObject(name, params) {
    derivedCalls.push({ name, params });
    if (name === "scoreboard") return { plan: null };
    if (name === "previous-ranks") return { signalDate: "2026-09-03", ranks: { "KOSPI|000002": 1, "KOSPI|000001": 5 } };
    return { signalDate: params.signalDate, previousSignalDate: null, earliestSignalDate: null, rows: [] };
  }
};
const views = createMarketViews({ derived, cloudManager });
const auth = { authorization: `Basic ${Buffer.from("lab-user:only-test").toString("base64")}` };
let server;
let base;

before(async () => {
  server = http.createServer(createRequestHandler({ routes: createRoutes({ derived, views, cloudManager }) }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(target, init = {}) {
  const response = await fetch(base + target, { ...init, headers: { ...auth, ...init.headers } });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* text answer */ }
  return { status: response.status, headers: response.headers, text, json };
}

test("health is public and confirms the running commit and OOS state to the deploy script", async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.startupGitCommit, COMMIT);
  assert.equal(health.mode, "cloud");
  assert.equal(health.snapshotAvailable, true);
  assert.equal(health.strategyOos.recordedDateCount, 2);
  assert.equal(health.strategyOos.latestRecordedDate, "2026-09-04");
  const { dataMode, closedToday } = cloudManager.getState();
  assert.deepEqual([health.dataMode, health.closedToday], [dataMode, closedToday]);
});

test("everything else needs Basic auth; pages get text and extension APIs get JSON", async () => {
  const wrong = { authorization: `Basic ${Buffer.from("lab-user:nope").toString("base64")}` };
  for (const target of ["/", "/app.js", "/favicon.ico", "/api/config", "/api/snapshot", "/api/market-screener", "/api/refresh-status"]) {
    const response = await fetch(base + target, { headers: wrong });
    assert.equal(response.status, 401, target);
    assert.match(response.headers.get("www-authenticate"), /^Basic realm="Private Stock Dashboard"/);
    assert.equal(await response.text(), "로그인이 필요합니다.");
  }
  for (const target of [
    "/api/paper-auto", "/api/simulation-integrity", "/api/strategy-paper-lab", "/api/scoreboard", "/api/entry-transition-history",
    "/api/ai-review/status", "/api/ai-review/summary", "/api/radar-digest?slot=close"
  ]) {
    const response = await fetch(base + target);
    assert.equal(response.status, 401, target);
    assert.deepEqual(await response.json(), { error: "UNAUTHORIZED" });
  }
  assert.equal((await fetch(`${base}/api/ai-review`, { method: "POST" })).status, 401);
  assert.equal((await fetch(`${base}/api/candidate-freshness`, { method: "POST" })).status, 401);
});

test("wrong methods and unknown URLs keep their status codes", async () => {
  for (const target of [
    "/api/paper-auto", "/api/simulation-integrity", "/api/strategy-paper-lab", "/api/scoreboard", "/api/entry-transition-history", "/api/ai-review/status"
  ]) assert.equal((await call(target, { method: "POST" })).status, 405, target);
  assert.equal((await call("/api/candidate-freshness")).status, 405);
  assert.equal((await call("/api/ai-review")).status, 405);
  assert.equal((await call("/api/ai-review/unknown")).status, 405);
  assert.equal((await call("/api/refresh")).status, 404, "GET must never start a refresh");
  assert.equal((await call("/api/unknown")).status, 404);
  assert.equal((await call("/favicon.ico")).status, 204);
  assert.equal((await call("/constructor")).status, 404);
});

test("derived endpoints receive normalised parameters", async () => {
  const ask = async (target) => (await call(target)).json;
  assert.deepEqual(await ask("/api/strategy-validation?market=kosdaq"), { name: "strategy-validation", params: { market: "KOSDAQ" } });
  assert.deepEqual(await ask("/api/strategy-validation?market=NYSE"), { name: "strategy-validation", params: { market: "ALL" } });
  assert.deepEqual(await ask("/api/strategy-validation/detail?id=CAFE&limit=9999"), {
    name: "strategy-validation-detail", params: { strategyId: "CAFE", market: "ALL", limit: 120 }
  });
  assert.equal((await call("/api/strategy-validation/detail")).status, 400);
  assert.deepEqual(await ask("/api/ranking-validation?date=2026-09-03"), {
    name: "ranking-validation", params: { market: "ALL", signalDate: "2026-09-03" }
  });
  assert.deepEqual(await ask("/api/simulation-v2?capital=1&limit=9999&maxPositions=0"), {
    name: "simulation-v2",
    params: { cohort: "ALL", regime: "ALL", offset: 0, limit: 500, initialCapital: 1_000_000, maxPositions: 1 }
  });
  for (const name of ["simulation-integrity", "paper-auto", "strategy-paper-lab", "scoreboard", "entry-transition-history"]) {
    assert.deepEqual(await ask(`/api/${name}`), { name, params: {} });
  }
  assert.deepEqual(await ask("/api/ai-review/summary"), { name: "ai-review-summary", params: {} });
});

test("a failing computation answers 500 and leaves the server running", async () => {
  const failed = await call("/api/simulation-v2?cohort=explode");
  assert.equal(failed.status, 500);
  assert.deepEqual(failed.json, { error: "worker failed" });
  assert.equal((await call("/api/config")).status, 200);
});

test("candidate freshness works without an OpenAI key and rejects bad input with 400", async () => {
  const post = (body) => call("/api/candidate-freshness", { method: "POST", body });
  const candidates = [{ code: "000001", market: "KOSPI", leaderRank: 5 }];
  const good = await post(JSON.stringify({ signalDate: "2026-09-05", candidates }));
  assert.equal(good.status, 200);
  assert.deepEqual(good.json, { name: "candidate-freshness", params: { signalDate: "2026-09-05", candidates } });
  assert.equal((await post("{broken")).status, 400);
  assert.equal((await post(JSON.stringify({ signalDate: "bad" }))).status, 400);
  assert.equal((await post(`"${"x".repeat(70_000)}"`)).json.error, "REQUEST_TOO_LARGE");
});

test("AI review is fail-soft without a key and advertises 16 candidates in batches of five", async () => {
  const status = await call("/api/ai-review/status");
  assert.equal(status.status, 200);
  assert.deepEqual([status.json.enabled, status.json.maxCandidates, status.json.batchSize, status.json.maxDailyBatches], [false, 16, 5, 3]);
  const review = await call("/api/ai-review", { method: "POST", body: "{}" });
  assert.equal(review.status, 503);
  assert.equal(review.json.error, "AI_REVIEW_DISABLED");
});

test("market pages are serialised once per snapshot and revalidated with an ETag", async () => {
  const first = await call("/api/market-screener?limit=100&market=ALL");
  assert.equal(first.status, 200);
  const [one, two] = first.json.rows.KOSPI;
  assert.equal(one.simCategory.actionable, true);
  assert.equal(two.simCategory.actionable, false);
  assert.deepEqual([one, two].map((item) => item.rankMove.previousRank), [5, 1]);
  assert.equal(one.rankMove.previousRank - one.rankMove.rank, one.rankMove.delta);
  assert.equal(first.json.rows.KOSDAQ[0].rankMove.isNew, true);
  assert.equal(first.json.cloud.dataMode, "EOD_FULL");
  assert.equal(await views.cloudEntity("screener"), await views.cloudEntity("screener", "nonsense"), "same bytes, not rebuilt");
  assert.equal((await call("/api/market-screener", { headers: { "if-none-match": first.headers.get("etag") } })).status, 304);
  assert.equal(cloudManager.getSnapshot().marketScreener.rows.KOSPI[0].rankMove, undefined, "the stored snapshot is not modified");

  const kospi = await call("/api/market-screener?market=kospi");
  assert.equal(kospi.json.rows.KOSPI.length, 2);
  assert.equal(kospi.json.rows.KOSDAQ.length, 0);
  assert.equal((await call("/api/leader")).json.summary.kospi.a, 2);
  assert.equal((await call("/api/scout")).json.rows.KOSPI[0].riskScore, 20);
  assert.equal((await call("/api/strategies")).json.strategySummary.all.count, 3);
  assert.equal(derivedCalls.filter((item) => item.name === "previous-ranks").length, 1);
});

test("the same snapshot says so when a closed day begins", async () => {
  let state = { status: "success", dataMode: "EOD_FULL", closedToday: null };
  const night = createMarketViews({ derived, cloudManager: { getSnapshot: () => snapshot, getState: () => state } });
  const cloud = async () => JSON.parse((await night.cloudEntity("screener")).body).cloud;
  assert.equal((await cloud()).closedToday, null);
  state = { ...state, closedToday: { reason: "연말 휴장", lastSession: "2026-12-30" } };
  assert.deepEqual((await cloud()).closedToday, state.closedToday);
});

test("a slow or broken rank history never blocks the market page", async () => {
  const broken = createMarketViews({ cloudManager, derived: { getObject: () => Promise.reject(new Error("cold")) } });
  const payload = JSON.parse((await broken.cloudEntity("screener")).body);
  assert.equal(payload.rows.KOSPI[0].rankMove, undefined);
  assert.equal(payload.rows.KOSPI[0].simCategory.actionable, true);
});

test("the radar digest endpoint only answers JSON and validates its slot", async () => {
  assert.equal((await call("/api/radar-digest")).status, 400);
  assert.equal((await call("/api/radar-digest?slot=noon")).status, 400);
  assert.equal((await call("/api/radar-digest?slot=close", { method: "POST" })).status, 405);
  const digest = await call("/api/radar-digest?slot=close");
  assert.equal(digest.status, 200);
  assert.equal(digest.json.slot, "close");
  assert.equal(digest.json.signalDate, TODAY);
  assert.equal(typeof digest.json.text, "string");
});

test("the simulator opens positions only on its own actionable verdict", async () => {
  const { buildSimulation } = await import("./server/simulation-ledger.mjs");
  const result = await buildSimulation({ record: true, cloudSnapshot: snapshot });
  // 000002 is a leader and a visible candidate, 000003 is blocked by flag I.
  assert.deepEqual(result.opened.map((position) => position.code), ["000001"]);
  assert.equal(result.recordedToday, true);
  assert.equal(result.pricedAt, snapshot.generatedAt);
  const again = await buildSimulation({ record: true, cloudSnapshot: snapshot });
  assert.deepEqual(again.opened, [], "one recording per day");
  assert.equal(JSON.parse(readFileSync(path.join(dataDir, "simulation-ledger.json"), "utf8")).runs.length, 1);

  const intraday = await buildSimulation({ record: true, cloudSnapshot: { ...snapshot, dataMode: "INTRADAY_PARTIAL" } });
  assert.equal(intraday.eodConfirmed, false);
});

test("the simulator leaves out holdings kept while the account does not answer, and one without candles", async () => {
  const { buildSimulation } = await import("./server/simulation-ledger.mjs");
  const price = async (errors, indicators) => {
    const held = { ...row("KOSPI", "000001"), price: 5000, indicators };
    const { todayCandidates } = await buildSimulation({ cloudSnapshot: { ...snapshot, portfolio: { rows: [held], errors } } });
    return todayCandidates.find(({ code }) => code === "000001").price;
  };
  assert.equal(await price([]), 5000);
  assert.equal(await price([{ type: "balance", message: "refused" }]), 10_000);
  assert.equal(await price([], { synthetic: true }), 10_000);
});

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";

import { createAiReviewStore } from "./ai-review-store.js";
import { buildCandidateFreshness, parseFreshnessRequest } from "./candidate-freshness-service.js";
import { createMarketIndexTracker } from "./market-index-tracker.js";
import { buildPaperAutoIntegrityArena } from "./paper-auto-integrity-arena.js";
import { buildRankingLiveSummary, previousRanksFrom } from "./ranking-live-tracker.js";
import { codeVersion, createInputStamps } from "./server/derived/catalog.mjs";
import { createDerivedStore } from "./server/derived/index.mjs";
import { lastSignalDates, readJsonlRecordsSync, scanJsonl, writeJsonlRecordsSync } from "./server/derived/jsonl.mjs";
import { readCandidateFile, readOosSource } from "./server/derived/oos-source.mjs";
import { buildSimulationIntegrityModel } from "./simulation-integrity-service.js";
import { buildSimulationV2ServerModel } from "./simulation-v2-service.js";
import { enabledStrategies } from "./strategy-oos-registry.js";
import { buildStrategyDetail, buildStrategyOosSummary, createStrategyOosTracker } from "./strategy-oos-tracker.js";
import { haltedPriceKeys, haltedPriceStatuses } from "./market-integrity.js";
import { buildStrategyPaperLab } from "./strategy-paper-lab.js";
import { buildStrategyScoreboard, withMarketMoves } from "./strategy-scoreboard.js";

const DATES = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-19"];
const MARKETS = ["KOSPI", "KOSDAQ"];
const compact = (date) => date.replaceAll("-", "");

// Deterministic pseudo-random numbers: failures must be reproducible.
function randomizer(seed = 7) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

function outcome(random, date, entryOpen) {
  const grossReturnPct = (random() - 0.45) * 30;
  return {
    targetTradingDate: compact(date), evaluatedAt: `${date}T07:00:00.000Z`, exitPrice: entryOpen * (1 + grossReturnPct / 100),
    grossReturnPct, netReturnPct: grossReturnPct - 0.23, returnPct: grossReturnPct - 0.23,
    mfePct: grossReturnPct + 4, maePct: grossReturnPct - 6, benchmarkReturnPct: 1.5, excessReturnPct: grossReturnPct - 1.73
  };
}

function dayRows(date, seed) {
  const random = randomizer(seed);
  const strategies = enabledStrategies();
  const position = DATES.indexOf(date);
  const records = [];
  const selections = [];
  const ranking = [];
  for (const market of MARKETS) {
    const members = [];
    for (let index = 1; index <= 14; index += 1) {
      const code = String((market === "KOSPI" ? 1000 : 5000) + index).padStart(6, "0");
      const entry = position >= 0 && position + 1 < DATES.length;
      const entryOpen = entry ? Math.round(5000 + random() * 90000) : null;
      const outcomes = {};
      if (entry) for (const horizon of [1, 3]) if (DATES[position + 1 + horizon]) outcomes[horizon] = outcome(random, DATES[position + 1 + horizon], entryOpen);
      records.push({
        schemaVersion: "t", signalDate: date, recordedAt: `${date}T07:00:40.370Z`, market, code, name: `종목${code}`,
        signalPrice: entry ? entryOpen * (1 + (random() - 0.5) / 10) : 1000,
        factors: {
          leaderScore: 50, leaderGrade: random() > 0.5 ? "A" : "B", leaderRank: index, rs20: Math.round(random() * 100),
          combinedScore: Math.round(random() * 100), combinedTier: Math.round(random() * 3), riskScore: Math.round(random() * 100),
          stabilizeScore: 40, liquidityScore: Math.round(random() * 100), flags: { H2: random() > 0.8, H3: false },
          cafe: random() > 0.7, mtt: random() > 0.7, leaderRebound: random() > 0.9, deepRecovery: false
        },
        frozenConsensus: { version: "c", strategyCount: Math.round(random() * 8), axisCount: Math.round(random() * 5), strategyIds: ["X"], strategyNames: ["가"], axisIds: ["a"], axisLabels: ["축"] },
        universeMeta: { version: "screener-v1" }, entryDate: entry ? compact(DATES[position + 1]) : null, entryOpen, entryGapPct: null,
        entryDayOutcome: entry ? outcome(random, DATES[position + 1], entryOpen) : null, outcomes,
        live: entry ? { currentPrice: entryOpen, currentReturnPct: random() * 10 - 5, currentGrossReturnPct: 1, tradingDaysElapsed: 2, currentMFE: 1, currentMAE: 1, lastEvaluatedDate: compact(DATES.at(-1)) } : null,
        status: "PENDING"
      });
      members.push({ code, name: `종목${code}`, rank: index });
      ranking.push({
        schemaVersion: "r", signalDate: date, market, ticker: code, name: `종목${code}`, reviewRank: 15 - index, rankingTier: 1 + (index % 6),
        scoutStatus: "관찰 목록", cafePass: index % 2 === 0, minerviniPass: index % 3 === 0, marketRegime: "중립", currentPrice: 100 + index,
        outcome3: entry ? { netReturnPct: index - 5, excessReturnPct: 1, maxFavorablePct: 3, maxAdversePct: -3, exitPrice: 5 } : null, outcome5: null, outcome10: null
      });
    }
    for (const strategy of strategies) {
      const picked = members.filter(() => random() > 0.6);
      selections.push({
        schemaVersion: "t", signalDate: date, recordedAt: `${date}T07:00:40.370Z`, market, strategyId: strategy.id, strategyType: strategy.type,
        group: strategy.group, subGroup: strategy.subGroup, targetCount: picked.length, validCount: picked.length, eligibleCount: 14, naCount: 0, members: picked
      });
    }
  }
  return { records, selections, ranking };
}

const lines = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
const HISTORY = "strategy-oos-history.jsonl";
const SELECTIONS = "strategy-oos-selections.jsonl";
const RANKING = "ranking-live-history.jsonl";

function fixture(t, { dates = DATES, change = () => {} } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "derived-"));
  const dataDir = path.join(root, "data");
  mkdirSync(dataDir);
  const file = (name) => path.join(dataDir, name);
  const days = dates.map((date, index) => dayRows(date, index + 11));
  const rows = {
    records: days.flatMap((day) => day.records),
    selections: days.flatMap((day) => day.selections),
    ranking: days.flatMap((day) => day.ranking)
  };
  change(rows);
  rows.statuses = rows.records.filter((_, index) => index % 5 === 0).map((row, index) => ({
    signalDate: row.signalDate, market: row.market, code: row.code, checkedAt: `${row.signalDate}T07:0${index % 10}:00.000Z`, phase: "EOD_PREENTRY",
    blockEntry: index % 4 === 0, blockReasons: index % 4 === 0 ? ["MANAGED_ISSUE"] : [], raw: {}
  }));
  rows.reviews = rows.records.filter((_, index) => index % 9 === 0).map((row) => ({
    signalDate: row.signalDate, code: row.code, market: row.market, candidateLabel: "core", verdict: "POSITIVE", confidence: 90
  }));
  const bars = DATES.map((date, index) => ({ date: compact(date), open: 100 + index, high: 110, low: 90, close: 101 + index, volume: 1 }));
  const state = { recordedDates: dates, missingSnapshotDates: ["2026-10-09"], lastSnapshotAt: "2026-10-19T07:00:00.000Z", lastEvaluatedAt: null, skipped: [] };
  const summary = buildStrategyOosSummary(rows.records, rows.selections, { state });
  writeFileSync(file(HISTORY), lines(rows.records));
  writeFileSync(file(SELECTIONS), lines(rows.selections));
  writeFileSync(file(RANKING), lines(rows.ranking));
  writeFileSync(file("market-status-history.jsonl"), lines(rows.statuses));
  writeFileSync(file("ai-review-history.jsonl"), lines(rows.reviews));
  writeFileSync(file("strategy-oos-state.json"), JSON.stringify(state));
  writeFileSync(file("strategy-oos-summary.json"), JSON.stringify(summary));
  writeFileSync(file("market-index-history.json"), JSON.stringify({ updatedAt: "2026-10-19T07:00:00.000Z", markets: { KOSPI: bars, KOSDAQ: bars } }));

  const events = [];
  const stores = [];
  t.after(async () => {
    await Promise.all(stores.map((store) => store.close()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    root, dataDir, file, rows, state, summary, events, bars,
    cacheDir: path.join(root, "cache"),
    open(options = {}) {
      const store = createDerivedStore({
        dataDir, cacheDir: path.join(root, "cache"), settleMs: 50,
        log: (event, fields) => events.push({ event, ...fields }), ...options
      });
      stores.push(store);
      return store;
    },
    // Answers arrive before the run that produced them ends and is logged.
    async computed(expected) {
      const count = () => events.filter((item) => item.event === "DERIVED_COMPUTED").length;
      await until(() => count() >= expected);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(count(), expected, "worker runs");
    }
  };
}

const plain = (value) => JSON.parse(JSON.stringify(value, (key, item) => (key === "generatedAt" ? undefined : item)));
const same = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message);
const candidatesOf = (rows) => rows.records.slice(0, 28).map((row) => ({ code: row.code, market: row.market, leaderRank: 3 }));

async function until(condition, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail("condition not reached in time");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("every derived answer equals the model built from the complete files", async (t) => {
  const f = fixture(t);
  const store = f.open();
  const { records, selections, statuses, ranking } = f.rows;
  const marketStatuses = statuses;
  const value = async (name, params) => {
    const { etag, json, gzip } = await store.get(name, params);
    assert.match(etag, /^"[\w-]+"$/);
    assert.ok(gunzipSync(gzip).equals(json));
    return JSON.parse(json);
  };
  same(await value("simulation-integrity"), buildSimulationIntegrityModel({ records, selections, marketStatuses }));
  same(await value("paper-auto"), buildPaperAutoIntegrityArena({ records, selections, marketStatuses }));
  same(await value("strategy-paper-lab"), buildStrategyPaperLab({ records, selections, marketStatuses, summary: f.summary }));
  for (const market of ["ALL", ...MARKETS]) {
    const { markets, ...rest } = f.summary;
    same(await value("strategy-validation", { market }), { ...rest, market, strategies: markets[market] });
    for (const signalDate of [null, DATES[1], "2020-01-01"]) {
      same(await value("ranking-validation", { market, signalDate }), buildRankingLiveSummary(ranking, { market, signalDate }), `${market} ${signalDate}`);
    }
    for (const strategyId of ["LEADER_TOP10", "CAFE", "UNKNOWN"]) {
      same(await value("strategy-validation-detail", { strategyId, market, limit: 5 }), buildStrategyDetail(records, selections, { strategyId, market, limit: 5 }));
    }
  }

  const indexData = createMarketIndexTracker({ file: f.file("market-index-history.json") }).read();
  for (const params of [{}, { offset: 3, limit: 7 }, { cohort: "core", limit: 500 }, { cohort: "nope" }, { regime: "neutral" }, { initialCapital: 5_000_000, maxPositions: 2 }]) {
    same(await value("simulation-v2", params), buildSimulationV2ServerModel({ records, selections, state: f.state, indexData, ...params }), JSON.stringify(params));
  }

  for (const signalDate of [...DATES, "2026-10-20", "2020-01-01"]) {
    const candidates = candidatesOf(f.rows);
    same(await store.getObject("candidate-freshness", { signalDate, candidates }), buildCandidateFreshness({ records, selections, signalDate, candidates }), signalDate);
    const previous = previousRanksFrom(ranking, signalDate);
    same(await store.getObject("previous-ranks", { signalDate }), { signalDate: previous.signalDate, ranks: Object.fromEntries(previous.ranks) });
  }
  same(await value("ai-review-summary"), createAiReviewStore({ dataDir: f.dataDir }).buildSummary());
  assert.equal(JSON.parse(readFileSync(f.file("ai-review-summary.json"))).totalReviews, f.rows.reviews.length);

  const transition = await value("entry-transition-history");
  assert.equal(transition.schemaVersion, "entry-transition-history-v2");
  assert.deepEqual(transition.selections.map((row) => row.signalDate).slice(0, 6), [...DATES].reverse());
  assert.deepEqual(transition.diagnostics.latestTradingDateByMarket, { KOSPI: "2026-10-19", KOSDAQ: "2026-10-19" });
  assert.deepEqual(transition.diagnostics.missingSnapshotDates, ["2026-10-09"]);
  await f.computed(1);
});

test("the stored summary is rebuilt from history when it is missing", async (t) => {
  const f = fixture(t);
  rmSync(f.file("strategy-oos-summary.json"));
  const { markets, ...rest } = f.summary;
  same(JSON.parse((await f.open().get("strategy-validation", { market: "KOSPI" })).json), { ...rest, market: "KOSPI", strategies: markets.KOSPI });
});

test("missing files give the same empty answers as an empty history", async (t) => {
  const f = fixture(t);
  for (const file of readdirSync(f.dataDir)) rmSync(f.file(file));
  const store = f.open();
  same(await store.getObject("simulation-integrity"), buildSimulationIntegrityModel({}));
  same(await store.getObject("strategy-validation-detail", { strategyId: "CAFE" }), { strategyId: "CAFE", market: "ALL", cohorts: [] });
  same(await store.getObject("ranking-validation"), buildRankingLiveSummary([]));
  same(await store.getObject("simulation-v2"), buildSimulationV2ServerModel({ state: createStrategyOosTracker({ stateFile: f.file("none") }).readState() }));
  assert.equal((await store.getObject("candidate-freshness", { signalDate: "2026-10-20", candidates: [] })).previousSignalDate, null);
  assert.deepEqual(await store.getObject("previous-ranks", { signalDate: "2026-10-20" }), { signalDate: null, ranks: {} });
  assert.equal((await store.getObject("ai-review-summary")).totalReviews, 0);
  assert.deepEqual(await store.getObject("status-candidates"), { signalDate: null, rows: [] });
});

test("a half-written last line is counted as invalid and picked up once complete", async (t) => {
  const f = fixture(t);
  const text = readFileSync(f.file(RANKING));
  truncateSync(f.file(RANKING), text.length - 40);
  const store = f.open();
  same(await store.getObject("ranking-validation"), buildRankingLiveSummary(f.rows.ranking.slice(0, -1), { invalidLines: 1 }));
  writeFileSync(f.file(RANKING), text);
  await store.warm("test");
  same(await store.getObject("ranking-validation"), buildRankingLiveSummary(f.rows.ranking));
});

test("concurrent identical requests share one worker run", async (t) => {
  const f = fixture(t);
  const store = f.open();
  const answers = await Promise.all(Array.from({ length: 6 }, (_, index) => store.get(index % 2 ? "paper-auto" : "simulation-integrity")));
  assert.equal(answers[0].json, answers[2].json);
  await f.computed(1);
});

test("changed inputs: the old answer is served, then replaced in the background", async (t) => {
  const f = fixture(t);
  const store = f.open();
  const before = await store.get("simulation-integrity");
  const status = { ...f.rows.statuses[0], code: f.rows.records[1].code, checkedAt: "2026-10-30T00:00:00.000Z", blockEntry: true, blockReasons: ["TEMPORARY_HALT"] };
  appendFileSync(f.file("market-status-history.jsonl"), lines([status]));
  assert.equal((await store.get("simulation-integrity")).etag, before.etag);
  await until(async () => (await store.get("simulation-integrity")).etag !== before.etag);
  same(await store.getObject("simulation-integrity"), buildSimulationIntegrityModel({ ...f.rows, marketStatuses: [...f.rows.statuses, status] }));
});

test("an answer that has been outdated for long is recomputed before serving", async (t) => {
  const f = fixture(t);
  await f.open().get("simulation-integrity");
  const status = { ...f.rows.statuses[0], code: f.rows.records[1].code };
  appendFileSync(f.file("market-status-history.jsonl"), lines([status]));
  const old = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(f.file("market-status-history.jsonl"), old, old);
  assert.equal((await f.open().getObject("simulation-integrity")).marketStatusSnapshots, f.rows.statuses.length + 1);
});

test("date-sensitive answers are exact right after a new day was appended", async (t) => {
  const f = fixture(t);
  const store = f.open({ settleMs: 60_000 });
  const candidates = candidatesOf(f.rows);
  await store.get("candidate-freshness", { signalDate: "2026-10-20", candidates });
  const compare = async (signalDate, records, selections, ranking) => {
    same(await store.getObject("candidate-freshness", { signalDate, candidates }), buildCandidateFreshness({ records, selections, signalDate, candidates }), signalDate);
    const previous = previousRanksFrom(ranking, signalDate);
    same(await store.getObject("previous-ranks", { signalDate }), { signalDate: previous.signalDate, ranks: Object.fromEntries(previous.ranks) });
  };
  const append = (date, seed) => {
    const day = dayRows(date, seed);
    appendFileSync(f.file(HISTORY), lines(day.records));
    appendFileSync(f.file(SELECTIONS), lines(day.selections));
    appendFileSync(f.file(RANKING), lines(day.ranking));
    f.rows = { ...f.rows, records: [...f.rows.records, ...day.records], selections: [...f.rows.selections, ...day.selections], ranking: [...f.rows.ranking, ...day.ranking] };
  };

  append("2026-10-20", 101);
  await compare("2026-10-20", f.rows.records, f.rows.selections, f.rows.ranking);
  await f.computed(1);
  // The day after, the index really lacks the previous day: it has to wait.
  await compare("2026-10-21", f.rows.records, f.rows.selections, f.rows.ranking);
  await f.computed(2);
});

test("a new review shows up without recomputing the history", async (t) => {
  const f = fixture(t);
  const store = f.open();
  const before = await store.getObject("ai-review-summary");
  appendFileSync(f.file("ai-review-history.jsonl"), lines([{ ...f.rows.reviews[0], code: f.rows.records[1].code }]));
  const after = await store.getObject("ai-review-summary");
  assert.equal(after.totalReviews, before.totalReviews + 1);
  same(after, createAiReviewStore({ dataDir: f.dataDir }).buildSummary());
  await f.computed(1);
});

test("a restart serves from disk; a rewritten index file shows its new update time", async (t) => {
  const f = fixture(t);
  const first = await f.open().get("simulation-v2");
  assert.equal((await f.open().get("simulation-v2")).etag, first.etag);
  await f.computed(1);
  writeFileSync(f.file("market-index-history.json"), JSON.stringify({ updatedAt: "2026-10-19T09:00:00.000Z", markets: { KOSPI: f.bars, KOSDAQ: f.bars } }));
  const store = f.open();
  await store.warm("test");
  assert.equal((await store.getObject("simulation-v2")).health.indexUpdatedAt, "2026-10-19T09:00:00.000Z");
});

test("a holiday the broker tells of moves the days of the plan without a new computation", async (t) => {
  const f = fixture(t);
  const earlier = Array.from({ length: 150 }, (_, index) => ({ date: compact(new Date(Date.UTC(2026, 4, 1 + index)).toISOString().slice(0, 10)), close: 100 }));
  const bars = [...earlier, ...f.bars];
  writeFileSync(f.file("market-index-history.json"), JSON.stringify({ updatedAt: "2026-10-19T07:00:00.000Z", markets: { KOSPI: bars, KOSDAQ: bars } }));
  const store = f.open();
  const orderDate = async () => (await store.getObject("scoreboard")).plan.orderDate;
  assert.equal(await orderDate(), "2026-10-20");
  writeFileSync(f.file("market-open-days.json"), JSON.stringify({ askedOn: "2026-10-20", days: { "2026-10-20": false } }));
  assert.equal(await orderDate(), "2026-10-21");
  await f.computed(1);
});

test("reading the input stamps never keeps the index file from being replaced", async (t) => {
  const f = fixture(t);
  const readStamps = createInputStamps(f.dataDir);
  const tracker = createMarketIndexTracker({ file: f.file("market-index-history.json") });
  for (let index = 0; index < 60; index += 1) {
    const reading = readStamps();
    for (let turn = 0; turn < index % 6; turn += 1) await new Promise(setImmediate);
    tracker.mergeMany({ KOSPI: [{ ...f.bars[0], close: index }], KOSDAQ: [] });
    await reading;
  }
  assert.deepEqual(readdirSync(f.dataDir).filter((name) => name.endsWith(".tmp")), []);
});

test("a cache of other code is never used and gets removed; damaged packs are recomputed", async (t) => {
  const f = fixture(t);
  await f.open({ version: "oldcode" }).get("paper-auto");
  await f.open({ version: "newcode" }).get("paper-auto");
  await f.computed(2);
  const directory = path.join(f.cacheDir, "derived", readdirSync(path.join(f.cacheDir, "derived"))[0]);
  await until(() => readdirSync(directory).every((file) => file.includes(".newcode.")));
  for (const file of readdirSync(directory)) truncateSync(path.join(directory, file), Math.floor(statSync(path.join(directory, file)).size / 2));
  same(await f.open({ version: "newcode" }).getObject("paper-auto"), buildPaperAutoIntegrityArena({ ...f.rows, marketStatuses: f.rows.statuses }));
});

test("results of files newer than this process are not stored under its version", async (t) => {
  const f = fixture(t);
  let onDisk = "running";
  const store = f.open({ readCodeVersion: () => onDisk });
  const before = await store.get("simulation-integrity");
  const status = { ...f.rows.statuses[0], code: f.rows.records[1].code };
  appendFileSync(f.file("market-status-history.jsonl"), lines([status]));
  onDisk = "merged, not restarted";
  await store.warm("during a deploy");
  await f.computed(1);
  assert.equal((await store.get("simulation-integrity")).etag, before.etag);
  onDisk = "running";
  await store.warm("after a rollback");
  same(await store.getObject("simulation-integrity"), buildSimulationIntegrityModel({ ...f.rows, marketStatuses: [...f.rows.statuses, status] }));
});

test("the code version covers the model modules", () => {
  assert.match(codeVersion(), /^[0-9a-f]{12}$/);
  assert.equal(codeVersion(), codeVersion());
  assert.notEqual(codeVersion(), codeVersion(path.resolve("strategy-paper-lab.js")));
});

test("a candidate file that cannot be read is a cache miss, whatever the error code", (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.root, "blocked"), "a file, not a directory");
  assert.equal(readCandidateFile(f.root), null);
  assert.equal(readCandidateFile(path.join(f.root, "blocked", "candidates.jsonl")), null);
  assert.equal(readCandidateFile(path.join(f.root, "missing.jsonl")), null);
});

test("an unusable cache directory still gives complete answers", async (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.root, "blocked"), "a file, not a directory");
  const store = f.open({ cacheDir: path.join(f.root, "blocked") });
  same(await store.getObject("paper-auto"), buildPaperAutoIntegrityArena({ ...f.rows, marketStatuses: f.rows.statuses }));
  same(
    await store.getObject("strategy-validation-detail", { strategyId: "CAFE", market: "ALL", limit: 40 }),
    buildStrategyDetail(f.rows.records, f.rows.selections, { strategyId: "CAFE" })
  );
  const indexData = createMarketIndexTracker({ file: f.file("market-index-history.json") }).read();
  same(await store.getObject("simulation-v2", { offset: 2, limit: 3 }), buildSimulationV2ServerModel({ ...f.rows, state: f.state, indexData, offset: 2, limit: 3 }));
});

test("a crashed worker: error without a cache, last good answer with one, then recovery", async (t) => {
  const f = fixture(t);
  const crash = path.join(f.root, "crash.mjs");
  writeFileSync(crash, "process.once('message', () => { console.error('boom'); process.exit(3); });");
  const broken = { workerFile: crash, version: "v" };
  await assert.rejects(f.open(broken).get("paper-auto"), /DERIVED_WORKER_EXIT_3: .*boom/);

  const good = await f.open({ version: "v" }).get("paper-auto");
  const old = new Date(Date.now() - 60 * 60 * 1000);
  appendFileSync(f.file("market-status-history.jsonl"), lines([{ ...f.rows.statuses[0], code: f.rows.records[1].code }]));
  utimesSync(f.file("market-status-history.jsonl"), old, old);
  const failing = f.open(broken);
  assert.equal((await failing.get("paper-auto")).etag, good.etag);
  await failing.warm("still broken");
  assert.equal((await failing.get("paper-auto")).etag, good.etag);
  assert.equal((await f.open({ version: "v" }).getObject("paper-auto")).diagnostics.marketStatusSnapshots, f.rows.statuses.length + 1);
});

test("a worker that dies again for the same input answers every request and recovers", async (t) => {
  const f = fixture(t);
  const worker = path.join(f.root, "sometimes.mjs");
  const crash = "process.once('message', () => process.exit(3));";
  writeFileSync(worker, crash);
  const store = f.open({ workerFile: worker, version: "v" });
  await assert.rejects(store.get("paper-auto"), /DERIVED_WORKER_EXIT_3/);
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  Date.now = () => realNow() + 11_000;
  const answered = (promise) => Promise.race([promise, new Promise((resolve, reject) => { setTimeout(reject, 10_000, new Error("still pending")).unref(); })]);
  await assert.rejects(answered(store.get("paper-auto")), /DERIVED_WORKER_EXIT_3/);
  await assert.rejects(answered(store.getObject("status-candidates")), /DERIVED_WORKER_EXIT_3/);
  writeFileSync(worker, `import ${JSON.stringify(new URL("./server/derived/worker.mjs", import.meta.url).href)};`);
  Date.now = () => realNow() + 90_000;
  same(await store.getObject("paper-auto"), buildPaperAutoIntegrityArena({ ...f.rows, marketStatuses: f.rows.statuses }));
});

test("date-sensitive answers fail with the worker instead of using the wrong previous day", async (t) => {
  const f = fixture(t);
  await f.open({ version: "v" }).warm("test");
  const day = dayRows("2026-10-20", 101);
  appendFileSync(f.file(HISTORY), lines(day.records));
  appendFileSync(f.file(SELECTIONS), lines(day.selections));
  appendFileSync(f.file(RANKING), lines(day.ranking));
  const crash = path.join(f.root, "crash.mjs");
  writeFileSync(crash, "process.once('message', () => process.exit(3));");
  const store = f.open({ workerFile: crash, version: "v" });
  // The old index is still exact for the day that was just recorded, not for the day after.
  assert.equal((await store.getObject("previous-ranks", { signalDate: "2026-10-20" })).signalDate, "2026-10-19");
  await assert.rejects(store.getObject("previous-ranks", { signalDate: "2026-10-21" }), /DERIVED_WORKER_EXIT_3/);
  await assert.rejects(store.getObject("candidate-freshness", { signalDate: "2026-10-21", candidates: [] }), /DERIVED_WORKER_EXIT_3/);
});

test("the candidates of the day before come with their names, whether they are ranked today or not", async (t) => {
  const f = fixture(t);
  const store = f.open();
  const answer = await store.getObject("previous-candidates", { signalDate: "2026-10-20" });
  const candidates = f.rows.records.filter((row) => row.signalDate === "2026-10-19").map((row) => ({ code: row.code, market: row.market, leaderRank: 1 }));
  const members = buildCandidateFreshness({ ...f.rows, signalDate: "2026-10-20", candidates }).rows.filter((row) => row.status === "MAINTAIN");
  assert.ok(members.length > 0);
  assert.equal(answer.previousSignalDate, "2026-10-19");
  const sorted = (rows) => rows.sort((a, b) => a.code.localeCompare(b.code));
  assert.deepEqual(sorted(answer.rows), sorted(members.map(({ code, market, previousLeaderRank }) => ({ code, market, name: `종목${code}`, previousLeaderRank }))));
  assert.deepEqual((await store.getObject("previous-candidates", { signalDate: "2020-01-01" })).rows, []);
});

test("a stock bought at a frozen price counts nowhere, and its record stays in the files", async (t) => {
  const code = "001003";
  const frozen = { code, market: "KOSPI", signalDate: DATES[0] };
  const isFrozen = (row) => row.signalDate === frozen.signalDate && row.market === frozen.market && (row.code ?? row.ticker) === code;
  const f = fixture(t, {
    change(rows) {
      const record = rows.records.find(isFrozen);
      Object.assign(record, { signalPrice: 82300, entryOpen: 82300 });
      for (const outcome of Object.values(record.outcomes)) Object.assign(outcome, { exitPrice: 800, grossReturnPct: -99, netReturnPct: -99.26, returnPct: -99.26 });
      const seen = rows.ranking.find(isFrozen);
      Object.assign(seen, { currentPrice: 82300, entryPrice: 82300 });
      Object.assign(seen.outcome3, { exitPrice: 800, netReturnPct: -99.26 });
    }
  });
  const { records, selections, statuses, ranking } = f.rows;
  const kept = records.filter((row) => !isFrozen(row));
  const halted = haltedPriceKeys(records);
  assert.deepEqual([...halted], [`${DATES[0]}|KOSPI|${code}`]);
  const blocked = [...statuses, ...haltedPriceStatuses(halted)];
  const store = f.open();

  const paper = await store.getObject("paper-auto");
  same(paper, buildPaperAutoIntegrityArena({ records, selections, marketStatuses: blocked }));
  assert.ok(!JSON.stringify(paper.comparisonAccounts).includes("-99.26"));
  const lab = await store.getObject("strategy-paper-lab");
  same(lab, buildStrategyPaperLab({ records, selections, marketStatuses: blocked, summary: f.summary }));
  same(await store.getObject("ranking-validation"), buildRankingLiveSummary(ranking));
  assert.ok(!JSON.stringify(await store.getObject("ranking-validation")).includes("-99.26"));
  const { strategyId } = selections.find((row) => isFrozen({ ...row, code }) && row.members.some((member) => member.code === code));
  const detail = await store.getObject("strategy-validation-detail", { strategyId, market: "ALL", limit: 50 });
  same(detail, buildStrategyDetail(records, selections, { strategyId, limit: 50 }));
  assert.ok(detail.cohorts.flatMap(({ rows }) => rows).some((row) => row.status === "HALTED" && row.factors.leaderScore === 50), "the row keeps its reasons");
  const indexData = createMarketIndexTracker({ file: f.file("market-index-history.json") }).read();
  const simulation = await store.getObject("simulation-v2", { limit: 500 });
  const expected = buildSimulationV2ServerModel({ records: kept, selections, indexData, limit: 500 });
  same(simulation.rows, expected.rows);
  same(simulation.portfolio, expected.portfolio);
  same(await store.getObject("scoreboard"), withMarketMoves(buildStrategyScoreboard({ records, selections, sessions: indexData.markets.KOSPI.map(({ date }) => date), halted, arena: paper, lab }), indexData));
  assert.equal((await store.getObject("simulation-integrity")).schemaVersion, buildSimulationIntegrityModel({ records, selections, marketStatuses: statuses }).schemaVersion);
});

test("the rows of the full pass can be released before the simulation is built", async (t) => {
  const f = fixture(t);
  const collect = (candidateFile) => {
    const source = readOosSource({ historyFile: f.file(HISTORY), selectionFile: f.file(SELECTIONS), candidateFile });
    return { records: new WeakRef(source.records), selections: new WeakRef(source.selections), loadCandidates: source.loadCandidates };
  };
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc");
  for (const candidateFile of [path.join(f.root, "candidates.jsonl"), null]) {
    const kept = collect(candidateFile);
    // On a busy machine a background compile can hold the rows a moment longer. A real leak
    // holds them however often this asks.
    for (let round = 0; round < 40 && (kept.records.deref() || kept.selections.deref()); round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      gc();
    }
    assert.equal(kept.records.deref(), undefined);
    assert.equal(kept.selections.deref(), undefined);
    assert.ok(kept.loadCandidates().candidates.length > 0);
  }
});

test("a hanging worker is stopped, and closing never waits for one", async (t) => {
  const f = fixture(t);
  const hang = path.join(f.root, "hang.mjs");
  writeFileSync(hang, "process.on('message', () => {}); setInterval(() => {}, 1000);");
  await assert.rejects(f.open({ workerFile: hang, workerTimeoutMs: 300 }).get("paper-auto"), /DERIVED_WORKER_TIMEOUT/);
  const store = f.open({ workerFile: hang });
  const waiting = assert.rejects(store.get("paper-auto"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await store.close();
  await waiting;
  await assert.rejects(store.get("paper-auto"), /DERIVED_STORE_CLOSED/);
});

test("bad freshness requests keep their messages and never start a worker", async (t) => {
  const f = fixture(t);
  const store = f.open();
  await assert.rejects(store.get("candidate-freshness", { signalDate: "x", candidates: [] }), { message: "INVALID_CANDIDATE_FRESHNESS_SIGNAL_DATE", statusCode: 400 });
  await assert.rejects(store.get("candidate-freshness", { signalDate: DATES[0], candidates: [{ code: "1", market: "KOSPI" }] }), /INVALID_CANDIDATE_CODE:1/);
  assert.equal(parseFreshnessRequest({ signalDate: DATES[0], candidates: [{ code: "0126Z0", market: "KOSPI" }] }).candidates[0].code, "0126Z0", "one new kind of code must not fail the whole list");
  await assert.rejects(store.get("nope"), /UNKNOWN_DERIVED:nope/);
  assert.equal(f.events.length, 0);
});

test("the shared gate runs around the worker", async (t) => {
  const f = fixture(t);
  let inside = 0;
  const store = f.open({ runExclusive: async (task) => { inside += 1; return task(); } });
  await store.get("paper-auto");
  assert.equal(inside, 1);
});

test("JSONL reading matches a plain split for any chunk size", async (t) => {
  const f = fixture(t);
  const file = path.join(f.root, "x.jsonl");
  const text = `{"a":"가나다라"}\r\n\n  \n{"b":1}\nnot json\n{"long":"${"값".repeat(500)}"}\n{"signalDate":"2026-10-19"}`;
  writeFileSync(file, text);
  const expected = text.split(/\r?\n/).filter((line) => line.trim() && line !== "not json").map((line) => JSON.parse(line));
  for (const chunkBytes of [1, 7, 64, 100000]) {
    const rows = [];
    const { invalidLines } = await scanJsonl(file, (row, offset, bytes) => {
      assert.deepEqual(JSON.parse(readFileSync(file).subarray(offset, offset + bytes.length).toString()), row);
      rows.push(row);
    }, { chunkBytes });
    assert.deepEqual(rows, expected);
    assert.equal(invalidLines, 1);
  }
  assert.deepEqual(readJsonlRecordsSync(file), { records: expected, invalidLines: 1 });
  assert.deepEqual(readJsonlRecordsSync(path.join(f.root, "none")), { records: [], invalidLines: 0 });
  for (const chunkBytes of [1, 40, 100000]) {
    writeJsonlRecordsSync(file, expected, { chunkBytes });
    assert.equal(readFileSync(file, "utf8"), expected.map((row) => `${JSON.stringify(row)}\n`).join(""));
  }
  writeJsonlRecordsSync(file, []);
  assert.equal(readFileSync(file, "utf8"), "");
  assert.throws(() => writeJsonlRecordsSync(file, [{ a: 1 }, { b: 1n }]));
  assert.equal(readFileSync(file, "utf8"), "", "a failed write leaves the old file");
  assert.deepEqual(readdirSync(f.root).filter((name) => name.endsWith(".tmp")), []);
  const abandoned = [`${file}.123.1798065345623.tmp`, `${file}.9.1.tmp`];
  const unrelated = [`${file}.tmp`, `${file}.bak.1.2.tmp`, path.join(f.root, "y.jsonl.1.2.tmp")];
  for (const name of [...abandoned, ...unrelated]) writeFileSync(name, "partial");
  writeJsonlRecordsSync(file, [{ a: 1 }]);
  assert.deepEqual(readdirSync(f.root).filter((name) => name.endsWith(".tmp")).sort(), unrelated.map((name) => path.basename(name)).sort(), "copies of killed rewrites are removed");
  for (const blockBytes of [70, 300, 1 << 20]) assert.deepEqual(await lastSignalDates(f.file(HISTORY), { blockBytes }), ["2026-10-19", "2026-10-16"]);
});

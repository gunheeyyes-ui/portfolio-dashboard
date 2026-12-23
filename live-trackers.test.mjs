import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const dataDir = mkdtempSync(path.join(os.tmpdir(), "live-trackers-"));
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dataDir, "none.env"),
  DASHBOARD_DATA_DIR: dataDir,
  DASHBOARD_CACHE_DIR: dataDir,
  KIS_APP_KEY: "test",
  KIS_APP_SECRET: "test",
  KIS_BASE_URL: "http://127.0.0.1:9"
});
const { onTrackersIdle, scheduleRankingLiveMaintenance } = await import("./server/live-trackers.mjs");
const { createGate } = await import("./server/worker-gate.mjs");

after(() => rmSync(dataDir, { recursive: true, force: true }));

const DATES = ["20260901", "20260902", "20260903", "20260904", "20260907"];
const candles = (count) => DATES.slice(0, count).map((date, index) => ({
  date, open: 100 + index, high: 110 + index, low: 90 + index, close: 105 + index
}));
const historyByCode = (count) => new Map([["000001", candles(count)], ["000002", candles(count)]]);
const payload = {
  errors: [],
  rows: { KOSPI: [{ code: "000001", name: "가", price: 105 }], KOSDAQ: [{ code: "000002", name: "나", price: 105 }] }
};
const readRows = () => readFileSync(path.join(dataDir, "ranking-live-history.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));

function untilIdle(action) {
  const idle = new Promise((resolve) => onTrackersIdle(resolve));
  action();
  return idle;
}

test("the tracker process records a close, then fills outcomes from candles held by the server", async () => {
  await untilIdle(() => scheduleRankingLiveMaintenance({ payload, historyByCode: historyByCode(1), record: true }));
  const recorded = readRows();
  assert.deepEqual(recorded.map((row) => [row.signalDate, row.ticker, row.reviewRank]), [["2026-09-01", "000001", 1], ["2026-09-01", "000002", 1]]);
  assert.equal(recorded[0].outcome3, null);

  await untilIdle(() => scheduleRankingLiveMaintenance({ historyByCode: historyByCode(5) }));
  const evaluated = readRows();
  assert.equal(evaluated.length, 2);
  assert.equal(evaluated[0].entryPrice, 101);
  assert.equal(evaluated[0].outcome3.targetTradingDate, "20260907");
  assert.equal(evaluated[0].outcome3.exitPrice, 109);
});

test("heavy jobs run one at a time and a failure does not block the next", async () => {
  const runExclusive = createGate();
  const events = [];
  const job = (name, fail) => runExclusive(async () => {
    events.push(`${name}:start`);
    await new Promise((resolve) => setTimeout(resolve, 5));
    events.push(`${name}:end`);
    if (fail) throw new Error(name);
    return name;
  });
  const results = await Promise.allSettled([job("a", true), job("b"), job("c")]);
  assert.deepEqual(results.map((result) => result.status), ["rejected", "fulfilled", "fulfilled"]);
  assert.deepEqual(events, ["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
});

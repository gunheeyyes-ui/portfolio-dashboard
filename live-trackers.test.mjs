import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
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
const { latestRecordedClose, onTrackersIdle, recordsSettled, scheduleRankingLiveMaintenance, scheduleStrategyOosMaintenance } = await import("./server/live-trackers.mjs");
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
  return Promise.all([idle, action()]);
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

// Replaces the next child process; later ones are real again.
function nextFork(t, replacement) {
  const { fork } = childProcess;
  const restore = () => { childProcess.fork = fork; syncBuiltinESMExports(); };
  childProcess.fork = (...args) => { restore(); return replacement(() => fork(...args)); };
  syncBuiltinESMExports();
  t.after(restore);
}

const nextDay = (day) => ({ payload, historyByCode: new Map([["000001", candles(day)], ["000002", candles(day)]]), record: true });
const lastDate = () => readRows().at(-1).signalDate;

test("a killed recording is reported to whoever waits for it, and the next attempt records the day", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  nextFork(t, (fork) => {
    const child = fork();
    child.kill("SIGKILL");
    return child;
  });
  await untilIdle(() => {
    scheduleRankingLiveMaintenance(nextDay(2));
    return assert.rejects(recordsSettled(), /tracker worker exited/);
  });
  assert.equal(lastDate(), "2026-09-01");
  assert.match(logged.mock.calls[0].arguments[0], /ranking-live-tracker/);
  await untilIdle(() => scheduleRankingLiveMaintenance(nextDay(2)));
  await recordsSettled();
  assert.equal(lastDate(), "2026-09-02");
});

test("a child that cannot even start does not block later jobs", async (t) => {
  t.mock.method(console, "error", () => {});
  const failures = [
    () => { throw Object.assign(new Error("spawn ENOMEM"), { code: "ENOMEM" }); },
    // Out of file handles: fork() returns a child without a channel and reports later.
    () => {
      const child = Object.assign(new EventEmitter(), { kill: () => false });
      setImmediate(() => child.emit("error", new Error("spawn EMFILE")));
      return child;
    }
  ];
  for (const [index, failure] of failures.entries()) {
    nextFork(t, failure);
    await untilIdle(() => {
      scheduleRankingLiveMaintenance(nextDay(3 + index));
      return assert.rejects(recordsSettled());
    });
    await untilIdle(() => scheduleRankingLiveMaintenance(nextDay(3 + index)));
    assert.equal(lastDate(), ["2026-09-03", "2026-09-04"][index]);
  }
});

test("a child that never answers is stopped after ten minutes", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals = [];
  nextFork(t, () => {
    setImmediate(() => t.mock.timers.tick(10 * 60 * 1000));
    return Object.assign(new EventEmitter(), { send() {}, kill: (signal) => signals.push(signal) });
  });
  await untilIdle(() => {
    scheduleRankingLiveMaintenance(nextDay(5));
    return assert.rejects(recordsSettled(), /tracker worker timeout/);
  });
  assert.equal(signals[0], "SIGKILL");
  t.mock.timers.reset();
  await untilIdle(() => scheduleRankingLiveMaintenance(nextDay(5)));
  assert.equal(lastDate(), "2026-09-07");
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

test("a close refused for missing quotes still has to be recorded; an already recorded one is done", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  for (const reason of ["DEGRADED_REFRESH", "ALREADY_RECORDED"]) {
    nextFork(t, () => {
      const child = new EventEmitter();
      child.kill = () => {};
      child.send = () => setImmediate(() => child.emit("message", { type: "done", value: { recorded: false, reason } }));
      return child;
    });
    await untilIdle(() => {
      scheduleStrategyOosMaintenance(nextDay(3));
      return reason === "DEGRADED_REFRESH" ? assert.rejects(recordsSettled(), /DEGRADED_REFRESH/) : recordsSettled();
    });
  }
});

test("a restart trusts only a close that both trackers have recorded", () => {
  const write = (name, value) => writeFileSync(path.join(process.env.DASHBOARD_DATA_DIR, name), JSON.stringify(value));
  write("strategy-oos-state.json", { recordedDates: ["2026-12-23", "2026-12-24"] });
  write("ranking-live-summary.json", { dates: ["2026-12-23", "2026-12-22"] });
  assert.equal(latestRecordedClose(), "2026-12-23");
  write("ranking-live-summary.json", {});
  assert.equal(latestRecordedClose(), null);
});

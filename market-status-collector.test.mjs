import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildMarketStatusFromKisQuote } from "./market-integrity.js";
import { createMarketStatusCollector, phaseFor, readStatusCandidates, startMarketStatusCollector } from "./market-status-collector.mjs";
import { createStatusCandidateCollector } from "./server/derived/status-candidates.mjs";

test("reference-price discontinuity is a hard pre-entry block", () => {
  const status = buildMarketStatusFromKisQuote({
    temp_stop_yn: "N",
    sltr_yn: "N",
    mang_issu_cls_code: "00",
    invt_caful_yn: "N",
    mrkt_warn_cls_code: "00",
    short_over_yn: "N",
    stck_sdpr: "1000",
    stck_prdy_clpr: "10000"
  }, { signalDate: "2026-09-11", market: "KOSDAQ", code: "046070", phase: "EOD_PREENTRY" });
  assert.equal(status.flags.referencePriceDiscontinuity, true);
  assert.equal(status.blockEntry, true);
  assert(status.blockReasons.includes("REFERENCE_PRICE_DISCONTINUITY"));
});

const SIGNAL_DATE = "2026-10-16"; // a Friday
const EOD = "2026-10-16T07:00:00.000Z";
const SATURDAY = "2026-10-17T03:00:00.000Z";
const MONDAY_PREOPEN = "2026-10-18T23:00:00.000Z";
const MONDAY_SESSION = "2026-10-19T03:00:00.000Z";
const TUESDAY_EVENING = "2026-10-20T09:00:00.000Z";

function setup(t, { time = EOD, credentials = true } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "market-status-"));
  const saved = [process.env.KIS_APP_KEY, process.env.KIS_APP_SECRET];
  t.after(() => {
    rmSync(dataDir, { recursive: true, force: true });
    for (const [index, name] of ["KIS_APP_KEY", "KIS_APP_SECRET"].entries()) {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    }
  });
  process.env.KIS_APP_KEY = credentials ? "test" : "";
  process.env.KIS_APP_SECRET = credentials ? "test" : "";
  for (const name of ["error", "log"]) t.mock.method(console, name, () => {});

  const rows = ["000001", "000002", "000003"].map((code) => ({ signalDate: SIGNAL_DATE, market: "KOSPI", code, name: `종목${code}` }));
  writeFileSync(path.join(dataDir, "strategy-oos-history.jsonl"), "{}\n");
  const statusFile = path.join(dataDir, "market-status-history.jsonl");
  const calls = { reads: 0, quotes: [], warmed: [] };
  const clock = { now: time };
  const options = {
    dataDir,
    derived: {
      getObject: async (name) => {
        assert.equal(name, "status-candidates");
        calls.reads += 1;
        return { signalDate: SIGNAL_DATE, rows };
      },
      warm: async (reason) => { calls.warmed.push(reason); }
    },
    inquirePrice: async (code) => {
      calls.quotes.push(code);
      if (code === clock.failing) throw new Error("quote failed");
      return { stck_sdpr: "1000", stck_prdy_clpr: "1000" };
    },
    now: () => new Date(clock.now),
    delayMs: 0
  };
  const collector = createMarketStatusCollector(options);
  const recorded = () => readFileSync(statusFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { collector, options, calls, clock, dataDir, statusFile, recorded };
}

test("records every candidate once, in order, and retries only failed ones", async (t) => {
  const f = setup(t);
  f.clock.failing = "000002";
  assert.deepEqual(await f.collector.collect(), { signalDate: SIGNAL_DATE, phase: "EOD_PREENTRY", candidates: 3, pending: 3, recorded: 2, failed: 1 });
  assert.deepEqual(f.calls.warmed, ["market-status"]);
  f.clock.failing = null;
  assert.equal((await f.collector.collect()).recorded, 1);
  assert.deepEqual(f.recorded().map((row) => [row.code, row.phase, row.checkedAt]), ["000001", "000003", "000002"].map((code) => [code, "EOD_PREENTRY", EOD]));
});

test("nothing is read again while the inputs are unchanged and nothing is pending", async (t) => {
  const f = setup(t);
  await f.collector.collect();
  assert.equal((await f.collector.collect()).pending, 0);
  const reads = f.calls.reads;
  assert.deepEqual(await f.collector.collect(), { skipped: "NOTHING_PENDING" });
  assert.equal(f.calls.reads, reads);
  appendFileSync(path.join(f.dataDir, "strategy-oos-history.jsonl"), "{}\n");
  await f.collector.collect();
  assert.equal(f.calls.reads, reads + 1);
});

test("the session hours never open a file; later evenings are too late to record", async (t) => {
  const f = setup(t, { time: MONDAY_SESSION });
  assert.deepEqual(await f.collector.collect(), { skipped: "NOT_PREENTRY_WINDOW" });
  assert.equal(f.calls.reads, 0);
  f.clock.now = TUESDAY_EVENING;
  assert.deepEqual(await f.collector.collect(), { skipped: "NOT_PREENTRY_WINDOW" });
  assert.deepEqual(f.calls.quotes, []);
});

test("the running collector can be asked for a check right after the close is recorded", async (t) => {
  const f = setup(t);
  const running = startMarketStatusCollector(f.options);
  t.after(running.stop);
  assert.equal((await running.check()).recorded, 3);
  assert.equal(f.recorded().length, 3);
});

test("weekend and pre-open checks keep their phase names", async (t) => {
  for (const [time, phase] of [[SATURDAY, "WEEKEND_PREENTRY"], [MONDAY_PREOPEN, "PREOPEN"]]) {
    assert.equal((await setup(t, { time }).collector.collect()).phase, phase);
  }
  assert.equal(phaseFor(SIGNAL_DATE, { date: SIGNAL_DATE, weekday: "Fri", minuteOfDay: 15 * 60 + 34 }), null);
});

test("a failing derived worker does not cost the flags: the files are read directly", async (t) => {
  const f = setup(t);
  writeFileSync(path.join(f.dataDir, "strategy-oos-history.jsonl"),
    `${JSON.stringify({ signalDate: SIGNAL_DATE, market: "KOSPI", code: "000007", name: "가", factors: { mtt: true } })}\n`);
  f.options.derived.getObject = async () => { throw new Error("DERIVED_WORKER_TIMEOUT"); };
  assert.equal((await createMarketStatusCollector(f.options).collect()).recorded, 1);
  assert.deepEqual(f.recorded().map((row) => row.code), ["000007"]);
});

test("skip reasons: running, no history, no credentials", async (t) => {
  const f = setup(t, { credentials: false });
  const both = await Promise.all([f.collector.collect(), f.collector.collect()]);
  assert.deepEqual(both, [{ skipped: "NO_KIS_CREDENTIALS" }, { skipped: "RUNNING" }]);
  rmSync(path.join(f.dataDir, "strategy-oos-history.jsonl"));
  assert.deepEqual(await f.collector.collect(), { skipped: "NO_SIGNAL" });
  assert.deepEqual(await readStatusCandidates(f.dataDir), { signalDate: null, rows: [] });
});

test("the stocks on the home list are checked too, not only the paper candidates", () => {
  const collector = createStatusCandidateCollector();
  const add = (code, leaderRank, rs20) => collector.addRecord({ signalDate: SIGNAL_DATE, market: "KOSPI", code, name: code, factors: { leaderRank, rs20 } });
  for (let rank = 1; rank <= 14; rank += 1) add(String(rank).padStart(6, "0"), rank, rank % 7 === 2 ? null : 50);
  const { rows } = collector.result();
  assert.deepEqual(rows.map((row) => Number(row.code)), [1, 3, 4, 5, 6, 7, 8, 10, 11, 12]);
  assert.deepEqual(Object.keys(rows[0]), ["signalDate", "market", "code", "name"]);
});

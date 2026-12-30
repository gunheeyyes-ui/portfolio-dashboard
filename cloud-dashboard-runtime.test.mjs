import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CLOUD_SNAPSHOT_SCHEMA,
  cloudFullDataMode,
  createCloudSnapshotManager,
  createSnapshotStore,
  marketRefreshQualityIssue,
  scheduledRefreshKind
} from "./cloud-dashboard-runtime.js";

function fixture(generatedAt = "2026-08-13T07:00:00.000Z") {
  return {
    schemaVersion: CLOUD_SNAPSHOT_SCHEMA,
    generatedAt,
    marketDataAsOf: "2026-08-13",
    dataMode: "EOD_FULL",
    marketCounts: { KOSPI: 1, KOSDAQ: 1 },
    marketScreener: { rows: { KOSPI: [{ code: "005930" }], KOSDAQ: [{ code: "035720" }] } },
    portfolio: { rows: [{ code: "005930" }] },
    refresh: { status: "SUCCESS", lastSuccessAt: generatedAt }
  };
}

function tempStore(options = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "portfolio-cloud-"));
  const snapshotFile = path.join(dir, "latest-snapshot.json");
  const stateFile = path.join(dir, "refresh-state.json");
  return {
    dir,
    snapshotFile,
    stateFile,
    store: createSnapshotStore({ snapshotFile, stateFile, ...options })
  };
}

function marketPayload(kospiCount, kosdaqCount, liveRatio = 1) {
  const rows = (count) => Array.from({ length: count }, (_, index) => ({
    code: String(index),
    price: 1000,
    live: index < Math.floor(count * liveRatio)
  }));
  return { rows: { KOSPI: rows(kospiCount), KOSDAQ: rows(kosdaqCount) } };
}

test("market quality rejects partial universe before OOS snapshot", () => {
  assert.match(marketRefreshQualityIssue(marketPayload(29, 30)), /Incomplete market refresh/);
});

test("market quality rejects weak live quote coverage", () => {
  assert.match(marketRefreshQualityIssue(marketPayload(80, 80, 0.8)), /Incomplete quote coverage/);
});

test("market quality rejects quotes of a day without trades", () => {
  const payload = marketPayload(80, 80);
  for (const volume of [0, null]) {
    for (const row of payload.rows.KOSDAQ) row.quote = { volume };
    assert.equal(marketRefreshQualityIssue(payload), "Incomplete quote coverage: 80/160");
  }
});

test("market quality rejects a refresh whose list of the largest companies did not arrive", () => {
  const payload = marketPayload(80, 80);
  assert.match(marketRefreshQualityIssue(payload, { minRankedRows: 50 }), /Incomplete market cap ranking: KOSPI 0, KOSDAQ 0/);
  for (const rows of Object.values(payload.rows)) for (const row of rows) row.scout = { rs20: 50 };
  assert.equal(marketRefreshQualityIssue(payload, { minRankedRows: 50 }), null);
});

test("market quality accepts complete live universe", () => {
  assert.equal(marketRefreshQualityIssue(marketPayload(80, 80, 0.95)), null);
});

test("snapshot persists and loads as last-known-good", () => {
  const item = tempStore();
  try {
    item.store.writeSnapshot(fixture());
    assert.deepEqual(item.store.readSnapshot(), fixture());
  } finally {
    rmSync(item.dir, { recursive: true, force: true });
  }
});

test("malformed persisted snapshot is ignored by manager", () => {
  const item = tempStore();
  try {
    writeFileSync(item.snapshotFile, "{broken", "utf8");
    const manager = createCloudSnapshotManager({
      store: item.store,
      performRefresh: async () => fixture()
    });
    assert.equal(manager.load(), null);
    assert.equal(manager.getState().status, "error");
  } finally {
    rmSync(item.dir, { recursive: true, force: true });
  }
});

test("failed atomic write preserves previous snapshot", () => {
  const item = tempStore();
  try {
    item.store.writeSnapshot(fixture());
    const failingStore = createSnapshotStore({
      snapshotFile: item.snapshotFile,
      stateFile: item.stateFile,
      fs: {
        writeFileSync(filePath, content, encoding) {
          if (String(filePath).includes("latest-snapshot.json.")) throw new Error("disk full");
          writeFileSync(filePath, content, encoding);
        }
      }
    });
    assert.throws(() => failingStore.writeSnapshot(fixture("2026-08-13T08:00:00.000Z")), /disk full/);
    assert.equal(JSON.parse(readFileSync(item.snapshotFile, "utf8")).generatedAt, fixture().generatedAt);
  } finally {
    rmSync(item.dir, { recursive: true, force: true });
  }
});

test("single-flight joins concurrent refresh requests", async () => {
  const item = tempStore();
  let executions = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    const manager = createCloudSnapshotManager({
      store: item.store,
      performRefresh: async () => {
        executions += 1;
        await gate;
        return fixture();
      }
    });
    const first = manager.run("full", "test");
    const second = manager.run("full", "test");
    assert.equal(first.accepted, true);
    assert.equal(second.accepted, false);
    assert.equal(second.joined, true);
    assert.equal(first.promise, second.promise);
    release();
    await first.promise;
    assert.equal(executions, 1);
  } finally {
    rmSync(item.dir, { recursive: true, force: true });
  }
});

test("refresh failure keeps memory and disk snapshot", async () => {
  const item = tempStore();
  try {
    item.store.writeSnapshot(fixture());
    const manager = createCloudSnapshotManager({
      store: item.store,
      performRefresh: async () => { throw new Error("KIS unavailable"); }
    });
    manager.load();
    await assert.rejects(manager.run("full", "test").promise, /KIS unavailable/);
    assert.equal(manager.getSnapshot().generatedAt, fixture().generatedAt);
    assert.equal(item.store.readSnapshot().generatedAt, fixture().generatedAt);
    assert.equal(manager.getState().status, "error");
  } finally {
    rmSync(item.dir, { recursive: true, force: true });
  }
});

test("full recompute is only EOD-confirmed after the close on the same trading date", () => {
  assert.equal(cloudFullDataMode({
    tradingDate: "2026-10-07",
    date: new Date("2026-10-07T02:30:00Z")
  }), "INTRADAY_FULL");
  assert.equal(cloudFullDataMode({
    tradingDate: "2026-10-07",
    date: new Date("2026-10-07T06:31:00Z")
  }), "EOD_FULL");
  assert.equal(cloudFullDataMode({
    tradingDate: "2026-10-06",
    date: new Date("2026-10-07T07:00:00Z")
  }), "INTRADAY_FULL");
});

test("scheduler uses Seoul weekdays and separates intraday from EOD", () => {
  assert.equal(scheduledRefreshKind({ date: new Date("2026-08-13T01:00:00Z") }), "intraday");
  assert.equal(scheduledRefreshKind({ date: new Date("2026-08-13T06:51:00Z") }), "full");
  assert.equal(scheduledRefreshKind({ date: new Date("2026-08-15T01:00:00Z") }), null);
});

const kst = (time) => new Date(`${time}:00+09:00`);
const due = (day, times, options) => times.map((time) => scheduledRefreshKind({ date: kst(`${day}T${time}`), ...options }));

test("nothing is due on a closed day, and the evening before it is an ordinary one", () => {
  assert.deepEqual(due("2026-12-31", ["08:50", "09:00", "11:00", "15:30", "15:50", "17:50"]), Array(6).fill(null));
  assert.deepEqual(due("2026-12-30", ["15:30", "15:31", "15:50", "18:00", "18:01"]), ["intraday", null, "full", "full", null]);
  assert.deepEqual(due("2026-12-30", ["16:20"], { state: { lastEodTradingDate: "2026-12-30" } }), [null]);
});

test("a day that opens or closes late is refreshed in its own hours", () => {
  assert.deepEqual(due("2027-01-04", ["08:50", "09:30", "09:59", "10:00", "10:05", "15:50"]), [null, null, null, "intraday", "intraday", "full"]);
  assert.deepEqual(due("2027-11-18", ["09:30", "15:51", "16:30", "16:31", "16:49", "16:50"]), [null, "intraday", "intraday", null, null, "full"]);
});

test("the broker's answer decides about a day, without one the list does", () => {
  const times = ["09:30", "15:50"];
  assert.deepEqual(due("2027-01-05", times, { openDays: { "2027-01-05": false } }), [null, null], "a holiday declared later");
  assert.deepEqual(due("2027-03-01", times, { openDays: { "2027-03-01": true } }), ["intraday", "full"]);
  assert.deepEqual(due("2027-01-05", times, { openDays: {} }), ["intraday", "full"]);
  assert.deepEqual(due("2027-03-01", times), [null, null]);
});

test("a full recompute holds the close when it began after the last session was over", () => {
  const mode = (time, tradingDate, openDays) => cloudFullDataMode({ tradingDate, date: kst(time), openDays });
  assert.equal(mode("2026-12-31T11:00", "2026-12-30"), "EOD_FULL", "by hand on a closed day");
  assert.equal(mode("2026-12-31T11:00", "2026-12-29"), "INTRADAY_FULL", "the last close did not arrive");
  assert.equal(mode("2027-01-04T08:50", "2026-12-30"), "INTRADAY_FULL");
  assert.equal(mode("2027-11-18T15:50", "2027-11-18"), "INTRADAY_FULL");
  assert.equal(mode("2027-11-18T16:50", "2027-11-18"), "EOD_FULL");
  assert.equal(mode("2027-01-05T11:00", "2027-01-04", { "2027-01-05": false }), "EOD_FULL");
});

test("a failure from before counts for nothing while the last close is all there can be", () => {
  const failed = { status: "error", error: "MARKET_CLOSED_OR_NO_EOD_DATA: latest trading date 2026-12-30" };
  const at = (time, { generatedAt = "2026-12-30T16:01", marketDataAsOf = "2026-12-30", dataMode = "EOD_FULL", openDays = {} } = {}) => {
    const snapshot = { generatedAt: kst(generatedAt).toISOString(), marketDataAsOf, dataMode };
    const manager = createCloudSnapshotManager({
      store: { readState: () => failed, readSnapshot: () => snapshot }, now: () => kst(time), openDays: () => openDays
    });
    manager.load();
    const { status, dataMode: served, closedToday } = manager.getState();
    return [status, served, closedToday];
  };
  const yearEnd = { reason: "연말 휴장", lastSession: "2026-12-30" };
  assert.deepEqual(at("2026-12-31T11:00"), ["idle", "EOD_FULL", yearEnd]);
  assert.deepEqual(at("2026-12-31T16:20", { generatedAt: "2026-12-31T15:20", dataMode: "INTRADAY_PARTIAL" }), ["idle", "EOD_FULL", yearEnd],
    "refreshed on the closed day itself, before its holiday was known");
  assert.deepEqual(at("2027-01-04T08:50"), ["idle", "EOD_FULL", null]);
  assert.deepEqual(at("2027-01-04T09:30"), ["idle", "EOD_FULL", null], "opens at 10:00");
  assert.deepEqual(at("2027-01-05T11:00", { marketDataAsOf: "2027-01-04", generatedAt: "2027-01-04T16:01", openDays: { "2027-01-05": false } }),
    ["idle", "EOD_FULL", { reason: "임시 휴장", lastSession: "2027-01-04" }]);

  assert.equal(at("2027-01-04T10:05")[0], "error", "the session runs and its prices are missing");
  assert.equal(at("2026-12-30T16:20")[0], "error", "on a trading day a failure is told");
  assert.deepEqual(at("2026-12-31T11:00", { generatedAt: "2026-12-30T15:20", marketDataAsOf: "2026-12-29", dataMode: "INTRADAY_PARTIAL" }),
    ["error", "INTRADAY_PARTIAL", yearEnd], "the last close never arrived");
  assert.deepEqual(at("2026-12-31T11:00", { generatedAt: "2026-12-30T14:00", dataMode: "INTRADAY_FULL" }), ["error", "INTRADAY_FULL", yearEnd]);
});

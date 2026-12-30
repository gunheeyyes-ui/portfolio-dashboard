import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const dataDir = mkdtempSync(path.join(os.tmpdir(), "cloud-scheduler-"));
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dataDir, "none.env"),
  DASHBOARD_DATA_DIR: dataDir,
  DASHBOARD_CACHE_DIR: dataDir,
  KIS_APP_KEY: "",
  KIS_APP_SECRET: ""
});
const { createSchedulerTick } = await import("./server/cloud.mjs");

after(() => rmSync(dataDir, { recursive: true, force: true }));

const TODAY = "2026-12-24";
const kst = (time, day = TODAY) => Date.parse(`${day}T${time}:00+09:00`);

function setup(t, { loaded = null, state = {}, latestRecordedDate = "2026-12-23", recorded, failures = [], calendar }) {
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: kst("15:51") });
  const runs = [];
  const snapshot = { dataMode: "EOD_FULL", marketDataAsOf: TODAY };
  const tick = createSchedulerTick({
    manager: {
      load: () => loaded,
      getState: () => ({ isRefreshing: false, ...state }),
      getSnapshot: () => snapshot,
      run: (kind) => {
        runs.push(kind);
        const failure = failures.shift();
        return { promise: failure ? Promise.reject(new Error(failure)) : Promise.resolve(snapshot) };
      }
    },
    recorded, latestRecordedDate, onEod: () => {}, calendar
  });
  return { runs, at: async (time, day) => { t.mock.timers.setTime(kst(time, day)); await tick(); } };
}

test("a close that was refreshed but not recorded is refreshed again after 20 minutes, then left alone", async (t) => {
  let attempts = 0;
  const { runs, at } = setup(t, { recorded: async () => { attempts += 1; if (attempts === 1) throw new Error("tracker worker exited (SIGKILL)"); } });
  await at("15:51");
  await at("15:52");
  assert.equal(runs.length, 1, "not at once: a refresh is hundreds of KIS calls");
  await at("16:12");
  assert.deepEqual(runs, ["full", "full"]);
  await at("16:40");
  assert.equal(runs.length, 2);
});

test("a refused token is retried after a minute, any other failure after 20", async (t) => {
  const refused = "접근토큰 발급 잠시 후 다시 시도하세요(1분당 1회)";
  const { runs, at } = setup(t, { recorded: async () => {}, failures: [refused, "Incomplete quote coverage: 186/212"] });
  await at("15:51");
  await at("15:52");
  assert.equal(runs.length, 1, "the minute is not over");
  await at("15:53");
  assert.equal(runs.length, 2);
  await at("15:55");
  await at("16:12");
  assert.equal(runs.length, 2, "the second failure was not about the token");
  await at("16:13");
  assert.deepEqual(runs, ["full", "full", "full"]);
  await at("16:40");
  assert.equal(runs.length, 3);
});

test("after a restart the snapshot alone does not count as recorded", async (t) => {
  const loaded = { dataMode: "EOD_FULL", marketDataAsOf: TODAY };
  const missing = setup(t, { loaded, latestRecordedDate: "2026-12-23", recorded: async () => {} });
  await missing.at("16:20");
  assert.deepEqual(missing.runs, ["full"]);
});

test("after a restart a recorded close is not refreshed again", async (t) => {
  const done = setup(t, { loaded: { dataMode: "EOD_FULL", marketDataAsOf: TODAY }, latestRecordedDate: TODAY, recorded: async () => {} });
  await done.at("16:20");
  assert.deepEqual(done.runs, []);
});

test("nothing runs on a closed day, and the first session of the year starts at 10:00", async (t) => {
  const { runs, at } = setup(t, { recorded: async () => {} });
  for (const time of ["08:50", "09:30", "11:00", "15:51", "17:00"]) await at(time, "2026-12-31");
  for (const time of ["08:50", "09:30"]) await at(time, "2027-01-04");
  assert.deepEqual(runs, []);
  await at("10:05", "2027-01-04");
  assert.deepEqual(runs, ["intraday"]);
});

test("the first step of a day waits for the broker's answer, and goes by the list when there is none", async (t) => {
  let known = {};
  const calendar = { days: () => known, ensure: async () => { await null; known = { "2027-01-05": false }; } };
  const holiday = setup(t, { recorded: async () => {}, calendar });
  for (const time of ["09:01", "15:51"]) await holiday.at(time, "2027-01-05");
  assert.deepEqual(holiday.runs, []);
  t.mock.reset();
  const unanswered = setup(t, { recorded: async () => {}, calendar: { days: () => ({}), ensure: async () => {} } });
  await unanswered.at("09:01", "2027-01-05");
  assert.deepEqual(unanswered.runs, ["intraday"]);
});

test("restarts do not shorten the 20 minutes between full refreshes", async (t) => {
  const state = { kind: "full", lastAttemptAt: new Date(kst("15:51")).toISOString() };
  const { runs, at } = setup(t, { state, recorded: async () => {} });
  await at("16:02");
  assert.deepEqual(runs, []);
  await at("16:12");
  assert.deepEqual(runs, ["full"]);
});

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
const kst = (time) => Date.parse(`${TODAY}T${time}:00+09:00`);

function setup(t, { loaded = null, state = {}, latestRecordedDate = "2026-12-23", recorded }) {
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: kst("15:51") });
  const runs = [];
  const snapshot = { dataMode: "EOD_FULL", marketDataAsOf: TODAY };
  const tick = createSchedulerTick({
    manager: {
      load: () => loaded,
      getState: () => ({ isRefreshing: false, ...state }),
      getSnapshot: () => snapshot,
      run: (kind) => { runs.push(kind); return { promise: Promise.resolve(snapshot) }; }
    },
    recorded, latestRecordedDate, onEod: () => {}
  });
  return { runs, at: async (time) => { t.mock.timers.setTime(kst(time)); await tick(); } };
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

test("restarts do not shorten the 20 minutes between full refreshes", async (t) => {
  const state = { kind: "full", lastAttemptAt: new Date(kst("15:51")).toISOString() };
  const { runs, at } = setup(t, { state, recorded: async () => {} });
  await at("16:02");
  assert.deepEqual(runs, []);
  await at("16:12");
  assert.deepEqual(runs, ["full"]);
});

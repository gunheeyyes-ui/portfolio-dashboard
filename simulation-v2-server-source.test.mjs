import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const routes = read("./server/routes.mjs");
const marketIndex = read("./server/market-index.mjs");
const liveTrackers = read("./server/live-trackers.mjs");
const cloud = read("./server/cloud.mjs");
const tracker = readFileSync(new URL("./strategy-oos-tracker.js", import.meta.url), "utf8");
const frontend = readFileSync(new URL("./public/simulator-v2.js", import.meta.url), "utf8");

test("Simulation V2 has a server-side full-history endpoint instead of the old 120-cohort browser join", () => {
  assert.match(routes, /"\/api\/simulation-v2": \{ any: simulationV2 \}/);
  assert.match(routes, /sendDerived\(req, res, "simulation-v2"/);
  assert.doesNotMatch(frontend, /strategy-validation\/detail/);
  assert.doesNotMatch(frontend, /limit:\s*"120"/);
  assert.match(frontend, /\/api\/simulation-v2/);
});

test("OOS records freeze consensus and add entry-day execution diagnostics", () => {
  assert.match(tracker, /frozenConsensus:\s*freezeBaseConsensus\(factors\)/);
  assert.match(tracker, /entryDayOutcome/);
  assert.match(tracker, /entryGapPct/);
  assert.match(tracker, /universeMeta/);
});

test("real market index history is maintained automatically and screener expansion is explicit/configurable", () => {
  assert.match(marketIndex, /inquire-daily-indexchartprice/);
  assert.match(marketIndex, /FHKUP03500100/);
  assert.match(liveTrackers, /scheduleMarketIndexMaintenance\(\{ force: true \}\)/);
  assert.match(cloud, /CLOUD_SCREENER_LIMIT \|\| 100/);
});

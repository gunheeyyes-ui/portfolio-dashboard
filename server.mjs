// Entry point: build the app, listen, then start the background work.
import http from "node:http";
import { existsSync } from "node:fs";

import {
  CLOUD_MODE,
  DASHBOARD_CACHE_DIR,
  DASHBOARD_DATA_DIR,
  HOST,
  PORT,
  RANKING_LIVE_HISTORY_FILE,
  STRATEGY_OOS_HISTORY_FILE
} from "./server/config.mjs";
import { startMarketStatusCollector } from "./market-status-collector.mjs";
import { cloudManager, onCloudRefresh, startCloudScheduler } from "./server/cloud.mjs";
import { createDerivedStore } from "./server/derived/index.mjs";
import { onTrackersIdle, scheduleRankingLiveMaintenance, scheduleStrategyOosMaintenance } from "./server/live-trackers.mjs";
import { scheduleMarketIndexMaintenance } from "./server/market-index.mjs";
import { createMarketViews } from "./server/market-views.mjs";
import { createRequestHandler, createRoutes } from "./server/routes.mjs";
import { stockEasyCache } from "./server/screener.mjs";
import { structuredLog } from "./server/util.mjs";
import { heavyWorkGate } from "./server/worker-gate.mjs";

const derived = createDerivedStore({
  dataDir: DASHBOARD_DATA_DIR,
  cacheDir: DASHBOARD_CACHE_DIR,
  log: structuredLog,
  runExclusive: heavyWorkGate
});
const views = createMarketViews({ derived, cloudManager });
const server = http.createServer(createRequestHandler({ routes: createRoutes({ derived, views, cloudManager }) }));

// Builds the home page's answer ahead of the first visitor.
async function warmScreener() {
  if (CLOUD_MODE) await views.cloudEntity("screener").catch((error) => structuredLog("SCREENER_WARM_FAILED", { message: error.message }));
}

function warmDerived(reason) {
  return derived.warm(reason).catch((error) => structuredLog("DERIVED_WARM_FAILED", { reason, message: error?.message ?? String(error) }));
}

async function startBackgroundWork() {
  if (CLOUD_MODE) startCloudScheduler();
  scheduleMarketIndexMaintenance();
  // Today's halt and warning flags right after the close is recorded, so the
  // 16:10 digest does not depend on where the 30-minute rhythm happens to fall.
  const statusCollector = startMarketStatusCollector({ derived });
  onTrackersIdle(() => warmDerived("trackers").then(statusCollector.check));
  // Fire-and-forget: never blocks start-up or any request.
  stockEasyCache.ensureFresh();
  setInterval(() => stockEasyCache.ensureFresh(), 5 * 60 * 1000);

  // Home page first, then the validation pages, and only then the evaluation of
  // old signals, which rewrites the files the first two are derived from.
  await warmScreener();
  await warmDerived("startup");
  if (existsSync(RANKING_LIVE_HISTORY_FILE)) scheduleRankingLiveMaintenance();
  if (existsSync(STRATEGY_OOS_HISTORY_FILE)) scheduleStrategyOosMaintenance();
}

onCloudRefresh(warmScreener);
server.listen(PORT, HOST, () => {
  console.log(`Portfolio signal dashboard: http://${HOST}:${PORT}`);
  startBackgroundWork();
});

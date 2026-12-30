// Cloud mode: persisted snapshot, scheduled refreshes and their quality gate.
import path from "node:path";

import {
  CLOUD_SNAPSHOT_SCHEMA,
  cloudFullDataMode,
  createCloudSnapshotManager,
  createSnapshotStore,
  kstParts,
  marketRefreshQualityIssue,
  scheduledRefreshKind
} from "../cloud-dashboard-runtime.js";
import { CLOUD_MODE, DASHBOARD_DATA_DIR } from "./config.mjs";
import { latestRecordedClose, recordsSettled } from "./live-trackers.mjs";
import { kisMetricsDelta, kisMetricsSnapshot } from "./kis-client.mjs";
import { fetchQuote } from "./market-data.mjs";
import { openDays } from "./open-days.mjs";
import { buildSnapshot } from "./portfolio.mjs";
import { buildMarketScreener } from "./screener.mjs";
import { recordDailySimulation } from "./simulation-ledger.mjs";
import { mapLimit, structuredLog, withRetry } from "./util.mjs";

function assertFullRefreshQuality(marketScreener) {
  const qualityIssue = marketRefreshQualityIssue(marketScreener, {
    minMarketRows: process.env.CLOUD_MIN_MARKET_ROWS || 80,
    minLiveRatio: process.env.CLOUD_MIN_LIVE_RATIO || 0.9,
    minRankedRows: 50
  });
  if (qualityIssue) throw new Error(qualityIssue);
}

/**
 * The holdings never hold up the market data. While the account does not answer the earlier
 * ones stay, marked with a "balance" error; an account without holdings has answered.
 */
export async function refreshPortfolio(previous, build) {
  let fresh = null;
  let failure;
  try {
    fresh = await build();
    failure = fresh.errors.find(({ type }) => type === "balance");
    if (!failure) return fresh;
  } catch (error) {
    failure = { type: "balance", message: error.message };
  }
  // A list typed in by hand only stands in for the account: there the newest prices are the better ones.
  const kept = previous?.source === "kis-balance" ? previous : fresh ?? previous ?? { rows: [] };
  return { ...kept, errors: [...(kept.errors ?? []).filter(({ type }) => type !== "balance"), failure] };
}

function buildCloudEnvelope({ marketScreener, portfolioSnapshot, dataMode, startedAt, previousSnapshot, metrics }) {
  const completedAt = new Date();
  const marketCounts = {
    KOSPI: marketScreener.rows?.KOSPI?.length ?? 0,
    KOSDAQ: marketScreener.rows?.KOSDAQ?.length ?? 0
  };
  return {
    schemaVersion: CLOUD_SNAPSHOT_SCHEMA,
    generatedAt: completedAt.toISOString(),
    marketDataAsOf: marketScreener.marketDataAsOf ?? previousSnapshot?.marketDataAsOf ?? null,
    refreshStartedAt: startedAt.toISOString(),
    refreshCompletedAt: completedAt.toISOString(),
    refreshDurationMs: completedAt.getTime() - startedAt.getTime(),
    dataMode,
    marketCounts,
    marketScreener,
    portfolio: portfolioSnapshot,
    refresh: {
      status: "SUCCESS",
      lastSuccessAt: completedAt.toISOString(),
      lastAttemptAt: startedAt.toISOString(),
      lastError: null,
      kis: metrics,
      rssBytes: process.memoryUsage().rss
    }
  };
}

async function performCloudFullRefresh({ previousSnapshot, startedAt, reason }) {
  const before = kisMetricsSnapshot();
  const screenerLimit = Math.min(150, Math.max(60, Number(process.env.CLOUD_SCREENER_LIMIT || 100)));
  const marketScreener = await buildMarketScreener(screenerLimit, true, "ALL");
  assertFullRefreshQuality(marketScreener);
  const tradingDate = marketScreener.marketDataAsOf;
  const today = kstParts().date;
  if (reason === "schedule" && tradingDate && tradingDate !== today) {
    throw new Error(`MARKET_CLOSED_OR_NO_EOD_DATA: latest trading date ${tradingDate}`);
  }
  return buildCloudEnvelope({
    marketScreener,
    portfolioSnapshot: await refreshPortfolio(previousSnapshot?.portfolio, () => buildSnapshot(true, true)),
    dataMode: cloudFullDataMode({ tradingDate, date: startedAt, openDays: openDays.days() }),
    startedAt,
    previousSnapshot,
    metrics: kisMetricsDelta(before)
  });
}

async function performCloudIntradayRefresh({ previousSnapshot, startedAt }) {
  if (!previousSnapshot) return performCloudFullRefresh({ previousSnapshot, startedAt, reason: "bootstrap" });
  const before = kisMetricsSnapshot();
  const failures = [];
  const rows = {};
  for (const market of ["KOSPI", "KOSDAQ"]) {
    rows[market] = await mapLimit(previousSnapshot.marketScreener.rows[market], 3, async (row) => {
      try {
        const quote = await withRetry(() => fetchQuote(row.code, true), 2);
        return {
          ...row,
          price: quote.price ?? row.price,
          quote: { ...(row.quote ?? {}), ...quote },
          live: Boolean(quote.price),
          changeRate: quote.changeRate ?? row.changeRate,
          tradingValue: quote.tradingValue ?? row.tradingValue
        };
      } catch (error) {
        failures.push({ code: row.code, market, message: error.message });
        return row;
      }
    });
  }
  const totalRows = rows.KOSPI.length + rows.KOSDAQ.length;
  if (failures.length > Math.max(10, totalRows * 0.1)) {
    throw new Error(`Intraday quote coverage failed: ${failures.length}/${totalRows}`);
  }
  const portfolioSnapshot = await refreshPortfolio(previousSnapshot.portfolio, () => buildSnapshot(true, false));
  const now = new Date().toISOString();
  const marketScreener = {
    ...previousSnapshot.marketScreener,
    asOf: now,
    rows,
    intradayErrors: failures
  };
  return buildCloudEnvelope({
    marketScreener,
    portfolioSnapshot,
    dataMode: "INTRADAY_PARTIAL",
    startedAt,
    previousSnapshot,
    metrics: kisMetricsDelta(before)
  });
}

const cloudStore = CLOUD_MODE ? createSnapshotStore({
  snapshotFile: path.join(DASHBOARD_DATA_DIR, "latest-snapshot.json"),
  stateFile: path.join(DASHBOARD_DATA_DIR, "refresh-state.json")
}) : null;
let refreshListener = () => {};

/** Called after every successful refresh, once the new snapshot is served. */
export function onCloudRefresh(listener) {
  refreshListener = listener;
}

export const cloudManager = CLOUD_MODE ? createCloudSnapshotManager({
  store: cloudStore,
  openDays: openDays.days,
  logger: (event, fields) => {
    structuredLog(event, fields);
    if (event === "REFRESH_SUCCESS") refreshListener();
  },
  performRefresh: ({ kind, ...context }) => kind === "intraday"
    ? performCloudIntradayRefresh(context)
    : performCloudFullRefresh(context)
}) : null;

// KIS issues one token a minute per key. The refusal comes before any quote
// request, so the close need not wait the 20 minutes meant for a full refresh.
const TOKEN_REFUSED = /접근토큰 발급 잠시 후/;
const EOD_RETRY_MS = 20 * 60_000;
const TOKEN_RETRY_MS = 70_000;

/**
 * One scheduler step per call. A day counts as done only when its close has been
 * recorded as well: the records are never back-filled, so while one is missing
 * the EOD refresh is due again (every 20 minutes until 18:00, and after a restart).
 */
export function createSchedulerTick({ manager, recorded = recordsSettled, latestRecordedDate, onEod = recordDailySimulation, calendar = openDays }) {
  const loaded = manager.load();
  // Keeps the 20 minutes between full refreshes across a restart.
  const previous = manager.getState();
  const cloudSchedulerState = {
    lastIntradayAttemptAt: null,
    lastEodAttemptAt: previous.kind === "full" ? previous.lastAttemptAt ?? null : null,
    lastEodTradingDate: loaded?.dataMode === "EOD_FULL" && loaded.marketDataAsOf === latestRecordedDate ? loaded.marketDataAsOf : null,
    marketClosedDate: null
  };
  return async () => {
    await calendar.ensure();
    const now = new Date();
    const kind = scheduledRefreshKind({
      date: now,
      state: cloudSchedulerState,
      openDays: calendar.days(),
      intradayIntervalMinutes: Number(process.env.CLOUD_INTRADAY_INTERVAL_MINUTES || 10),
      eodHour: Number(process.env.CLOUD_EOD_HOUR || 15),
      eodMinute: Number(process.env.CLOUD_EOD_MINUTE || 50)
    });
    if (!kind || manager.getState().isRefreshing) return;
    if (kind === "intraday") cloudSchedulerState.lastIntradayAttemptAt = now.toISOString();
    else cloudSchedulerState.lastEodAttemptAt = now.toISOString();
    const task = manager.run(kind, "schedule");
    return task.promise.then(async (snapshot) => {
      if (kind !== "full") return;
      onEod("schedule-eod", manager.getSnapshot());
      try {
        await recorded();
        cloudSchedulerState.lastEodTradingDate = snapshot.marketDataAsOf;
      } catch (error) {
        structuredLog("EOD_RECORD_INCOMPLETE", { signalDate: snapshot.marketDataAsOf, message: error?.message ?? String(error) });
      }
    }).catch((error) => {
      if (/MARKET_CLOSED_OR_NO_EOD_DATA/.test(error.message)) cloudSchedulerState.marketClosedDate = kstParts(now).date;
      else if (kind === "full" && TOKEN_REFUSED.test(error.message)) {
        cloudSchedulerState.lastEodAttemptAt = new Date(now.getTime() - EOD_RETRY_MS + TOKEN_RETRY_MS).toISOString();
      }
    });
  };
}

export function startCloudScheduler() {
  if (!cloudManager) return;
  const tick = createSchedulerTick({ manager: cloudManager, latestRecordedDate: latestRecordedClose() });
  setInterval(tick, 30_000).unref();
  setTimeout(() => {
    if (!cloudManager.getSnapshot()) cloudManager.run("full", "bootstrap");
    else tick();
  }, 250).unref();
}

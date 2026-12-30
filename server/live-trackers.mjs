// Ranking V2 and strategy out-of-sample trackers: what to record, when, and the
// child process that does the file work.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  RANKING_LIVE_HISTORY_FILE,
  RANKING_LIVE_SUMMARY_FILE,
  STRATEGY_OOS_HISTORY_FILE,
  STRATEGY_OOS_SELECTION_FILE,
  STRATEGY_OOS_STATE_FILE,
  STRATEGY_OOS_SUMMARY_FILE,
  hasKisKeys
} from "./config.mjs";
import { fetchHistory } from "./market-data.mjs";
import { scheduleMarketIndexMaintenance } from "./market-index.mjs";
import { readJsonFileSafe, structuredLog } from "./util.mjs";
import { heavyWorkGate } from "./worker-gate.mjs";

// The strategy files are separate from both the simulator ledger and the
// Ranking V2 files on purpose: that system only observes existing strategies.
const TRACKER_FILES = {
  ranking: { historyFile: RANKING_LIVE_HISTORY_FILE, summaryFile: RANKING_LIVE_SUMMARY_FILE },
  strategy: {
    historyFile: STRATEGY_OOS_HISTORY_FILE,
    selectionFile: STRATEGY_OOS_SELECTION_FILE,
    summaryFile: STRATEGY_OOS_SUMMARY_FILE,
    stateFile: STRATEGY_OOS_STATE_FILE
  }
};

const WORKER_FILE = fileURLToPath(new URL("./tracker-worker.mjs", import.meta.url));
const WORKER_HEAP_MB = 640;
// Far above a normal evaluation (about 80 s of KIS pacing plus the file work).
const JOB_TIMEOUT_MS = 10 * 60 * 1000;
const EVALUATE_RETRIES = 4;
const EVALUATE_RETRY_MS = 5 * 60 * 1000;

let rankingMaintenanceRunning = false;
let strategyMaintenanceRunning = false;
// Recording today's close always goes before evaluating old signals: a missed
// recording is never back-filled, an evaluation simply runs again later.
const recordJobs = [];
const evaluateJobs = [];
let draining = false;
// The newest recording job of each tracker, for recordsSettled().
const latestRecord = { ranking: null, strategy: null };
let idleListener = () => {};

/** Called whenever the trackers have finished writing their files. */
export function onTrackersIdle(listener) {
  idleListener = listener;
}

/**
 * Resolves once the most recently scheduled close has been handled by both
 * trackers (recorded, or refused for good); rejects when a recording failed or was
 * refused because too many quotes were missing, so the day still has to be recorded.
 */
export function recordsSettled() {
  return Promise.all(Object.values(latestRecord));
}

function trackerError(error) {
  console.error(`[ranking-live-tracker] ${error?.message ?? error}`);
}

function strategyTrackerError(error) {
  console.error(`[strategy-oos-tracker] ${error?.message ?? error}`);
}

// A child process per job, not a worker thread: running out of heap in a thread
// aborts the whole server, and a child hands its memory back to the OS.
function runJob(job) {
  let child;
  let timer;
  // fork() and send() can throw at once (no memory, no file handles): inside the
  // executor that is a rejection like any other failure.
  return new Promise((resolve, reject) => {
    child = fork(WORKER_FILE, [], {
      serialization: "advanced",
      // Small young generation: same speed, about 130 MB less resident memory.
      execArgv: [`--max-old-space-size=${WORKER_HEAP_MB}`, "--max-semi-space-size=4"]
    });
    timer = setTimeout(() => {
      reject(new Error("tracker worker timeout"));
      child.kill("SIGKILL");
    }, JOB_TIMEOUT_MS);
    child.on("error", reject);
    child.on("exit", (code, signal) => reject(new Error(`tracker worker exited (${signal ?? code})`)));
    child.on("message", async (message) => {
      if (message.type === "done") return resolve(message.value);
      if (message.type === "failed") return reject(new Error(message.error));
      const { requestId, code } = message;
      const reply = await job.loadHistory(code).then(
        (history) => ({ requestId, history }),
        (error) => ({ requestId, error: error?.message ?? String(error) })
      );
      if (child.connected) child.send(reply, () => {});
    });
    child.send({ files: TRACKER_FILES[job.message.tracker], job: job.message }, () => {});
  }).finally(() => {
    clearTimeout(timer);
    child?.kill();
  });
}

async function drainJobs() {
  try {
    while (recordJobs.length || evaluateJobs.length) {
      const job = recordJobs.shift() ?? evaluateJobs.shift();
      await runJob(job).then(job.resolve, job.reject);
    }
  } finally {
    draining = false;
  }
}

function enqueue(queue, message, loadHistory = fetchHistory) {
  return new Promise((resolve, reject) => {
    queue.push({ message, loadHistory, resolve, reject });
    if (draining) return;
    draining = true;
    setImmediate(() => heavyWorkGate(drainJobs).then(() => idleListener()).catch(trackerError));
  });
}

// recordSnapshot() only derives the signal date from the candles, so only the
// newest date per stock is sent to the worker instead of 30,000 price rows.
function newestDates(historyByCode) {
  return new Map([...(historyByCode ?? [])].map(([code, rows]) => [
    code,
    [{ date: (rows ?? []).map((row) => String(row?.date ?? "")).filter((date) => /^\d{8}$/.test(date)).sort().at(-1) }]
  ]));
}

function recordMessage(tracker, payload, historyByCode) {
  return { tracker, task: "record", payload, historyDates: newestDates(historyByCode) };
}

export function scheduleRankingLiveMaintenance({ payload = null, historyByCode = null, record = false } = {}) {
  if (record && payload) {
    latestRecord.ranking = enqueue(recordJobs, recordMessage("ranking", payload, historyByCode));
    latestRecord.ranking.catch(trackerError);
  }
  if (rankingMaintenanceRunning || !hasKisKeys()) return;
  rankingMaintenanceRunning = true;
  enqueue(evaluateJobs, { tracker: "ranking", task: "evaluate" }, async (ticker) => historyByCode?.get(ticker) ?? fetchHistory(ticker))
    .catch(trackerError)
    .finally(() => {
      rankingMaintenanceRunning = false;
    });
}

// Runs on the payload the EOD full refresh just produced. recordSnapshot()
// itself refuses anything that is not today's confirmed close, so a manual or
// intraday refresh can never create a snapshot, and a day the server missed is
// never back-filled. Evaluation reuses the already-loaded price history, so the
// whole strategy registry costs no additional KIS calls for todays universe.
export function scheduleStrategyOosMaintenance({ payload = null, historyByCode = null, record = false, retries = record ? EVALUATE_RETRIES : 0 } = {}) {
  if (record && payload) {
    const recording = enqueue(recordJobs, recordMessage("strategy", payload, historyByCode));
    latestRecord.strategy = recording.then((outcome) => {
      if (outcome.reason === "DEGRADED_REFRESH") throw new Error("close refused: DEGRADED_REFRESH");
    });
    latestRecord.strategy.catch(() => {}); // reported by recordsSettled()
    recording
      .then((outcome) => structuredLog("STRATEGY_OOS_SNAPSHOT", {
        recorded: outcome.recorded === true,
        reason: outcome.reason,
        signalDate: outcome.signalDate,
        records: outcome.addedRecords,
        selections: outcome.addedSelections
      }))
      .catch(strategyTrackerError);
    scheduleMarketIndexMaintenance({ force: true });
  }
  if (strategyMaintenanceRunning || !hasKisKeys()) return;
  strategyMaintenanceRunning = true;
  enqueue(evaluateJobs, { tracker: "strategy", task: "evaluate" }, async (code) => historyByCode?.get(code) ?? fetchHistory(code))
    .then((result) => {
      if (result.updated) structuredLog("STRATEGY_OOS_EVALUATED", result);
    })
    .catch((error) => {
      strategyTrackerError(error);
      // One failed price is enough to stop it, and the plan of the day waits for the opens.
      if (retries > 0) setTimeout(scheduleStrategyOosMaintenance, EVALUATE_RETRY_MS, { retries: retries - 1 }).unref();
    })
    .finally(() => {
      strategyMaintenanceRunning = false;
    });
}

/** The newest close that both trackers have recorded; null when one of them has none. */
export function latestRecordedClose() {
  const strategy = strategyOosHealthSummary().latestRecordedDate;
  const ranking = readJsonFileSafe(RANKING_LIVE_SUMMARY_FILE, {})?.dates?.[0] ?? null;
  return strategy && ranking ? [strategy, ranking].sort()[0] : null;
}

export function strategyOosHealthSummary() {
  const state = readJsonFileSafe(STRATEGY_OOS_STATE_FILE, {});
  const recordedDates = Array.isArray(state?.recordedDates) ? state.recordedDates : [];
  const weekdayNoRecordDates = Array.isArray(state?.missingSnapshotDates) ? state.missingSnapshotDates : [];
  return {
    recordedDateCount: recordedDates.length,
    latestRecordedDate: recordedDates.at(-1) ?? null,
    lastSnapshotAt: state?.lastSnapshotAt ?? null,
    lastEvaluatedAt: state?.lastEvaluatedAt ?? null,
    weekdayNoRecordCount: weekdayNoRecordDates.length,
    weekdayNoRecordDates: weekdayNoRecordDates.slice(-12)
  };
}

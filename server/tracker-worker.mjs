// Child process that runs one live-tracker job. The trackers read and rewrite the
// 25-50 MB history files, which used to freeze every request. Price history is
// requested from the parent, which owns the KIS throttle.
import { createRankingLiveTracker } from "../ranking-live-tracker.js";
import { createStrategyOosTracker } from "../strategy-oos-tracker.js";

const createTracker = { ranking: createRankingLiveTracker, strategy: createStrategyOosTracker };
const waiting = new Map();
let nextRequestId = 0;

function loadHistory(code) {
  return new Promise((resolve, reject) => {
    const requestId = ++nextRequestId;
    waiting.set(requestId, { resolve, reject });
    process.send({ type: "history", requestId, code });
  });
}

async function run({ files, job }) {
  try {
    const tracker = createTracker[job.tracker](files);
    const value = job.task === "record"
      ? tracker.recordSnapshot(job.payload, job.historyDates)
      : await tracker.evaluatePending(loadHistory);
    process.send({ type: "done", value });
  } catch (error) {
    process.send({ type: "failed", error: error?.message ?? String(error) });
  }
}

process.once("message", (start) => {
  process.on("message", ({ requestId, history, error }) => {
    const pending = waiting.get(requestId);
    waiting.delete(requestId);
    if (error) pending.reject(new Error(error));
    else pending.resolve(history);
  });
  run(start);
});

// Precomputed answers for every endpoint that needs the big history files.
//
//   const derived = createDerivedStore({ dataDir, cacheDir, log, runExclusive });
//   await derived.get(name, params)        -> { etag, json: Buffer, gzip: Buffer }
//   await derived.getObject(name, params)  -> plain object (small results)
//   await derived.warm(reason)             -> recompute what changed; never rejects
//   await derived.close()
//
// `etag` is a quoted strong tag of the uncompressed JSON. `log(event, fields)`
// is optional. `runExclusive(task)` is an optional gate shared with other
// memory-heavy jobs. Request errors (bad freshness date/code) reject with the
// same messages as before and `statusCode` 400.
//
// name                        params
//   simulation-integrity      -
//   paper-auto                -
//   strategy-paper-lab        -
//   scoreboard                -                                   which strategy, shortlist and account did best
//   strategy-validation       { market }                          ALL|KOSPI|KOSDAQ
//   strategy-validation-detail{ strategyId, market, limit }
//   ranking-validation        { market, signalDate }              signalDate or null
//   candidate-freshness       { signalDate, candidates }
//   previous-candidates       { signalDate }                      candidates of the day before: code, market, name, previousLeaderRank
//   entry-transition-history  -
//   ai-review-summary         -                                   also refreshes ai-review-summary.json
//   previous-ranks            { signalDate }                      { signalDate, ranks: { "KOSPI|005930": 1 } }
//   simulation-v2             { cohort, regime, offset, limit, initialCapital, maxPositions }
//   status-candidates         -                                   { signalDate, rows } for the collector
//
// How it works: one short-lived child process (worker.mjs) parses the files and
// writes "packs" of ready JSON under <cacheDir>/derived. A request only stats
// the inputs and reads its bytes. When inputs changed in the last minutes the
// previous answer is served while a refresh runs; date-sensitive answers
// (freshness, previous ranks) are only served from an older pack when the tail
// of the source file proves they are still exact.
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import { createAiReviewStore } from "../../ai-review-store.js";
import { freshnessFromIndex, parseFreshnessRequest, previousDateOf } from "../../candidate-freshness-service.js";
import { createMarketIndexTracker } from "../../market-index-tracker.js";
import { withMarketMoves } from "../../strategy-scoreboard.js";
import { CANDIDATE_FILE, INPUT_FILES, TASK_NAMES, codeVersion, createInputStamps, inputsOf, keyOf } from "./catalog.mjs";
import { summariseRankingDay } from "./ranking.mjs";
import { buildEntryTransitionHistory } from "./entry-transition.mjs";
import { lastSignalDates, scanJsonl } from "./jsonl.mjs";
import { Pack, etagOf } from "./pack.mjs";
import { createResponseCache } from "./response-cache.mjs";
import { isDefaultSimulation, renderSimulationPage, simulationParams } from "./simulation-v2.mjs";
import { renderStrategyDetail } from "./strategy-detail.mjs";
import { readJsonFileSafe } from "../util.mjs";

const WORKER_FILE = fileURLToPath(new URL("./worker.mjs", import.meta.url));
const MARKETS = ["ALL", "KOSPI", "KOSDAQ"];
const STALE_OK_MS = 15 * 60 * 1000;
const RETRY_REQUEST_MS = 10 * 1000;
const RETRY_BACKGROUND_MS = 60 * 1000;
const MAX_SETTLE_MS = 60 * 1000;
// A request that just received a pack may start reading it a moment later.
const RETIRE_GRACE_MS = 5000;
const TEMP_FILE_MAX_AGE_MS = 10 * 60 * 1000;
const gzipAsync = promisify(gzip);

function marketOf(params) {
  const market = String(params?.market || "ALL").toUpperCase();
  return MARKETS.includes(market) ? market : "ALL";
}

function numberOrNull(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

export function createDerivedStore({
  dataDir,
  cacheDir,
  log = () => {},
  runExclusive = (task) => task(),
  heapLimitMb = 512,
  settleMs = 3000,
  workerTimeoutMs = 5 * 60 * 1000,
  workerFile = WORKER_FILE,
  readCodeVersion = codeVersion,
  version = readCodeVersion()
}) {
  // The worker loads its modules from disk on every start, the version is this process's.
  const loadedCode = readCodeVersion();
  // Two data directories may share one cache directory (local captures).
  const directory = path.join(cacheDir, "derived", createHash("sha1").update(path.resolve(dataDir)).digest("hex").slice(0, 8));
  const readStamps = createInputStamps(dataDir);
  const responses = createResponseCache();
  const reviewStore = createAiReviewStore({ dataDir });
  const slots = new Map(TASK_NAMES.map((task) => [task, { key: null, pack: null }]));
  const failures = new Map();
  const retiring = new Map();
  let queued = null;
  let running = null;
  let chain = Promise.resolve();
  let child = null;
  let refresh = null;
  let closed = false;
  let detailWithoutCache = null;
  let codeChangeLogged = false;

  const fileFor = (name, key) => path.join(directory, `${name}.${version}.${key}.${name === CANDIDATE_FILE ? "jsonl" : "pack"}`);
  const restored = restore();

  // Start-up: adopt the newest pack of every task, fresh or not.
  async function restore() {
    let files;
    try {
      await mkdir(directory, { recursive: true });
      files = await readdir(directory);
    } catch {
      return;
    }
    await Promise.all(TASK_NAMES.map(async (task) => {
      const prefix = `${task}.${version}.`;
      const found = await Promise.all(files.filter((file) => file.startsWith(prefix) && file.endsWith(".pack")).map(async (file) => {
        const pack = await Pack.open(path.join(directory, file));
        if (!pack) await unlink(path.join(directory, file)).catch(() => {});
        return { key: file.slice(prefix.length, -".pack".length), pack };
      }));
      const usable = found.filter((item) => item.pack).sort((a, b) => b.pack.computedAt - a.pack.computedAt);
      if (usable[0]) slots.set(task, usable[0]);
      await Promise.all(usable.slice(1).map((item) => item.pack.retire()));
    }));
  }

  // ---- computing -----------------------------------------------------------

  function enqueue(tasks, reason) {
    if (!queued) {
      const batch = { reasons: new Set(), waiters: new Map(), keys: {}, finished: deferred() };
      queued = batch;
      chain = chain.then(() => runExclusive(() => execute(batch))).catch((error) => {
        for (const waiter of batch.waiters.values()) waiter.reject(error);
      }).then(() => {
        if (queued === batch) queued = null;
        if (running === batch) running = null;
        batch.finished.resolve();
      });
    }
    queued.reasons.add(reason);
    for (const task of tasks) if (!queued.waiters.has(task)) queued.waiters.set(task, deferred());
    return queued;
  }

  // Between `git merge` and the restart the files on disk are newer than this
  // process. Their results must not be stored under the old version: after a
  // rollback they would be served as if the old code had made them.
  function assertLoadedCode() {
    if (readCodeVersion() === loadedCode) return;
    if (!codeChangeLogged) log("DERIVED_CODE_CHANGED", { message: "answers stay as they are until the server restarts" });
    codeChangeLogged = true;
    throw new Error("DERIVED_CODE_CHANGED");
  }

  async function execute(batch) {
    if (closed) throw new Error("DERIVED_STORE_CLOSED");
    const { stamps } = await readStamps();
    // Until here new requests could still join; from now on only by key.
    queued = null;
    running = batch;
    const requested = [...batch.waiters.keys()];
    const tasks = [...new Set([...requested, ...TASK_NAMES])].filter((task) => {
      batch.keys[task] = keyOf(task, stamps);
      if (slots.get(task).key === batch.keys[task]) {
        batch.waiters.get(task)?.resolve();
        return false;
      }
      if (batch.waiters.has(task)) return true;
      const skip = failedRecently(task, batch.keys[task], RETRY_BACKGROUND_MS)
        || (task === "oos-detail" && detailWithoutCache === batch.keys[task]);
      if (skip) delete batch.keys[task];
      return !skip;
    });
    if (!tasks.length) return;
    assertLoadedCode();
    // A failure of an earlier batch says nothing about this one.
    for (const task of tasks) failures.delete(task);

    const startedAt = Date.now();
    await mkdir(directory, { recursive: true }).catch(() => {});
    const outcome = await runWorker({
      dataDir,
      tasks,
      stamps,
      paths: Object.fromEntries(tasks.map((task) => [task, fileFor(task, batch.keys[task])])),
      candidateFile: fileFor(CANDIDATE_FILE, keyOf(CANDIDATE_FILE, stamps))
    }, async (message) => {
      if (message.type === "pack") await install(message.task, batch.keys[message.task], message.inline);
      else if (message.type === "failed") throw Object.assign(new Error(message.error), { task: message.task });
      batch.waiters.get(message.task)?.resolve();
    }, (task, error) => {
      failures.set(task, { key: batch.keys[task], at: Date.now(), error });
      batch.waiters.get(task)?.reject(error);
      // Expected with a read-only cache directory; answered per request then.
      if (task === "oos-detail") detailWithoutCache = batch.keys[task];
      else log("DERIVED_TASK_FAILED", { task, message: error.message });
    });

    for (const task of tasks) {
      if (slots.get(task).key === batch.keys[task] || failures.get(task)?.key === batch.keys[task]) continue;
      const error = new Error(outcome.error ?? "DERIVED_WORKER_INCOMPLETE");
      failures.set(task, { key: batch.keys[task], at: Date.now(), error });
      batch.waiters.get(task)?.reject(error);
    }
    log(outcome.error ? "DERIVED_WORKER_FAILED" : "DERIVED_COMPUTED", {
      reason: [...batch.reasons].join(","),
      tasks: tasks.length,
      ms: Date.now() - startedAt,
      peakRssMb: outcome.peakRssMb,
      ...(outcome.error ? { message: outcome.error } : {})
    });
    await removeOldFiles(stamps);
  }

  function failedRecently(task, key, withinMs) {
    const failure = failures.get(task);
    return failure?.key === key && Date.now() - failure.at < withinMs;
  }

  // Resolves (never rejects) once the child is gone and its messages are handled.
  function runWorker(job, onTask, onTaskError) {
    return new Promise((resolve) => {
      const outcome = { error: null, peakRssMb: null, detail: null };
      let handled = Promise.resolve();
      let stderr = "";
      const worker = fork(workerFile, [], {
        serialization: "advanced",
        execArgv: [`--max-old-space-size=${heapLimitMb}`, "--max-semi-space-size=4"],
        // No secrets: the worker only touches files.
        env: Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP", "TZ", "LANG", "LC_ALL"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        windowsHide: true
      });
      child = worker;
      const timer = setTimeout(() => {
        outcome.error = "DERIVED_WORKER_TIMEOUT";
        worker.kill("SIGKILL");
      }, workerTimeoutMs);
      const open = new Set(["exit", "disconnect"]);
      const settle = (event) => {
        open.delete(event);
        if (open.size) return;
        clearTimeout(timer);
        child = null;
        handled.then(() => resolve(outcome));
      };
      worker.stderr.setEncoding("utf8").on("data", (text) => { stderr = (stderr + text).slice(-2000); });
      worker.on("message", (message) => {
        if (message.type === "usage") outcome.peakRssMb = message.peakRssMb;
        else if (message.type === "crashed") outcome.error = message.error;
        else if (message.type === "detail") outcome.detail = Buffer.from(message.json);
        else handled = handled.then(() => onTask(message)).catch((error) => onTaskError(message.task, error));
      });
      worker.on("error", (error) => {
        outcome.error ??= error.message;
        if (worker.pid === undefined) { open.delete("disconnect"); settle("exit"); }
      });
      worker.on("disconnect", () => settle("disconnect"));
      worker.on("exit", (code, signal) => {
        if (code !== 0) outcome.error ??= `DERIVED_WORKER_EXIT_${signal ?? code}${stderr ? `: ${stderr.trim().split("\n").slice(-3).join(" | ")}` : ""}`;
        settle("exit");
      });
      worker.send(job, () => {});
    });
  }

  async function install(task, key, inline) {
    const pack = inline ? Pack.fromBuffer(Buffer.from(inline)) : await Pack.open(fileFor(task, key));
    if (!pack) throw new Error("DERIVED_PACK_UNREADABLE");
    const previous = slots.get(task).pack;
    slots.set(task, { key, pack });
    failures.delete(task);
    if (previous) {
      responses.drop(previous);
      const dispose = () => {
        clearTimeout(retiring.get(previous));
        retiring.delete(previous);
        return previous.retire({ remove: previous.path !== pack.path });
      };
      retiring.set(previous, setTimeout(dispose, RETIRE_GRACE_MS).unref());
    }
  }

  // Old code versions, replaced files and leftovers of killed workers.
  async function removeOldFiles(stamps) {
    const keep = new Set([
      ...[...slots.values()].flatMap(({ pack }) => (pack?.path ? [path.basename(pack.path)] : [])),
      path.basename(fileFor(CANDIDATE_FILE, keyOf(CANDIDATE_FILE, stamps)))
    ]);
    const files = await readdir(directory).catch(() => []);
    await Promise.all(files.filter((file) => !keep.has(file)).map(async (file) => {
      const target = path.join(directory, file);
      if (file.endsWith(".tmp")) {
        const info = await stat(target).catch(() => null);
        if (!info || Date.now() - info.mtimeMs < TEMP_FILE_MAX_AGE_MS) return;
      }
      await unlink(target).catch(() => {});
    }));
  }

  // ---- serving -------------------------------------------------------------

  /**
   * The pack to answer from. `accept(pack)` decides whether an outdated pack is
   * still good enough; by default only while the change is minutes old. When the
   * worker fails the last good pack is used, but never one that `accept` refused.
   */
  async function ready(task, { accept } = {}) {
    if (closed) throw new Error("DERIVED_STORE_CLOSED");
    await restored;
    const { stamps, mtimes } = await readStamps();
    const key = keyOf(task, stamps);
    const slot = slots.get(task);
    if (slot.key === key) return slot.pack;

    if (slot.pack) {
      // Only inputs that differ count: a fresh index file must not excuse a
      // history that changed yesterday.
      const changed = inputsOf(task, stamps).filter((input) => stamps[input] !== slot.pack.inputs[input]);
      const changedAt = Math.min(...changed.map((input) => mtimes[input]));
      const usable = accept ? await accept(slot.pack) : Date.now() - changedAt < STALE_OK_MS;
      if (usable) {
        scheduleRefresh(task, key, changedAt);
        // The slot may have been replaced while accept() was reading.
        return slots.get(task).pack;
      }
    }
    try {
      if (failedRecently(task, key, RETRY_REQUEST_MS)) throw failures.get(task).error;
      const batch = joinRunning(task, key) ?? enqueue([task], "request");
      await batch.waiters.get(task).promise;
    } catch (error) {
      const last = slots.get(task).pack;
      if (!last || closed || accept) throw error;
      return last;
    }
    return slots.get(task).pack;
  }

  // A running batch computes every outdated task, not only the requested ones.
  function joinRunning(task, key) {
    if (!running || running.keys[task] !== key || failures.get(task)?.key === key) return null;
    if (!running.waiters.has(task)) running.waiters.set(task, deferred());
    return running;
  }

  function scheduleRefresh(task, key, changedAt) {
    if (refresh || queued || closed || failedRecently(task, key, RETRY_BACKGROUND_MS)) return;
    const detectedAt = Date.now();
    // The collector appends for minutes: wait for a quiet moment, not forever.
    const plan = (lastChange) => {
      const delay = Math.min(settleMs - (Date.now() - lastChange), detectedAt + MAX_SETTLE_MS - Date.now());
      refresh = setTimeout(async () => {
        const { mtimes } = await readStamps().catch(() => ({ mtimes: {} }));
        const newest = Math.max(0, ...Object.values(mtimes));
        if (Date.now() - newest < settleMs && Date.now() - detectedAt < MAX_SETTLE_MS) return plan(newest);
        refresh = null;
        if (!closed) enqueue([], "inputs-changed");
      }, Math.max(20, delay));
      refresh.unref();
    };
    plan(changedAt);
  }

  // An index computed before the newest rows were appended is still exact for
  // `date` when the file's last date before `date` is the one it knows.
  async function stillExact(pack, input, date) {
    const [latest, previous] = await lastSignalDates(path.join(dataDir, INPUT_FILES[input]));
    if (!latest) return null;
    const before = [latest, previous].find((value) => value && value < date) ?? null;
    return before === previousDateOf(pack.meta.dates, date) ? { latest } : null;
  }

  // Calls `build` with the candidate index and the ranks of the recorded day before `signalDate`.
  async function dayBefore(params, build) {
    let request;
    try {
      request = parseFreshnessRequest(params);
    } catch (error) {
      throw Object.assign(error, { statusCode: 400 });
    }
    let newer = null;
    const pack = await ready("oos-index", {
      accept: async (stale) => {
        newer = await stillExact(stale, "selections", request.signalDate);
        return Boolean(newer);
      }
    });
    return pack.use(async () => {
      const index = await pack.memo("freshness");
      const dates = newer && !index.dates.includes(newer.latest) ? [...index.dates, newer.latest].sort() : index.dates;
      const previousDate = previousDateOf(dates, request.signalDate);
      const ranks = previousDate && pack.has(`ranks:${previousDate}`) ? await pack.memo(`ranks:${previousDate}`) : {};
      return build({ request, pack, index: { ...index, dates }, previousDate, rankOf: (market, code) => numberOrNull(ranks[`${market}|${code}`]) });
    });
  }

  const freshness = (params) => dayBefore(params, ({ request, index, rankOf }) => freshnessFromIndex(index, request, rankOf));

  const previousCandidates = ({ signalDate } = {}) => dayBefore({ signalDate }, ({ request, index, previousDate, rankOf }) => {
    return {
      signalDate: request.signalDate,
      previousSignalDate: previousDate,
      rows: Object.entries(index.membership).filter(([, dates]) => dates.includes(previousDate)).map(([key]) => {
        const [market, code] = key.split("|");
        return { code, market, name: index.names[key] ?? null, previousLeaderRank: rankOf(market, code) };
      })
    };
  });

  async function previousRanks({ signalDate } = {}) {
    // Without a date the newest recorded day is the answer.
    const date = signalDate || "9999-12-31";
    const pack = await ready("ranking", { accept: async (stale) => Boolean(await stillExact(stale, "ranking", date)) });
    return pack.use(async () => {
      const previous = previousDateOf(pack.meta.dates, date);
      return { signalDate: previous, ranks: previous ? { ...(await pack.memo(`ranks:${previous}`)) } : {} };
    });
  }

  async function rankingValidation(params) {
    const market = marketOf(params);
    const signalDate = params.signalDate || null;
    const pack = await ready("ranking");
    if (!signalDate) return entryResponse(pack, market);
    return responses.remember(pack, `${market}|${signalDate}`, () => pack.use(async () => {
      const day = pack.has(`day:${signalDate}`) ? await pack.object(`day:${signalDate}`) : [];
      return finalize(summariseRankingDay(pack.meta, day, { market, signalDate }));
    }));
  }

  async function strategyDetail(params) {
    const request = { strategyId: params.strategyId, market: marketOf(params), limit: params.limit ?? 40 };
    const { stamps } = await readStamps();
    const key = keyOf("oos-detail", stamps);
    if (detailWithoutCache !== key) {
      try {
        const pack = await ready("oos-detail");
        return await responses.remember(pack, JSON.stringify(request), () => pack.use(async () => finalize(await renderStrategyDetail(pack, request))));
      } catch (error) {
        if (detailWithoutCache !== key) throw error;
      }
    }
    return responses.remember(reviewStore, `detail|${key}|${JSON.stringify(request)}`, async () => {
      const job = chain.then(() => runExclusive(() => {
        if (closed) throw new Error("DERIVED_STORE_CLOSED");
        assertLoadedCode();
        return runWorker({ dataDir, detail: request });
      }));
      chain = job.catch(() => {});
      const { detail, error } = await job;
      if (!detail) throw new Error(error ?? "DERIVED_WORKER_INCOMPLETE");
      return finalize(detail);
    });
  }

  async function simulation(params) {
    const request = simulationParams(params);
    const pack = await ready("simulation-v2");
    if (isDefaultSimulation(request)) return entryResponse(pack, "default");
    return responses.remember(pack, JSON.stringify(request), () => pack.use(async () => finalize(await renderSimulationPage(pack, request))));
  }

  async function entryTransition() {
    const pack = await ready("oos-index");
    return pack.use(async () => buildEntryTransitionHistory(dataDir, await pack.object("actionable")));
  }

  async function scoreboard() {
    const pack = await ready("scoreboard");
    const board = await pack.use(() => pack.object(""));
    return withMarketMoves(
      board,
      createMarketIndexTracker({ file: path.join(dataDir, INPUT_FILES.indexes) }).read(),
      readJsonFileSafe(path.join(dataDir, INPUT_FILES.openDays))?.days
    );
  }

  // Reviews are few and change on their own; only their outcomes come from the
  // pack, so a new review shows up without touching the history file.
  async function reviewSummary() {
    const pack = await ready("oos-index");
    return pack.use(async () => {
      const dates = new Set();
      await scanJsonl(reviewStore.paths.historyFile, (row) => { if (row?.signalDate) dates.add(row.signalDate); });
      const strategyRows = [];
      for (const signalDate of dates) {
        if (!pack.has(`performance:${signalDate}`)) continue;
        for (const [code, [three, five, ten]] of Object.entries(await pack.object(`performance:${signalDate}`))) {
          strategyRows.push({ signalDate, code, outcomes: { 3: { netReturnPct: three }, 5: { netReturnPct: five }, 10: { netReturnPct: ten } } });
        }
      }
      return reviewStore.buildSummary({ strategyRows });
    });
  }

  async function finalize(value) {
    const json = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
    return { etag: etagOf(json), json, gzip: await gzipAsync(json) };
  }

  function entryResponse(pack, id) {
    return responses.remember(pack, `entry|${id}`, () => pack.use(async () => {
      const { json, gzip: packed, etag } = await pack.entry(id);
      return packed ? { etag, json, gzip: packed } : finalize(json);
    }));
  }

  const fixed = (task) => async () => entryResponse(await ready(task), "");

  // Results made of a pack plus small files, cached until either changes.
  const composed = (task, inputs, build) => async () => {
    const pack = await ready(task);
    const { stamps } = await readStamps();
    const key = `composed|${inputs.map((input) => stamps[input]).join("|")}`;
    return responses.remember(pack, `${build.name}|${key}`, async () => finalize(await build()));
  };

  const answers = {
    "simulation-integrity": fixed("simulation-integrity"),
    "paper-auto": fixed("paper-auto"),
    "strategy-paper-lab": fixed("strategy-paper-lab"),
    scoreboard: composed("scoreboard", ["indexes", "openDays"], scoreboard),
    "strategy-validation": async (params) => entryResponse(await ready("strategy-validation"), marketOf(params)),
    "strategy-validation-detail": strategyDetail,
    "ranking-validation": rankingValidation,
    "simulation-v2": simulation,
    "entry-transition-history": composed("oos-index", ["state", "indexes"], entryTransition),
    "ai-review-summary": composed("oos-index", ["reviews"], reviewSummary)
  };
  const objects = {
    "candidate-freshness": freshness,
    "previous-candidates": previousCandidates,
    "previous-ranks": previousRanks,
    "status-candidates": async () => {
      const pack = await ready("oos-index", { accept: async () => false });
      return pack.use(() => pack.object("status-candidates"));
    }
  };

  return {
    async get(name, params = {}) {
      if (Object.hasOwn(answers, name)) return answers[name](params);
      if (Object.hasOwn(objects, name)) return finalize(await objects[name](params));
      throw new Error(`UNKNOWN_DERIVED:${name}`);
    },
    async getObject(name, params = {}) {
      if (Object.hasOwn(objects, name)) return objects[name](params);
      return JSON.parse((await this.get(name, params)).json.toString("utf8"));
    },
    async warm(reason = "warm") {
      if (closed) return;
      await restored;
      await enqueue([], reason).finished.promise;
    },
    async close() {
      if (closed) return;
      closed = true;
      clearTimeout(refresh);
      child?.kill("SIGKILL");
      await restored;
      await chain;
      for (const timer of retiring.values()) clearTimeout(timer);
      await Promise.all([...[...slots.values()].map(({ pack }) => pack), ...retiring.keys()].map((pack) => pack?.retire({ remove: false })));
    }
  };
}

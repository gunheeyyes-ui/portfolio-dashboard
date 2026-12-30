import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import path from "node:path";

import { marketDay } from "./server/alerts/krx-calendar.mjs";

export const CLOUD_SNAPSHOT_SCHEMA = "portfolio-cloud-snapshot-1";

function iso(now = new Date()) {
  return now.toISOString();
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export function marketRefreshQualityIssue(marketScreener, { minMarketRows = 80, minLiveRatio = 0.9, minRankedRows = 0 } = {}) {
  const kospi = marketScreener?.rows?.KOSPI ?? [];
  const kosdaq = marketScreener?.rows?.KOSDAQ ?? [];
  const minimum = Math.max(10, Number(minMarketRows || 80));
  if (kospi.length < minimum || kosdaq.length < minimum) {
    return `Incomplete market refresh: KOSPI ${kospi.length}, KOSDAQ ${kosdaq.length}`;
  }
  // Relative strength exists only for the largest companies. Without it the list of those
  // did not arrive, and the shortlist and the ranks would be made of turnover stocks alone.
  const ranked = [kospi, kosdaq].map((rows) => rows.filter((row) => Number.isFinite(row.scout?.rs20)).length);
  if (minRankedRows && Math.min(...ranked) < minRankedRows) {
    return `Incomplete market cap ranking: KOSPI ${ranked[0]}, KOSDAQ ${ranked[1]}`;
  }
  const allRows = [...kospi, ...kosdaq];
  // Before the opening a quote may carry the last price without a volume: nothing to rank by.
  const liveRows = allRows.filter((row) => row.live && Number(row.price) > 0 && (!row.quote || row.quote.volume > 0)).length;
  const minimumLiveRatio = Math.min(1, Math.max(0.5, Number(minLiveRatio || 0.9)));
  if (!allRows.length || liveRows / allRows.length < minimumLiveRatio) {
    return `Incomplete quote coverage: ${liveRows}/${allRows.length}`;
  }
  return null;
}

export function validateCloudSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") throw new Error("snapshot must be an object");
  if (snapshot.schemaVersion !== CLOUD_SNAPSHOT_SCHEMA) throw new Error("unsupported snapshot schema");
  if (!snapshot.generatedAt || !snapshot.marketScreener || !snapshot.portfolio) throw new Error("snapshot payload is incomplete");
  const kospi = snapshot.marketScreener?.rows?.KOSPI;
  const kosdaq = snapshot.marketScreener?.rows?.KOSDAQ;
  if (!Array.isArray(kospi) || !Array.isArray(kosdaq)) throw new Error("market rows are incomplete");
  if (!Array.isArray(snapshot.portfolio?.rows)) throw new Error("portfolio rows are incomplete");
  return snapshot;
}

export function createSnapshotStore({ snapshotFile, stateFile, fs = {} }) {
  const ops = {
    existsSync: fs.existsSync ?? existsSync,
    mkdirSync: fs.mkdirSync ?? mkdirSync,
    readFileSync: fs.readFileSync ?? readFileSync,
    renameSync: fs.renameSync ?? renameSync,
    unlinkSync: fs.unlinkSync ?? unlinkSync,
    writeFileSync: fs.writeFileSync ?? writeFileSync
  };

  function ensureParent(filePath) {
    ops.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  function readSnapshot() {
    if (!ops.existsSync(snapshotFile)) return null;
    return validateCloudSnapshot(JSON.parse(ops.readFileSync(snapshotFile, "utf8")));
  }

  function writeSnapshot(snapshot) {
    validateCloudSnapshot(snapshot);
    ensureParent(snapshotFile);
    const tempFile = `${snapshotFile}.${process.pid}.${Date.now()}.tmp`;
    try {
      ops.writeFileSync(tempFile, JSON.stringify(snapshot), "utf8");
      validateCloudSnapshot(JSON.parse(ops.readFileSync(tempFile, "utf8")));
      ops.renameSync(tempFile, snapshotFile);
    } catch (error) {
      try {
        if (ops.existsSync(tempFile)) ops.unlinkSync(tempFile);
      } catch {
        // The previous last-known-good snapshot remains authoritative.
      }
      throw error;
    }
  }

  function readState() {
    if (!ops.existsSync(stateFile)) return null;
    try {
      return JSON.parse(ops.readFileSync(stateFile, "utf8"));
    } catch {
      return null;
    }
  }

  function writeState(state) {
    ensureParent(stateFile);
    const tempFile = `${stateFile}.${process.pid}.${Date.now()}.tmp`;
    try {
      ops.writeFileSync(tempFile, JSON.stringify(state), "utf8");
      JSON.parse(ops.readFileSync(tempFile, "utf8"));
      ops.renameSync(tempFile, stateFile);
    } catch (error) {
      try {
        if (ops.existsSync(tempFile)) ops.unlinkSync(tempFile);
      } catch {
        // State persistence must not take down snapshot serving.
      }
      throw error;
    }
  }

  return { readSnapshot, writeSnapshot, readState, writeState };
}

/**
 * The refresh state as it counts at `date`. Nothing is due on a closed day or before the
 * opening, so with the last close at hand an earlier failure is none: "idle". Adds the
 * dataMode of what is served and, on a closed day, { reason, lastSession }.
 */
function stateAt(date, state, snapshot, openDays) {
  const day = marketDay(date, openDays);
  // A holiday nobody knew of was refreshed like any day: what that left is the last close.
  const lastClose = snapshot?.marketDataAsOf === day.lastSession
    && (snapshot.dataMode === "EOD_FULL" || Boolean(marketDay(snapshot.generatedAt, openDays).closed));
  return {
    ...state,
    status: state.status === "error" && lastClose && !day.started ? "idle" : state.status,
    dataMode: lastClose ? "EOD_FULL" : snapshot?.dataMode ?? null,
    closedToday: day.closed ? { reason: day.closed, lastSession: day.lastSession } : null
  };
}

export function createCloudSnapshotManager({ store, performRefresh, logger = () => {}, now = () => new Date(), openDays = () => ({}) }) {
  let snapshot = null;
  let refreshPromise = null;
  let state = {
    status: "idle",
    refreshId: null,
    kind: null,
    startedAt: null,
    completedAt: null,
    lastAttemptAt: null,
    lastSuccessAt: null,
    durationMs: null,
    error: null
  };

  function persistState() {
    try {
      store.writeState(state);
    } catch (error) {
      logger("REFRESH_STATE_WRITE_FAIL", { error: errorMessage(error) });
    }
  }

  function load() {
    const persistedState = store.readState();
    if (persistedState) {
      const interrupted = persistedState.status === "running";
      state = {
        ...state,
        ...persistedState,
        status: interrupted ? "error" : (persistedState.status === "error" ? "error" : "idle"),
        refreshId: null,
        error: interrupted ? "Previous refresh was interrupted; last-known-good snapshot retained" : persistedState.error
      };
    }
    try {
      snapshot = store.readSnapshot();
      if (snapshot) logger("SNAPSHOT_LOADED", { generatedAt: snapshot.generatedAt });
    } catch (error) {
      logger("SNAPSHOT_LOAD_FAIL", { error: errorMessage(error) });
      state = { ...state, status: "error", error: `Persisted snapshot ignored: ${errorMessage(error)}` };
      persistState();
    }
    return snapshot;
  }

  function getSnapshot() {
    if (snapshot) return snapshot;
    try {
      snapshot = store.readSnapshot();
    } catch (error) {
      state = { ...state, status: "error", error: `Persisted snapshot ignored: ${errorMessage(error)}` };
    }
    return snapshot;
  }

  function getState() {
    return stateAt(now(), { ...state, isRefreshing: Boolean(refreshPromise) }, snapshot, openDays());
  }

  function run(kind = "full", reason = "manual") {
    if (refreshPromise) {
      logger("REFRESH_SKIPPED_LOCK", { kind, reason, refreshId: state.refreshId });
      return { accepted: false, joined: true, refreshId: state.refreshId, promise: refreshPromise };
    }
    const started = now();
    const refreshId = `${started.getTime()}-${Math.random().toString(36).slice(2, 8)}`;
    state = {
      ...state,
      status: "running",
      refreshId,
      kind,
      startedAt: iso(started),
      completedAt: null,
      lastAttemptAt: iso(started),
      durationMs: null,
      error: null
    };
    persistState();
    logger("REFRESH_START", { refreshId, kind, reason });

    refreshPromise = (async () => {
      try {
        const next = validateCloudSnapshot(await performRefresh({ kind, reason, previousSnapshot: snapshot, refreshId, startedAt: started }));
        store.writeSnapshot(next);
        snapshot = next;
        const completed = now();
        state = {
          ...state,
          status: "success",
          completedAt: iso(completed),
          lastSuccessAt: next.refresh?.lastSuccessAt ?? iso(completed),
          durationMs: completed.getTime() - started.getTime(),
          error: null
        };
        persistState();
        logger("SNAPSHOT_WRITTEN", { refreshId, generatedAt: next.generatedAt });
        logger("REFRESH_SUCCESS", {
          refreshId,
          kind,
          durationMs: state.durationMs,
          kospi: next.marketCounts?.KOSPI ?? 0,
          kosdaq: next.marketCounts?.KOSDAQ ?? 0
        });
        return next;
      } catch (error) {
        const completed = now();
        state = {
          ...state,
          status: "error",
          completedAt: iso(completed),
          durationMs: completed.getTime() - started.getTime(),
          error: errorMessage(error)
        };
        persistState();
        logger("REFRESH_FAIL", { refreshId, kind, durationMs: state.durationMs, error: state.error });
        throw error;
      } finally {
        refreshPromise = null;
      }
    })();
    refreshPromise.catch(() => {});
    return { accepted: true, joined: false, refreshId, promise: refreshPromise };
  }

  return { load, getSnapshot, getState, run };
}

export function kstParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    weekday: value("weekday"),
    hour: Number(value("hour")),
    minute: Number(value("minute"))
  };
}

/** EOD_FULL only for the official close: a refresh begun at `date`, when the last session was over. */
export function cloudFullDataMode({ tradingDate, date = new Date(), openDays } = {}) {
  const { closed, over, lastSession } = marketDay(date, openDays);
  return (closed || over) && tradingDate === lastSession ? "EOD_FULL" : "INTRADAY_FULL";
}

const EOD_AFTER_CLOSE_MINUTES = 20;
const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export function scheduledRefreshKind({ date = new Date(), state = {}, openDays, intradayIntervalMinutes = 10, eodHour = 15, eodMinute = 50 }) {
  const day = marketDay(date, openDays);
  if (day.closed) return null;
  const minuteOfDay = minutesOf(day.time);
  const eodStart = Math.max(eodHour * 60 + eodMinute, minutesOf(day.close) + EOD_AFTER_CLOSE_MINUTES);
  if (minuteOfDay >= eodStart && minuteOfDay <= 18 * 60) {
    if (state.lastEodTradingDate === day.date || state.marketClosedDate === day.date) return null;
    const lastAttempt = state.lastEodAttemptAt ? new Date(state.lastEodAttemptAt).getTime() : 0;
    if (date.getTime() - lastAttempt >= 20 * 60_000) return "full";
    return null;
  }
  if (day.time < day.open || day.time > day.close) return null;
  const lastAttempt = state.lastIntradayAttemptAt ? new Date(state.lastIntradayAttemptAt).getTime() : 0;
  return date.getTime() - lastAttempt >= intradayIntervalMinutes * 60_000 ? "intraday" : null;
}

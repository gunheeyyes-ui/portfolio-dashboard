// Worker side: turns source files into packs. Every number comes from the same
// model functions the routes used to call; only how rows are loaded differs.
import { readFileSync } from "node:fs";
import path from "node:path";

import { buildFreshnessIndex } from "../../candidate-freshness-service.js";
import { createMarketIndexTracker } from "../../market-index-tracker.js";
import { buildPaperAutoIntegrityArena } from "../../paper-auto-integrity-arena.js";
import { buildSimulationIntegrityModel } from "../../simulation-integrity-service.js";
import { MARKETS, buildStrategyDetail, buildStrategyOosSummary, createStrategyOosTracker } from "../../strategy-oos-tracker.js";
import { buildStrategyPaperLab } from "../../strategy-paper-lab.js";
import { INPUT_FILES } from "./catalog.mjs";
import { actionableSelections } from "./entry-transition.mjs";
import { scanJsonlSync } from "./jsonl.mjs";
import { readCandidateFile, readOosSource, rowKey } from "./oos-source.mjs";
import { writeRanking } from "./ranking.mjs";
import { writeSimulationPack } from "./simulation-v2.mjs";
import { createStatusCandidateCollector } from "./status-candidates.mjs";
import { createDetailWriter } from "./strategy-detail.mjs";

const VALIDATION_MARKETS = ["ALL", ...MARKETS];
const PERFORMANCE_HORIZONS = ["3", "5", "10"];

function readJson(filePath, fallback) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * `candidateFile` is the cache path of the simulation candidates, or null;
 * `emit(task, fill)` creates the pack and reports success or failure;
 * `flush()` lets those reports leave before the next long step blocks.
 */
export async function runTasks({ dataDir, tasks, candidateFile = null, emit, flush = async () => {} }) {
  const source = Object.fromEntries(Object.entries(INPUT_FILES).map(([name, file]) => [name, path.join(dataDir, file)]));
  const wanted = new Set(tasks);
  const queue = [...tasks];
  let oos = null;
  let statuses = null;

  const fullPass = () => {
    oos ??= readAllOos({ source, candidateFile, emit, wanted });
    return oos;
  };
  const marketStatuses = () => (statuses ??= readStatuses(source.statuses));
  const oosState = () => createStrategyOosTracker({ stateFile: source.state }).readState();
  let summary;
  const oosSummary = () => {
    if (summary === undefined) summary = readJson(source.summary, null);
    return summary;
  };
  let rebuilt = null;
  const rebuiltSummary = () => {
    if (rebuilt) return rebuilt;
    const { records, selections, invalidLines } = fullPass();
    rebuilt = buildStrategyOosSummary(records, selections, { invalidLines, state: oosState() });
    return rebuilt;
  };

  const steps = {
    "oos-index": fullPass,
    "oos-detail": fullPass,
    ranking: () => emit("ranking", (pack) => writeRanking(pack, source.ranking)),
    "strategy-validation": () => emit("strategy-validation", (pack) => {
      for (const market of VALIDATION_MARKETS) {
        const stored = oosSummary();
        const { markets, ...rest } = stored?.markets?.[market] ? stored : rebuiltSummary();
        pack.add(market, { ...rest, market, strategies: markets[market] ?? markets.ALL ?? [] }, { gzip: true });
      }
    }),
    "simulation-integrity": () => emit("simulation-integrity", (pack) => {
      const { records, selections } = fullPass();
      pack.add("", buildSimulationIntegrityModel({ records, selections, marketStatuses: marketStatuses() }), { gzip: true });
    }),
    "paper-auto": () => emit("paper-auto", (pack) => {
      const { records, selections } = fullPass();
      pack.add("", buildPaperAutoIntegrityArena({ records, selections, marketStatuses: marketStatuses() }), { gzip: true });
    }),
    "strategy-paper-lab": () => emit("strategy-paper-lab", (pack) => {
      const { records, selections } = fullPass();
      pack.add("", buildStrategyPaperLab({
        records, selections, marketStatuses: marketStatuses(), summary: oosSummary() ?? rebuiltSummary()
      }), { gzip: true });
    }),
    "simulation-v2": () => emit("simulation-v2", (pack) => {
      const input = (candidateFile && readCandidateFile(candidateFile)) || fullPass().loadCandidates();
      writeSimulationPack(pack, input, { state: oosState(), indexData: createMarketIndexTracker({ file: source.indexes }).read() });
    })
  };
  // Last, because it needs none of the shared rows: they can be released first.
  queue.sort((a, b) => Number(a === "simulation-v2") - Number(b === "simulation-v2"));
  for (const task of queue) {
    if (task === "simulation-v2") {
      if (oos) oos = { loadCandidates: oos.loadCandidates };
      statuses = null;
      summary = undefined;
    }
    steps[task]();
    await flush();
  }
}

function readStatuses(filePath) {
  const rows = [];
  scanJsonlSync(filePath, (row) => {
    if (!row || typeof row !== "object") return;
    rows.push({
      signalDate: row.signalDate,
      market: row.market,
      code: row.code,
      checkedAt: row.checkedAt,
      phase: row.phase,
      blockEntry: row.blockEntry,
      blockReasons: row.blockReasons?.length === 0 ? NO_REASONS : row.blockReasons
    });
  });
  return rows;
}

const NO_REASONS = Object.freeze([]);

// One pass over the originals fills the index pack, the detail pack and the
// candidate file.
function readAllOos({ source, candidateFile, emit, wanted }) {
  let candidates;
  let ranks;
  let performance;
  const dayOf = (map, date) => {
    if (!map.has(date)) map.set(date, {});
    return map.get(date);
  };
  let result;

  const read = (detail) => {
    candidates = createStatusCandidateCollector();
    ranks = new Map();
    performance = new Map();
    result = readOosSource({
      historyFile: source.history,
      selectionFile: source.selections,
      candidateFile,
      onRecord(row, slim) {
        candidates.addRecord(row);
        detail?.addRecord(row, slim);
        dayOf(ranks, slim.signalDate)[`${slim.market}|${slim.code}`] = slim.factors?.leaderRank;
        dayOf(performance, slim.signalDate)[slim.code] = PERFORMANCE_HORIZONS.map((horizon) => slim.outcomes[horizon]?.netReturnPct ?? null);
      }
    });
    detail?.finish(result.selections);
  };

  if (wanted.has("oos-detail")) {
    emit("oos-detail", (pack) => {
      // Pointless in memory: without a cache file the parent asks per request.
      if (!pack.path) throw new Error("DETAIL_NEEDS_CACHE_FILE");
      read(createDetailWriter(pack));
    });
  }
  if (!result) read(null);

  if (wanted.has("oos-index")) {
    emit("oos-index", (pack) => {
      for (const selection of result.selections) candidates.addSelection(selection);
      const freshness = buildFreshnessIndex(result.selections);
      pack.add("freshness", freshness);
      pack.add("candidate-names", candidateNames(result.selections, freshness.membership));
      pack.add("actionable", actionableSelections(result.selections));
      pack.add("status-candidates", candidates.result());
      for (const [date, day] of ranks) pack.add(`ranks:${date}`, day);
      for (const [date, day] of performance) pack.add(`performance:${date}`, day);
      pack.meta = { dates: freshness.dates };
    });
  }
  return result;
}

// A stock that dropped out of the ranked universe is in no current file any more.
function candidateNames(selections, membership) {
  const names = {};
  for (const { market, members } of selections) {
    for (const { code, name } of members) if (Object.hasOwn(membership, `${market}|${code}`)) names[`${market}|${code}`] = name;
  }
  return names;
}

/** Fallback for a read-only cache directory: one detail answer, from source. */
export function buildDetailFromSource(dataDir, { strategyId, market, limit }) {
  const selections = [];
  scanJsonlSync(path.join(dataDir, INPUT_FILES.selections), (row) => {
    if (row?.strategyId === strategyId) selections.push(row);
  });
  const keys = new Set(selections.flatMap((row) => (row.members ?? []).map((member) => rowKey(row.signalDate, row.market, member.code))));
  const records = [];
  scanJsonlSync(path.join(dataDir, INPUT_FILES.history), (row) => {
    if (keys.has(rowKey(row?.signalDate, row?.market, row?.code))) records.push(row);
  });
  return buildStrategyDetail(records, selections, { strategyId, market, limit });
}

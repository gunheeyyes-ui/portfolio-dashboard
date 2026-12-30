// One pass over strategy-oos-selections.jsonl + strategy-oos-history.jsonl.
//
// Keeps only the fields the models read, and leaves the full rows of the
// actual/core/strong candidates in a small file (oos-candidates) so new index
// data, which changes all day, never re-parses the 60 MB originals.
import { closeSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { haltedPriceKeys } from "../../market-integrity.js";
import { scanJsonlSync } from "./jsonl.mjs";

export const SIMULATION_STRATEGY_IDS = new Set([
  "ACTIONABLE_ALL", "LEADER_TOP10", "CONSENSUS_5S_3A", "LEADER_A_AND_RS80", "CONSENSUS_AXIS_3_PLUS"
]);

export function rowKey(signalDate, market, code) {
  return `${signalDate}|${market}|${code}`;
}

function slimOutcome(outcome) {
  if (!outcome) return outcome;
  return {
    targetTradingDate: outcome.targetTradingDate,
    exitPrice: outcome.exitPrice,
    grossReturnPct: outcome.grossReturnPct,
    netReturnPct: outcome.netReturnPct,
    mfePct: outcome.mfePct,
    maePct: outcome.maePct,
    benchmarkReturnPct: outcome.benchmarkReturnPct,
    excessReturnPct: outcome.excessReturnPct
  };
}

export function slimRecord(row) {
  const f = row.factors;
  const live = row.live;
  const outcomes = {};
  for (const horizon in row.outcomes) outcomes[horizon] = slimOutcome(row.outcomes[horizon]);
  return {
    signalDate: row.signalDate,
    market: row.market,
    code: row.code,
    name: row.name,
    signalPrice: row.signalPrice,
    entryDate: row.entryDate,
    entryOpen: row.entryOpen,
    status: row.status,
    factors: f ? {
      leaderRank: f.leaderRank,
      leaderGrade: f.leaderGrade,
      rs20: f.rs20,
      overheated: f.overheated,
      liquidityScore: f.liquidityScore,
      combinedTier: f.combinedTier,
      combinedScore: f.combinedScore,
      riskScore: f.riskScore,
      stabilizeScore: f.stabilizeScore,
      leaderRebound: f.leaderRebound,
      deepRecovery: f.deepRecovery,
      cafe: f.cafe,
      mtt: f.mtt,
      flags: f.flags ? { H2: f.flags.H2, H3: f.flags.H3 } : f.flags
    } : f,
    frozenConsensus: row.frozenConsensus
      ? { strategyCount: row.frozenConsensus.strategyCount, axisCount: row.frozenConsensus.axisCount }
      : row.frozenConsensus,
    entryDayOutcome: slimOutcome(row.entryDayOutcome),
    outcomes,
    live: live ? {
      currentPrice: live.currentPrice,
      currentReturnPct: live.currentReturnPct,
      currentGrossReturnPct: live.currentGrossReturnPct,
      tradingDaysElapsed: live.tradingDaysElapsed,
      lastEvaluatedDate: live.lastEvaluatedDate
    } : live
  };
}

// Codes and names repeat on every day; sharing one string per value matters
// for 100k selection members.
function createInterner() {
  const seen = new Map();
  return (value) => {
    if (typeof value !== "string") return value;
    const known = seen.get(value);
    if (known !== undefined) return known;
    seen.set(value, value);
    return value;
  };
}

/** Buffered temp-file writer; published by rename, silently off on failure. */
class LineFile {
  constructor(path) {
    this.path = path;
    this.tempPath = `${path}.${process.pid}.tmp`;
    this.chunks = [];
    this.pending = 0;
    this.fd = null;
    try { this.fd = openSync(this.tempPath, "w"); } catch { /* cache is optional */ }
  }

  line(value) {
    if (this.fd === null) return;
    // Bytes are a view on the scanner's reusable buffer: Buffer.from copies.
    const bytes = Buffer.from(Buffer.isBuffer(value) ? value : JSON.stringify(value));
    this.chunks.push(bytes, NEWLINE);
    this.pending += bytes.length + 1;
    if (this.pending >= 512 * 1024) this.flush();
  }

  flush() {
    if (this.fd === null) return;
    try {
      const block = Buffer.concat(this.chunks, this.pending);
      let written = 0;
      while (written < block.length) written += writeSync(this.fd, block, written);
    } catch {
      this.discard();
    }
    this.chunks = [];
    this.pending = 0;
  }

  publish() {
    // The end marker is what makes a complete file recognisable.
    this.line({ end: true });
    this.flush();
    if (this.fd === null) return false;
    try {
      closeSync(this.fd);
      this.fd = null;
      renameSync(this.tempPath, this.path);
      return true;
    } catch {
      this.discard();
      return false;
    }
  }

  discard() {
    if (this.fd !== null) try { closeSync(this.fd); } catch { /* already closed */ }
    this.fd = null;
    try { unlinkSync(this.tempPath); } catch { /* never created */ }
  }
}

const NEWLINE = Buffer.from("\n");

function memberKeys(selections, strategyId) {
  const keys = new Set();
  for (const selection of selections) {
    if (selection.strategyId !== strategyId) continue;
    for (const member of selection.members ?? []) keys.add(rowKey(selection.signalDate, selection.market, member.code));
  }
  return keys;
}

function candidateKeys(selections) {
  const both = (left, right) => {
    const other = memberKeys(selections, right);
    return [...memberKeys(selections, left)].filter((key) => other.has(key));
  };
  return new Set([
    ...memberKeys(selections, "ACTIONABLE_ALL"),
    ...both("LEADER_TOP10", "CONSENSUS_5S_3A"),
    ...both("LEADER_A_AND_RS80", "CONSENSUS_AXIS_3_PLUS")
  ]);
}

/**
 * Reads both files completely.
 * `onRecord(row, slim)` sees each full record once, for per-record outputs.
 */
export function readOosSource({ historyFile, selectionFile, candidateFile, onRecord = () => {} }) {
  const intern = createInterner();
  const selections = [];
  const selectionScan = scanJsonlSync(selectionFile, (row) => {
    if (!row || typeof row !== "object") return;
    row.strategyId = intern(row.strategyId);
    row.signalDate = intern(row.signalDate);
    row.market = intern(row.market);
    selections.push({
      signalDate: row.signalDate,
      market: row.market,
      strategyId: row.strategyId,
      recordedAt: intern(row.recordedAt),
      targetCount: row.targetCount,
      validCount: row.validCount,
      naCount: row.naCount,
      members: (row.members ?? []).map((member) => ({ code: intern(member.code), name: intern(member.name), rank: member.rank }))
    });
  });

  const wanted = candidateKeys(selections);
  const candidateOut = candidateFile ? new LineFile(candidateFile) : null;
  const records = [];
  // Whole-history facts the simulation health block needs from the rows that
  // are not candidates: [neither, frozen only, entry-day only, both].
  const others = [0, 0, 0, 0];
  const dates = new Set();
  const historyScan = scanJsonlSync(historyFile, (row, offset, bytes) => {
    if (!row || typeof row !== "object") return;
    const slim = slimRecord(row);
    for (const field of ["signalDate", "market", "code", "name", "entryDate", "status"]) slim[field] = intern(slim[field]);
    onRecord(row, slim);
    records.push(slim);
    if (slim.signalDate) dates.add(slim.signalDate);
    if (wanted.has(rowKey(row.signalDate, row.market, row.code))) {
      candidateOut?.line(bytes);
    } else {
      others[(row.frozenConsensus ? 1 : 0) + (row.entryDayOutcome ? 2 : 0)] += 1;
    }
  });

  const halted = haltedPriceKeys(records);
  const invalidLines = historyScan.invalidLines + selectionScan.invalidLines;
  const simulation = {
    invalidLines,
    halted: [...halted],
    others,
    dates: [...dates],
    selectionCount: selections.length,
    selections: selections
      .filter((selection) => SIMULATION_STRATEGY_IDS.has(selection.strategyId))
      .map(({ signalDate, market, strategyId, members }) => ({ signalDate, market, strategyId, members: members.map(({ code }) => ({ code })) }))
  };
  candidateOut?.line({ simulation });
  const published = candidateOut?.publish() ?? false;
  return {
    records,
    selections,
    halted,
    invalidLines,
    loadCandidates: candidateLoader({ published, candidateFile, historyFile, wanted, simulation })
  };
}

// Full rows are not kept in memory during the pass; without a cache file
// (read-only cache directory) they are collected by a second pass. A separate
// function, because a closure made during the pass would keep all its rows alive.
function candidateLoader({ published, candidateFile, historyFile, wanted, simulation }) {
  return () => {
    const cached = published ? readCandidateFile(candidateFile) : null;
    if (cached) return cached;
    const candidates = [];
    scanJsonlSync(historyFile, (row) => {
      if (row && wanted.has(rowKey(row.signalDate, row.market, row.code))) candidates.push(row);
    });
    return { simulation, candidates: tradableOnly(candidates, simulation) };
  };
}

function tradableOnly(candidates, { halted }) {
  const keys = new Set(halted);
  return candidates.filter((row) => !keys.has(rowKey(row.signalDate, row.market, row.code)));
}

/** `{ simulation, candidates }` from the candidate file, or null: a cache that cannot be read is a cache miss. */
export function readCandidateFile(path) {
  const candidates = [];
  let simulation = null;
  let complete = false;
  let invalidLines;
  try {
    ({ invalidLines } = scanJsonlSync(path, (row) => {
      if (row.end === true) complete = true;
      else if (row.simulation) simulation = row.simulation;
      else candidates.push(row);
    }));
  } catch {
    return null;
  }
  return complete && simulation && !invalidLines ? { simulation, candidates: tradableOnly(candidates, simulation) } : null;
}

// What the worker produces, and from which input files. Shared by both sides.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const INPUT_FILES = {
  history: "strategy-oos-history.jsonl",
  selections: "strategy-oos-selections.jsonl",
  statuses: "market-status-history.jsonl",
  summary: "strategy-oos-summary.json",
  state: "strategy-oos-state.json",
  indexes: "market-index-history.json",
  ranking: "ranking-live-history.jsonl",
  reviews: "ai-review-history.jsonl"
};

const OOS = ["history", "selections"];
// Without a stored summary the validation numbers are rebuilt from history.
const withSummary = (...inputs) => (stamps) => (stamps.summary === MISSING ? [...new Set([...inputs, "summary", ...OOS, "state"])] : [...inputs, "summary"]);

export const MISSING = "missing";

/** task -> input names (or a function of the current stamps). */
export const TASKS = {
  // The order is the default order of work: what the home page needs is first.
  ranking: ["ranking"],
  "oos-index": OOS,
  "oos-detail": OOS,
  "simulation-integrity": [...OOS, "statuses"],
  "paper-auto": [...OOS, "statuses"],
  "strategy-paper-lab": withSummary(...OOS, "statuses"),
  "strategy-validation": withSummary(),
  "simulation-v2": [...OOS, "state", "indexes"]
};
export const TASK_NAMES = Object.keys(TASKS);
// Worker-only file that saves the next worker the full history pass.
export const CANDIDATE_FILE = "oos-candidates";

export function inputsOf(name, stamps) {
  const inputs = name === CANDIDATE_FILE ? OOS : TASKS[name];
  return typeof inputs === "function" ? inputs(stamps) : inputs;
}

export function keyOf(name, stamps) {
  const hash = createHash("sha1").update(name);
  for (const input of inputsOf(name, stamps)) hash.update(`|${input}=${stamps[input]}`);
  return hash.digest("hex").slice(0, 16);
}

/** Size + mtime (ns) of every input; `mtimes` in ms for staleness checks. */
export function createInputStamps(dataDir) {
  let indexes = { stamp: null, content: null };

  // Viewing the simulation page rewrites the index file with an unchanged
  // series and a new updatedAt, so it is compared by content.
  async function indexContent(stamp) {
    if (indexes.stamp !== stamp) {
      const text = await readFile(path.join(dataDir, INPUT_FILES.indexes), "utf8");
      let markets;
      try { markets = JSON.stringify(JSON.parse(text).markets); } catch { markets = text; }
      indexes = { stamp, content: createHash("sha1").update(String(markets)).digest("hex") };
    }
    return indexes.content;
  }

  return async function readStamps() {
    const stamps = {};
    const mtimes = {};
    await Promise.all(Object.entries(INPUT_FILES).map(async ([name, file]) => {
      try {
        const info = await stat(path.join(dataDir, file), { bigint: true });
        stamps[name] = `${info.size}:${info.mtimeNs}`;
        mtimes[name] = Number(info.mtimeNs / 1_000_000n);
        if (name === "indexes") stamps[name] = await indexContent(stamps[name]);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        stamps[name] = MISSING;
        mtimes[name] = 0;
      }
    }));
    return { stamps, mtimes };
  };
}

/**
 * Hash of every source file the results depend on (the import graph of the
 * worker), so any deploy that changes logic invalidates the disk cache without
 * a version number somebody has to remember.
 */
export function codeVersion(entry = fileURLToPath(new URL("./worker.mjs", import.meta.url))) {
  const files = new Map();
  const visit = (file) => {
    if (files.has(file)) return;
    const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    files.set(file, source);
    for (const [, specifier] of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      visit(path.resolve(path.dirname(file), specifier));
    }
  };
  visit(entry);
  const hash = createHash("sha1");
  for (const source of [...files.values()].sort()) hash.update(source);
  return hash.digest("hex").slice(0, 12);
}

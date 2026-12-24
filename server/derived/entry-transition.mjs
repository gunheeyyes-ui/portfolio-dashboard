// /api/entry-transition-history: ACTIONABLE_ALL selections per market plus the
// recorded trading calendar. The selections come precomputed; the two small
// JSON files are read when they change.
import { readFileSync } from "node:fs";
import path from "node:path";

import { INPUT_FILES } from "./catalog.mjs";

const MARKETS = ["KOSPI", "KOSDAQ"];

/** Worker side: newest first, at most `limitPerMarket` days per market. */
export function actionableSelections(selections, limitPerMarket = 120) {
  const rows = selections
    .filter((row) => row.strategyId === "ACTIONABLE_ALL" && MARKETS.includes(row.market))
    .map((row) => ({
      signalDate: row.signalDate,
      market: row.market,
      strategyId: "ACTIONABLE_ALL",
      members: row.members.map((member) => ({
        code: String(member?.code ?? ""),
        name: member?.name ?? ""
      })).filter((member) => member.code)
    }));
  return MARKETS.flatMap((market) => rows
    .filter((row) => row.market === market)
    .sort((a, b) => b.signalDate.localeCompare(a.signalDate))
    .slice(0, limitPerMarket));
}

function normalizeTradingDate(value) {
  const text = String(value ?? "");
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function tradingDatesByMarket(parsed, limitPerMarket = 260) {
  return Object.fromEntries(MARKETS.map((market) => [
    market,
    [...new Set((parsed?.markets?.[market] ?? []).map((row) => normalizeTradingDate(row?.date)).filter(Boolean))]
      .sort()
      .slice(-limitPerMarket)
  ]));
}

// Synchronous on purpose: both files are small, and on Windows this process could
// not replace the index file while an asynchronous read has it open.
function readJson(filePath, fallback) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function buildEntryTransitionHistory(dataDir, selections) {
  const indexes = readJson(path.join(dataDir, INPUT_FILES.indexes), null);
  const state = readJson(path.join(dataDir, INPUT_FILES.state), {});
  const tradingDates = tradingDatesByMarket(indexes);
  return {
    schemaVersion: "entry-transition-history-v2",
    selections,
    tradingDatesByMarket: tradingDates,
    diagnostics: {
      recordedDates: Array.isArray(state?.recordedDates) ? state.recordedDates : [],
      missingSnapshotDates: Array.isArray(state?.missingSnapshotDates) ? state.missingSnapshotDates : [],
      lastSnapshotAt: state?.lastSnapshotAt ?? null,
      lastEvaluatedAt: state?.lastEvaluatedAt ?? null,
      recentSkipped: Array.isArray(state?.skipped) ? state.skipped.slice(-10) : [],
      latestSelectionDateByMarket: Object.fromEntries(MARKETS.map((market) => [
        market,
        selections.filter((row) => row.market === market).map((row) => row.signalDate).sort().at(-1) ?? null
      ])),
      latestTradingDateByMarket: Object.fromEntries(MARKETS.map((market) => [market, tradingDates[market]?.at(-1) ?? null]))
    }
  };
}

// /api/ranking-validation and the previous-day ranks of the main table.
import { buildRankingLiveSummary, previousRanksFrom, withoutHaltedObservations } from "../../ranking-live-tracker.js";
import { scanJsonlSync } from "./jsonl.mjs";

const RANKING_MARKETS = ["ALL", "KOSPI", "KOSDAQ"];
const RANKING_FIELDS = ["signalDate", "market", "ticker", "currentPrice", "entryPrice", "reviewRank", "rankingTier", "scoutStatus", "cafePass", "minerviniPass", "marketRegime"];

/** Worker side: whole-history answers, plus each day's rows and ranks. */
export function writeRanking(pack, filePath) {
  const stored = [];
  // `recent` shows complete rows, at most ten per market and date; everywhere
  // else the slim row is enough.
  const recent = new Map();
  const { invalidLines } = scanJsonlSync(filePath, (row) => {
    if (!row || typeof row !== "object") return;
    const slim = {};
    for (const field of RANKING_FIELDS) slim[field] = row[field];
    for (const field of ["outcome3", "outcome5", "outcome10"]) {
      const outcome = row[field];
      slim[field] = outcome ? {
        netReturnPct: outcome.netReturnPct,
        excessReturnPct: outcome.excessReturnPct,
        maxFavorablePct: outcome.maxFavorablePct,
        maxAdversePct: outcome.maxAdversePct
      } : null;
    }
    const position = stored.push(slim) - 1;
    const key = `${row.signalDate}|${row.market}`;
    if (!recent.has(key)) recent.set(key, []);
    const top = recent.get(key);
    if (top.length === 10 && !(row.reviewRank < top[9].row.reviewRank)) return;
    // Array#sort is stable, so ties keep file order exactly like the summary.
    top.push({ row, position });
    top.sort((a, b) => a.row.reviewRank - b.row.reviewRank);
    top.splice(10);
  });
  for (const top of recent.values()) for (const { row, position } of top) stored[position] = row;
  // Here, over the whole history: one day alone may not show that a price stood still.
  const rows = withoutHaltedObservations(stored);

  for (const market of RANKING_MARKETS) pack.add(market, buildRankingLiveSummary(rows, { market, invalidLines }), { gzip: true });
  const byDate = new Map();
  for (const row of rows) {
    if (!row.signalDate) continue;
    if (!byDate.has(row.signalDate)) byDate.set(row.signalDate, []);
    byDate.get(row.signalDate).push(row);
  }
  for (const [date, day] of byDate) {
    pack.add(`day:${date}`, day);
    pack.add(`ranks:${date}`, Object.fromEntries(previousRanksFrom(day, null).ranks));
  }
  pack.meta = { dates: [...byDate.keys()].sort(), invalidLines };
}

/** Main side: the summary of one signal date from its own rows. */
export function summariseRankingDay({ dates, invalidLines }, day, { market, signalDate }) {
  // `dates` covers the whole history: other days contribute only their date.
  const others = dates.filter((date) => date !== signalDate).map((date) => ({ signalDate: date, market: null }));
  return buildRankingLiveSummary([...day, ...others], { market, signalDate, invalidLines });
}

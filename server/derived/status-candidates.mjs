// Which stocks of the latest signal date need a market-status check: those a paper
// account may enter, and the list on the home page. Shared by the derived worker and the collector's own fallback.
import { followList } from "../../follow-account.js";
import { marketStatusKey } from "../../market-integrity.js";

const PAPER_SELECTION_IDS = new Set(["ACTIONABLE_ALL", "TIMING_TOP10", "RANKING_V2_TOP10", "LEADER_TOP10", "SCOUT_TOP10", "CAFE", "MTT"]);

function consensusCount(row, field) {
  return Number(row?.frozenConsensus?.[field] ?? 0);
}

function derivedPaperCandidate(row) {
  const f = row?.factors ?? {};
  const core = Number(f.leaderRank ?? 9999) <= 10 && consensusCount(row, "strategyCount") >= 5 && consensusCount(row, "axisCount") >= 3;
  const strong = f.leaderGrade === "A" && Number(f.rs20 ?? -1) >= 80 && consensusCount(row, "axisCount") >= 3;
  const strategy = f.leaderRebound === true || f.deepRecovery === true || f.cafe === true || f.mtt === true || f.flags?.H2 === true || f.flags?.H3 === true;
  return core || strong || strategy;
}

/** Collects rows in any order-preserving pass; only the latest date is kept. */
export function createStatusCandidateCollector() {
  let signalDate = null;
  let rows = [];
  let selected = new Set();

  function advance(date) {
    if (!date || (signalDate !== null && date < signalDate)) return false;
    if (date !== signalDate) {
      signalDate = date;
      rows = [];
      selected = new Set();
    }
    return true;
  }

  return {
    addRecord(row) {
      if (!row?.signalDate || !advance(row.signalDate)) return;
      rows.push({ signalDate: row.signalDate, market: row.market, code: row.code, name: row.name, factors: row.factors, derived: derivedPaperCandidate(row) });
    },
    // Feed every record first: a selection never advances the date.
    addSelection(selection) {
      if (!selection || selection.signalDate !== signalDate || !PAPER_SELECTION_IDS.has(selection.strategyId)) return;
      for (const member of selection.members ?? []) selected.add(marketStatusKey(signalDate, selection.market, member.code));
    },
    result() {
      const wanted = new Set(selected);
      const home = ["KOSPI", "KOSDAQ"].flatMap((market) => followList(rows, market));
      for (const row of [...rows.filter((item) => item.derived), ...home]) wanted.add(marketStatusKey(row.signalDate, row.market, row.code));
      return {
        signalDate,
        rows: rows
          .filter((row) => wanted.has(marketStatusKey(row.signalDate, row.market, row.code)))
          .map(({ derived, factors, ...row }) => row)
      };
    }
  };
}

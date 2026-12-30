import assert from "node:assert/strict";
import test from "node:test";

import { buildCandidateFreshness } from "./candidate-freshness-service.js";

const record = (signalDate, code, leaderRank, rs20 = 90) => ({ signalDate, market: "KOSPI", code, name: code, factors: { leaderRank, rs20 } });
// { "2026-09-01": ["000002"] }: the stocks on the home list of each recorded day, best rank first.
const history = (days) => ({
  selections: Object.keys(days).map((signalDate) => ({ signalDate, market: "KOSPI", strategyId: "LEADER_TOP10", members: [] })),
  records: Object.entries(days).flatMap(([signalDate, codes]) => codes.map((code, index) => record(signalDate, code, index + 1)))
});
const ask = (days, signalDate, codes) => buildCandidateFreshness({
  ...history(days), signalDate, candidates: codes.map((code, index) => ({ code, market: "KOSPI", leaderRank: index + 1 }))
});

test("classifies current candidates as 신규 / 유지 N일 / 재진입 on signal-day history", () => {
  const result = ask({ "2026-09-01": ["000002"], "2026-09-02": [], "2026-09-03": ["000001"], "2026-09-04": ["000001"] }, "2026-09-05", ["000001", "000002", "000003"]);
  assert.equal(result.previousSignalDate, "2026-09-04");
  assert.deepEqual(result.rows.map((row) => [row.code, row.status, row.streakTradingDays]), [
    ["000001", "MAINTAIN", 3],
    ["000002", "REENTRY", 1],
    ["000003", "NEW", 1]
  ]);
  assert.equal(result.rows[1].gapTradingDays, 3);
  assert.deepEqual(result.counts, { new: 1, maintain: 1, reentry: 1 });
});

test("maintain streak crosses weekends because it follows recorded signal dates, not calendar days", () => {
  const result = ask({ "2026-09-03": ["000001"], "2026-09-04": ["000001"] }, "2026-09-07", ["000001"]);
  assert.equal(result.rows[0].status, "MAINTAIN");
  assert.equal(result.rows[0].streakTradingDays, 3);
});

test("reports previous-signal Leader rank delta without changing ranking logic", () => {
  const result = ask({ "2026-09-04": ["000009", "000008", "000001"] }, "2026-09-05", ["000001"]);
  assert.equal(result.rows[0].previousLeaderRank, 3);
  assert.equal(result.rows[0].currentLeaderRank, 1);
  assert.equal(result.rows[0].leaderRankDelta, -2);
});

test("a stock listed only for its turnover, or ranked eleventh, was not on the list", () => {
  const { selections } = history({ "2026-09-01": [], "2026-09-02": [] });
  const eleven = Array.from({ length: 11 }, (_, index) => record("2026-09-01", String(100001 + index), index + 1));
  const result = buildCandidateFreshness({
    selections, records: [...eleven, record("2026-09-01", "000002", 1, null)], signalDate: "2026-09-02",
    candidates: ["100010", "100011", "000002"].map((code) => ({ code, market: "KOSPI" }))
  });
  assert.deepEqual(result.rows.map((row) => row.status), ["MAINTAIN", "NEW", "NEW"]);
});

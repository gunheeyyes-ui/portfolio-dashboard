import assert from "node:assert/strict";
import test from "node:test";
import { withParticle } from "./public/lib/format.js";
import { buildStrategyScoreboard, marketTrend, settledIndex, withMarketMoves } from "./strategy-scoreboard.js";

const DAYS = Array.from({ length: 40 }, (_, index) => new Date(Date.UTC(2026, 8, 1 + index)).toISOString().slice(0, 10));
const HOLDS = ["5", "10", "20"];
const code = (index) => String(100000 + index);

// 80 stocks a day; what one earns is decided by the function given.
function market(net) {
  return DAYS.flatMap((signalDate, day) => Array.from({ length: 80 }, (_, index) => ({
    signalDate, market: "KOSPI", code: code(index), name: `종목${index}`, signalPrice: 1000, factors: {},
    outcomes: Object.fromEntries(HOLDS.map((hold) => [hold, { netReturnPct: net(index, day) }]))
  })));
}

const strategy = (id, extra = {}) => ({ id, displayName: id, type: "rule", group: "x", subGroup: id, ...extra });
const picks = (strategyId, choose) => DAYS.map((signalDate, day) => ({
  strategyId, signalDate, market: "KOSPI", members: choose(day).map((index, position) => ({ code: code(index), name: "이름", rank: position + 1 }))
}));
const range = (from, length) => Array.from({ length }, (_, index) => from + index);

test("a strategy carried by one stock is named as such and a broad one wins", () => {
  // 0-39 beat the rest by a little every day, stock 79 soared, 40-78 lose.
  const records = market((index) => (index === 79 ? 60 : index < 40 ? 1 : -1));
  const registry = [strategy("BROAD"), strategy("ONE_STOCK"), strategy("PLAIN"), strategy("FLAG_C")];
  const selections = [
    ...picks("BROAD", (day) => range((day * 10) % 40, 10)),
    ...picks("ONE_STOCK", () => [79, ...range(40, 9)]),
    ...picks("PLAIN", () => range(40, 35)),
    ...picks("FLAG_C", () => range(0, 40))
  ];
  const board = buildStrategyScoreboard({ records, selections, registry });
  assert.equal(board.compared, 3, "a control group is not a strategy to buy");
  assert.deepEqual(board.steady.map(({ id, passedHolds }) => [id, passedHolds]), [["BROAD", 3]]);
  assert.equal(board.lucky.id, "ONE_STOCK");
  const lucky = board.lucky.holds["10"];
  assert.ok(lucky.gapPct > board.steady[0].holds["10"].gapPct, "its average is higher");
  assert.equal(lucky.bestStock.code, code(79));
  assert.ok(lucky.bestStock.withoutPct < 0 && lucky.checks.broad === false);
  assert.equal(board.picks.signalDate, DAYS.at(-1));
  assert.equal(board.picks.rows[0].rank, 1);
});

test("too few days or a lead in only one half never makes a winner", () => {
  const registry = [strategy("HALF"), strategy("SHORT")];
  const records = market((index, day) => (index < 40 && day < 20 ? 3 : 0));
  const board = buildStrategyScoreboard({
    records, registry, selections: [...picks("HALF", () => range(0, 40)), ...picks("SHORT", () => range(0, 40)).slice(0, 20)]
  });
  assert.deepEqual(board.steady, []);
  assert.equal(board.picks, null);
});

test("a halted record is in no average, neither the strategy's nor the day's", () => {
  const records = market((index, day) => (index === 0 && day === 0 ? -99 : index < 40 ? 3 : 1));
  const args = { records, registry: [strategy("BROAD")], selections: picks("BROAD", (day) => range((day * 10) % 40, 10)) };
  const halted = new Set([`${DAYS[0]}|KOSPI|${code(0)}`]);
  const [clean, dirty] = [{ ...args, halted }, args].map((input) => buildStrategyScoreboard(input).steady[0].holds["10"]);
  assert.equal(clean.netPct, 3);
  assert.ok(dirty.netPct < 3);
});

test("of two lengths of one ranking the shorter wins when it does about as well", () => {
  const records = market((index) => (index < 40 ? 2 : -1));
  const registry = [strategy("TOP10", { type: "ranking", subGroup: "r", topN: 10 }), strategy("TOP20", { type: "ranking", subGroup: "r", topN: 20 })];
  const rotate = (length) => (day) => range((day * 10) % 40, length).map((index) => index % 40);
  const board = buildStrategyScoreboard({ records, registry, selections: [...picks("TOP20", rotate(20)), ...picks("TOP10", rotate(10))] });
  assert.deepEqual(board.steady.map(({ id }) => id), ["TOP10"]);
});

test("accounts are ranked with the thin ones last, next to what the market did", () => {
  const account = (id, comparableReturnPct, closedTrades, extra = {}) => ({ id, label: id, exitVariant: "fixed3d", summary: { comparableReturnPct, closedTrades }, ...extra });
  const arena = {
    arenaPolicy: { startSignalDate: "2026-09-07", initialCapitalPerAccount: 1, holdTradingDays: 3 },
    comparisonAccounts: [account("few", 9, 3), account("worse", -8, 50), account("better", -2, 50), account("better-sl", -5, 60, { exitVariant: "sl5tp8", baseId: "better" })]
  };
  const board = withMarketMoves(buildStrategyScoreboard({ records: market(() => 0), registry: [], arena }), {
    markets: { KOSPI: [{ date: "20260904", close: 1 }, { date: "20260907", close: 100 }, { date: "20261010", close: 90 }, { date: "20261230", close: 1 }] }
  });
  assert.deepEqual(board.accounts.rows.map(({ id, enough }) => [id, enough]), [["better", true], ["worse", true], ["few", false]]);
  assert.equal(board.accounts.rows[0].stopTakePct, -5);
  assert.deepEqual(board.accounts.marketPct, { KOSPI: -10, KOSDAQ: null });
});

test("a long list keeps the first ten of each market", () => {
  const both = market(() => 1).flatMap((row) => [row, { ...row, market: "KOSDAQ" }])
    .map((row) => (Number(row.code) < 100040 ? { ...row, outcomes: Object.fromEntries(HOLDS.map((hold) => [hold, { netReturnPct: 3 }])) } : row));
  const selections = ["KOSPI", "KOSDAQ"].flatMap((name) => picks("LONG", () => range(0, 40)).map((row) => ({ ...row, market: name })));
  const board = buildStrategyScoreboard({ records: both, registry: [strategy("LONG")], selections });
  assert.deepEqual([board.picks.count, board.picks.ranked], [80, true]);
  assert.deepEqual(["KOSPI", "KOSDAQ"].map((name) => board.picks.rows.filter((row) => row.market === name).length), [10, 10]);
});

test("the market is measured up to the day the accounts are valued", () => {
  const records = market(() => 0).map((row) => ({ ...row, live: { lastEvaluatedDate: "20261230" } }));
  const board = withMarketMoves(buildStrategyScoreboard({ records, registry: [] }), {
    markets: { KOSPI: [{ date: "20260901", close: 100 }, { date: "20261230", close: 80 }], KOSDAQ: [] }
  });
  assert.deepEqual(board.period.marketPct, { KOSPI: -20, KOSDAQ: null });
});

test("particles follow the last sound", () => {
  const words = ["반등 우선 상위 10", "주도 순위 상위 5", "'눌림목(CAFE)'", "주도력 A", "반등 1차 후보", "'상대강도 90 이상'"];
  assert.deepEqual(words.map((word) => withParticle(word, "은", "는").at(-1)), ["은", "는", "은", "는", "는", "은"]);
});

test("no record at all gives an empty board, not an error", () => {
  const board = withMarketMoves(buildStrategyScoreboard(), null);
  assert.deepEqual([board.period.days, board.steady, board.lucky, board.accounts.rows], [0, [], null, []]);
});

test("a market is followed only while its index closes above the 120-day average", () => {
  const closes = (last) => Array.from({ length: 130 }, (_, day) => ({ date: String(20260101 + day), close: day === 129 ? last : 100 }));
  const trend = marketTrend({ markets: { KOSPI: closes(90), KOSDAQ: closes(110) } });
  assert.deepEqual([trend.KOSPI.above, trend.KOSDAQ.above], [false, true]);
  assert.equal(trend.KOSPI.average, Number(((119 * 100 + 90) / 120).toFixed(3)));
  assert.deepEqual(marketTrend({ markets: { KOSPI: closes(90).slice(0, 119) } }), { KOSPI: null, KOSDAQ: null });
});

test("the unfinished index bar of the day is no close", () => {
  const rows = [{ date: "20261229", close: 1 }, { date: "20261230", close: 2 }];
  const last = (updatedAt) => settledIndex({ updatedAt, markets: { KOSPI: rows, KOSDAQ: rows } }).markets.KOSPI.at(-1).date;
  assert.equal(last("2026-12-30T00:30:00.000Z"), "20261229", "09:30 in Seoul");
  assert.equal(last("2026-12-30T06:39:00.000Z"), "20261229", "15:39");
  assert.equal(last("2026-12-30T07:01:00.000Z"), "20261230", "16:01");
  assert.equal(last("2026-12-30T22:30:00.000Z"), "20261230", "07:30 the morning after");
  assert.equal(last(undefined), "20261230");
});

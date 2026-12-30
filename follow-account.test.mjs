import assert from "node:assert/strict";
import test from "node:test";
import { FOLLOW_COST, aboveAverage, followAccount, followHistory, followList } from "./follow-account.js";
import { isOverheated } from "./public/lib/overheat.js";
import { calcScoutBase } from "./server/scout.mjs";
import { featureFromRow } from "./strategy-oos-tracker.js";
import { followPlan } from "./strategy-scoreboard.js";

const MARKETS = ["KOSPI", "KOSDAQ"];
const day = (index) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
const compact = (index) => day(index).replaceAll("-", "");
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual}, expected ${expected}`);
// The cases below are laid out for switches 20 sessions apart.
const CYCLE = 20;
const pctAfter = (value) => (value - 1) * 100;

const record = (index, market, code, close, open, factors = {}, more = {}) => ({ signalDate: day(index), market, code, name: code, signalPrice: close, entryOpen: open, factors: { leaderRank: 1, rs20: 90, ...factors }, ...more });
// One stock per market. price(day) is its close; it opens there the next morning.
const flat = (days, price, last = days - 1) => Array.from({ length: days }, (_, index) => MARKETS.map((market, side) => record(index, market, `10000${side}`, price(index), index === last ? null : price(index)))).flat();
// Six sessions before the first record, so a 5-day average exists from day 0.
const indexes = (days, close = (index) => 100 + index) => {
  const bars = Array.from({ length: days + 6 }, (_, index) => ({ date: compact(index - 6), close: close(index - 6) }));
  return { markets: { KOSPI: bars, KOSDAQ: bars } };
};
const run = (records, indexData, sessions = indexData.markets.KOSPI.map(({ date }) => date)) => followAccount(followHistory(records, sessions, CYCLE), indexData, 5);

test("the followed list is the best ranks among the largest companies only", () => {
  const rows = [["1", 1, null], ["2", 2, 80], ["3", 5, 10], ["4", null, 50], ["5", 3, undefined]].map(([code, leaderRank, rs20]) => ({ market: "KOSPI", code, factors: { leaderRank, rs20 } }));
  assert.deepEqual(followList(rows, "KOSPI").map((row) => row.code), ["2", "3"]);
  assert.deepEqual(followList(rows, "KOSDAQ"), []);
});

test("a stock that shot up is passed over and the next rank moves up; an old record does not say", () => {
  const rows = [["1", true], ["2", false], ["3", undefined], ["4", null]].map(([code, overheated], index) => ({ market: "KOSPI", code, factors: { leaderRank: index + 1, rs20: 90, overheated } }));
  assert.deepEqual(followList(rows, "KOSPI").map((row) => row.code), ["2", "3", "4"]);
  const many = Array.from({ length: 12 }, (_, index) => ({ market: "KOSPI", code: String(index), factors: { leaderRank: index + 1, rs20: 90, overheated: index === 0 } }));
  assert.deepEqual(followList(many, "KOSPI").map((row) => row.factors.leaderRank), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

test("shooting up is 60% in 5 sessions or 100% in 15; unknown returns leave a stock in", () => {
  const cases = [[60, 0, true], [59.9, 99.9, false], [null, 100, true], [null, null, false], [undefined, undefined, false], [NaN, 20, false]];
  for (const [ret5, ret15, expected] of cases) assert.equal(isOverheated({ ret5, ret15 }), expected, `${ret5} ${ret15}`);
  assert.equal(isOverheated(null), false);
});

test("the record of a day says whether the stock shot up, from its own closes", () => {
  const closes = [...Array(5).fill(100), ...Array.from({ length: 15 }, (_, index) => 100 + (index + 1) * 7)];
  const history = closes.map((close, index) => ({ date: compact(index), open: close, high: close, low: close, close, volume: 1000 }));
  const scout = calcScoutBase({ market: "KOSPI", code: "1", name: "1" }, history, { price: closes.at(-1) });
  near(scout.ret15, 105);
  assert.ok(scout.ret5 < 60);
  const row = { code: "1", name: "1", price: 205, scout: { ...scout, rs20: 99 }, leader: { score: 90, rank: 1, grade: "A" } };
  assert.equal(featureFromRow(row, "KOSPI").overheated, true);
  assert.equal(featureFromRow({ ...row, scout: null }, "KOSPI").overheated, null);
});

test("the list is read again every ten sessions", () => {
  assert.deepEqual(followHistory(flat(25, () => 100)).switches.map(({ day }) => day), [0, 10, 20]);
});

test("a market is above its average only against the closes known that day", () => {
  const bars = [1, 2, 3, 1].map((close, index) => ({ date: compact(index), close }));
  assert.deepEqual([...aboveAverage(bars, 3).values()], [true, false]);
});

test("a rising list earns the rise less the buying cost, and carries on past a switch", () => {
  const account = run(flat(25, (index) => 100 + index), indexes(25));
  near(account.rest.returnPct, pctAfter(1 + 0.997 * (124 / 100 - 1 - FOLLOW_COST.buy)));
  assert.deepEqual(account.rest, account.always);
  assert.deepEqual([account.recordedDays, account.sessions, account.daysToSwitch, account.rest.holding.KOSPI, account.rest.bought, account.rest.oldPrices], [25, 25, 16, true, true, 0]);
});

test("falling below the average sells at the next open and waits for the next switch", () => {
  const close = (index) => (index < 10 ? 100 + index : index < 12 ? 50 : 200 + index);
  const account = run(flat(24, (index) => (index <= 10 ? 100 : index === 11 ? 75 : 56.25)), indexes(24, close));
  // Sold at 100 before the fall to 56. The index is back above on day 12, but nothing is
  // bought before the switch on day 20.
  const afterSale = 1 - 0.997 * (FOLLOW_COST.buy + FOLLOW_COST.sell);
  near(account.rest.returnPct, pctAfter(afterSale * (1 - 0.997 * FOLLOW_COST.buy)));
  assert.equal(account.rest.holding.KOSPI, true);
  assert.ok(account.always.returnPct < -43);
});

test("a stock that leaves the records is sold at its evaluated price, not at its last seen one", () => {
  // Both stocks of a market start at 100. The second is gone after day 5 and is worth 60 by day 21.
  const gone = MARKETS.flatMap((market) => Array.from({ length: 6 }, (_, index) => record(index, market, "200000", 100, 100, { leaderRank: 2 }, {
    outcomes: { 5: { targetTradingDate: compact(index + 6), grossReturnPct: 0 }, 20: { targetTradingDate: compact(index + 21), grossReturnPct: -40 } }
  })));
  const account = run([...flat(24, () => 100), ...gone], indexes(24));
  assert.ok(account.always.returnPct < -19.5 && account.always.returnPct > -21, String(account.always.returnPct));
  const still = run([...flat(15, () => 100), ...gone], indexes(15));
  assert.equal(still.always.oldPrices, 2, "and says how many holdings are valued at an old price");
});

test("a bonus issue or a split is no loss", () => {
  const before = (index) => index <= 9;
  const overnight = flat(20, (index) => (before(index) ? 100 : 50)).map((row) => (row.signalDate === day(9) ? { ...row, entryOpen: 50 } : row));
  near(run(overnight, indexes(20)).always.returnPct, pctAfter(1 - 0.997 * FOLLOW_COST.buy));
  near(run(flat(20, (index) => (before(index) ? 100 : 20)), indexes(20)).always.returnPct, pctAfter(1 - 0.997 * FOLLOW_COST.buy));
});

test("a halted stock is sold when it trades again, at what it is worth then", () => {
  const rows = flat(19, (index) => (index < 13 ? 100 : 80)).map((row) => (row.signalDate >= day(8) && row.signalDate < day(12) ? { ...row, entryOpen: null } : row))
    .map((row) => (row.signalDate === day(12) ? { ...row, entryOpen: 80 } : row));
  const account = run(rows, indexes(19, (index) => (index < 9 ? 100 + index : 50)));
  near(account.rest.returnPct, pctAfter(1 + 0.997 * (0.8 * (1 - FOLLOW_COST.sell) - 1 - FOLLOW_COST.buy)));
  assert.equal(account.rest.holding.KOSPI, false);
});

test("20 sessions are counted on the calendar, and a day without ranks is no switch day", () => {
  // Days 5-14 were not recorded; day 20 has no ranks at all.
  const rows = flat(30, () => 100).filter((row) => row.signalDate < day(5) || row.signalDate > day(14))
    .map((row) => (row.signalDate === day(20) ? { ...row, factors: { leaderRank: 1, rs20: null } } : row));
  const sessions = Array.from({ length: 30 }, (_, index) => compact(index));
  const history = followHistory(rows, sessions, CYCLE);
  assert.deepEqual(history.switches.map((item) => history.days[item.day]), [day(0), day(21)]);
  assert.deepEqual([history.days.length, history.sessions, history.daysToSwitch], [20, 30, 12]);
  // The index falls and recovers inside the gap: still a reason to sell.
  const account = run(rows, indexes(30, (index) => (index === 8 ? 10 : 100 + index)));
  assert.ok(account.rest.returnPct < account.always.returnPct);
});

test("without enough index history there is no account rather than a wrong one", () => {
  const history = followHistory(flat(10, () => 100));
  assert.equal(followAccount(history, { markets: { KOSPI: [{ date: compact(0), close: 1 }], KOSDAQ: [] } }, 5), null);
  assert.equal(followAccount(followHistory([]), indexes(3), 5), null);
  assert.equal(followAccount(undefined, null, 5), null);
});

test("a limit-up day after a lower open is a gain, not a split", () => {
  // Close 100, open 98, close 130: 1.33 times the open, but 1.30 times the close before.
  const rows = flat(10, (index) => (index < 4 ? 100 : 130)).map((row) => (row.signalDate === day(3) ? { ...row, entryOpen: 98 } : row));
  near(run(rows, indexes(10)).always.returnPct, pctAfter(1 + 0.997 * (1.3 - 1 - FOLLOW_COST.buy)));
});

test("a split while the stock was not recorded is no loss either", () => {
  const evaluated = (row, index) => ({ ...row, outcomes: { 5: { targetTradingDate: compact(index + 6), grossReturnPct: 0 } }, live: { currentPrice: 20, currentGrossReturnPct: 0, lastEvaluatedDate: compact(14) } });
  for (const missing of [[6], [6, 7, 8]]) {
    const rows = flat(15, (index) => (index < 6 ? 100 : 20)).filter((row) => !missing.some((index) => row.signalDate === day(index)));
    near(run(rows, indexes(15)).always.returnPct, pctAfter(1 - 0.997 * FOLLOW_COST.buy));
  }
  // Gone for good after day 5, and split since: the live price is on another basis.
  const gone = MARKETS.flatMap((market) => Array.from({ length: 6 }, (_, index) => evaluated(record(index, market, "200000", 100, 100, { leaderRank: 2 }), index)));
  near(run([...flat(15, () => 100), ...gone], indexes(15)).always.returnPct, pctAfter(1 - 0.997 * FOLLOW_COST.buy));
});

test("a switch buys with the money there is, not with more", () => {
  // Nine stocks gained 10% and are left alone; the tenth halved and is replaced by one that doubles.
  const rows = MARKETS.flatMap((market) => Array.from({ length: 24 }, (_, index) => Array.from({ length: 11 }, (_, stock) => {
    const listed = stock < 9 || (index < 20 ? stock === 9 : stock === 10);
    const price = stock < 9 ? (index < 10 ? 100 : 110) : stock === 9 ? (index < 5 ? 100 : index < 10 ? 72 : 50) : (index < 21 ? 100 : index < 22 ? 130 : index < 23 ? 165 : 200);
    return record(index, market, String(100000 + stock), price, price, { leaderRank: listed ? stock + 1 : 99, rs20: listed ? 90 : null });
  })).flat());
  const account = run(rows, indexes(24));
  // Before the switch: 0.997 in stocks, 0.9 of it up 10% and 0.1 of it halved. What the tenth
  // brought and the idle cash is all there is for the new one.
  const cash = 0.003 - 0.997 * FOLLOW_COST.buy + 0.997 * 0.1 * 0.5 * (1 - FOLLOW_COST.sell);
  near(account.always.returnPct, pctAfter(0.997 * 0.9 * 1.1 + (cash / (1 + FOLLOW_COST.buy)) * 2));
});

test("a halted stock that left the list goes at its first open, however long that takes", () => {
  // Halted from day 18, off the list on day 20, trading again at 70 on the morning after `back`.
  for (const back of [22, 44]) {
    const rows = flat(50, () => 100, -1).map((row) => ({ ...row, factors: { leaderRank: 2, rs20: 90 } }));
    const old = MARKETS.flatMap((market) => Array.from({ length: 50 }, (_, index) => record(index, market, "200000", index <= back ? 100 : index === back + 1 ? 70 : 40, index >= 18 && index < back ? null : index === back ? 75 : 40, { leaderRank: 1, rs20: index < 20 ? 90 : null })));
    const account = run([...rows, ...old].map((row) => (row.signalDate === day(49) ? { ...row, entryOpen: null } : row)), indexes(50));
    assert.ok(account.always.returnPct < -12 && account.always.returnPct > -13.5, `${back}: ${account.always.returnPct}`);
  }
});

test("sessions are counted from the first switch", () => {
  const rows = flat(30, () => 100).map((row) => (row.signalDate < day(5) ? { ...row, factors: { leaderRank: 1, rs20: null } } : row));
  const account = run(rows, indexes(30));
  assert.deepEqual([account.startDate, account.sessions, account.recordedDays], [day(5), 25, 25]);
});

test("a bonus issue too small for the daily limit is known from the older records", () => {
  // Three new shares for ten: 100 becomes 76.9 on the morning after day 9, and nothing was lost.
  const outcomes = (index) => Object.fromEntries([1, 3, 5].map((hold) => [hold, { targetTradingDate: compact(index + 1 + hold), grossReturnPct: 0 }]));
  const rows = flat(19, (index) => (index <= 9 ? 100 : 76.9)).map((row, at) => {
    const index = Math.floor(at / 2);
    return { ...row, ...(index === 9 && { entryOpen: 76.9 }), entryDayOutcome: { targetTradingDate: compact(index + 1), grossReturnPct: 0, mfePct: 1, maePct: -1 }, outcomes: outcomes(index) };
  });
  const account = run(rows, indexes(19));
  near(account.always.returnPct, pctAfter(1 - 0.997 * FOLLOW_COST.buy));
  near(account.always.maxDrawdownPct, account.always.returnPct);
});

test("a halted stock recorded at its standing price is not sold at it", () => {
  const still = (index) => index >= 18 && index < 22;
  const old = MARKETS.flatMap((market) => Array.from({ length: 30 }, (_, index) => record(index, market, "200000", index <= 22 ? 100 : 75, index < 22 ? 100 : 75, { leaderRank: 1, rs20: index < 20 ? 90 : null }, {
    entryDayOutcome: { targetTradingDate: compact(index + 1), grossReturnPct: 0, mfePct: still(index) ? 0 : 1, maePct: still(index) ? 0 : -1 }
  })));
  const rows = flat(30, () => 100).map((row) => ({ ...row, factors: { leaderRank: 2, rs20: 90 } }));
  const account = run([...rows, ...old], indexes(30));
  assert.ok(account.always.returnPct < -12 && account.always.returnPct > -13.5, String(account.always.returnPct));
});

test("a price from a record older than the listing is used when it is the newest one", () => {
  // Listed on days 3 and 20 only, recorded before that; the record of day 1 knows day 22.
  const rows = [...flat(24, () => 100), ...MARKETS.flatMap((market) => [record(1, market, "200000", 100, 100, { leaderRank: 1, rs20: null }, { outcomes: { 20: { targetTradingDate: compact(22), grossReturnPct: 50 } } }), record(3, market, "200000", 100, 100, { leaderRank: 2 })])]
    .map((row) => (row.signalDate < day(3) ? { ...row, factors: { leaderRank: 1, rs20: null } } : row)).filter((row) => row.signalDate !== day(23) || row.code !== "200000");
  assert.ok(run(rows, indexes(24)).always.returnPct > 20);
});

test("a recorded day whose opens were not written is told, the newest one is not", () => {
  const rows = flat(12, () => 100);
  assert.equal(followHistory(rows).opensMissing, false);
  const failed = rows.map((row) => (row.signalDate === day(10) && row.market === "KOSDAQ" ? { ...row, entryOpen: null } : row));
  assert.equal(followHistory(failed).opensMissing, true);
});

test("the plan names what is held, and on the switch day what goes, comes and stays", () => {
  // KOSPI holds A and B; on day 20 C takes the place of B. KOSDAQ keeps its one stock.
  const days = (count) => Array.from({ length: count }, (_, index) => {
    const price = 100 + index;
    const open = index === count - 1 ? null : price;
    const row = (code, leaderRank, rs20 = 90) => record(index, "KOSPI", code, price, open, { leaderRank, rs20 }, { name: `이름${code}` });
    return [row("A", 1), row("B", 2, index < 20 ? 90 : null), row("C", 3, index < 20 ? null : 90), record(index, "KOSDAQ", "D", price, open)];
  }).flat();
  const planOf = (count) => {
    const history = followHistory(days(count), Array.from({ length: count }, (_, index) => compact(index)), CYCLE);
    const { markets } = followPlan(history, followAccount(history, indexes(count), 5), { KOSPI: { date: compact(count - 1), gapPct: 1 }, KOSDAQ: { date: compact(count - 1), gapPct: 1 } });
    return Object.values(markets).map(({ order, stocks }) => [order, stocks]);
  };
  const keepD = { sell: [], buy: [], keep: ["D"] };
  assert.deepEqual(planOf(11), [["KEEP", { sell: [], buy: [], keep: ["이름A", "이름B"] }], ["KEEP", keepD]]);
  assert.deepEqual(planOf(21), [["SWITCH", { sell: ["이름B"], buy: ["이름C"], keep: ["이름A"] }], ["SWITCH", keepD]]);
  assert.deepEqual(planOf(25)[0], ["KEEP", { sell: [], buy: [], keep: ["이름A", "이름C"] }]);
});

// "Which one is best right now?" answered from the records every other page keeps apart:
// the 107 live strategies, the home shortlist and the paper accounts. Nothing here is a
// new signal; it only compares results that already happened.
//
// The highest average is not the answer by itself. One stock that tripled can carry a
// strategy that loses everywhere else, so a strategy has to pass every check below, at
// every holding period, before it is called steady.
import { closeState, nextTradingDay } from "./server/alerts/krx-calendar.mjs";
import { aboveAverage, followAccount, followHistory, followList } from "./follow-account.js";
import { marketStatusKey } from "./market-integrity.js";
import { rowFlags } from "./simulation-integrity-service.js";
import { enabledStrategies } from "./strategy-oos-registry.js";

export const SCOREBOARD_HOLDS = [5, 10, 20];
export const SCOREBOARD_MAIN_HOLD = 10;
export const SCOREBOARD_RULES = Object.freeze({
  minDays: 30,
  minStocks: 30,
  minDaysAheadPct: 55,
  withoutBestStocks: 3,
  minAccountTrades: 30
});

// Recorded to compare against, never meant to be bought (see the registry).
const NOT_A_BUY_RULE = new Set(["FLAG_C", "FLAG_I", "DRAWDOWN_60_PLUS", "LEADER_AB_AND_DRAWDOWN_40_PLUS"]);
const SAME_PICKS = 0.7;
const ABOUT_AS_GOOD_PCT = 0.25;
const TOP_LIMIT = 4;
const PICKS_PER_MARKET = 10;

// The rule the one-year review came out for: follow the leader list, but only in a market
// whose index closed above its average of this many days (public/year-review.json).
export const TREND_DAYS = 120;

const GROUPS = ["core", "strong", "actual"];

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const round = (value) => (value === null ? null : Number(value.toFixed(3)));
const finite = (value) => value !== null && value !== undefined && Number.isFinite(Number(value));
const keyOf = (row) => marketStatusKey(row.signalDate, row.market, row.code);
const netOf = (row, hold) => (finite(row.outcomes?.[hold]?.netReturnPct) ? Number(row.outcomes[hold].netReturnPct) : null);

/** Average of every recorded stock of that day and market: what picking at random earned. */
function dayAverages(records) {
  const groups = new Map();
  for (const row of records) {
    for (const hold of SCOREBOARD_HOLDS) {
      const net = netOf(row, hold);
      if (net === null) continue;
      const key = `${row.signalDate}|${row.market}|${hold}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(net);
    }
  }
  return new Map([...groups].map(([key, values]) => [key, mean(values)]));
}

/** One line per signal date, so a day with 40 picks weighs as much as a day with two. */
export function measure(rows, hold, averages) {
  const days = new Map();
  for (const row of rows) {
    const net = netOf(row, hold);
    if (net === null) continue;
    if (!days.has(row.signalDate)) days.set(row.signalDate, []);
    days.get(row.signalDate).push({ code: row.code, name: row.name, net, gap: net - averages.get(`${row.signalDate}|${row.market}|${hold}`) });
  }
  const dates = [...days.keys()].sort();
  if (!dates.length) return { days: 0, trades: 0, stocks: 0, passed: false, checks: {} };

  const share = new Map();
  for (const date of dates) {
    const picks = days.get(date);
    for (const { code, name, gap } of picks) {
      const item = share.get(code) ?? { code, name, gap: 0 };
      item.gap += gap / picks.length;
      share.set(code, item);
    }
  }
  const best = [...share.values()].sort((a, b) => b.gap - a.gap || a.code.localeCompare(b.code));
  const daily = (skip = new Set()) => dates
    .map((date) => days.get(date).filter(({ code }) => !skip.has(code)))
    .filter((picks) => picks.length)
    .map((picks) => mean(picks.map(({ gap }) => gap)));
  const without = (count) => mean(daily(new Set(best.slice(0, count).map(({ code }) => code))));

  const gaps = daily();
  const half = Math.floor(gaps.length / 2);
  const firstHalf = mean(gaps.slice(0, half));
  const secondHalf = mean(gaps.slice(half));
  const gapPct = mean(gaps);
  const daysAhead = gaps.filter((gap) => gap > 0).length;
  const withoutBest = without(SCOREBOARD_RULES.withoutBestStocks);
  const checks = {
    enough: dates.length >= SCOREBOARD_RULES.minDays && share.size >= SCOREBOARD_RULES.minStocks,
    ahead: gapPct > 0,
    bothHalves: firstHalf > 0 && secondHalf > 0,
    often: (daysAhead / dates.length) * 100 >= SCOREBOARD_RULES.minDaysAheadPct,
    broad: withoutBest !== null && withoutBest > 0
  };
  return {
    days: dates.length,
    trades: [...days.values()].reduce((sum, picks) => sum + picks.length, 0),
    stocks: share.size,
    netPct: round(mean(dates.map((date) => mean(days.get(date).map(({ net }) => net))))),
    gapPct: round(gapPct),
    daysAhead,
    firstHalfPct: round(firstHalf),
    secondHalfPct: round(secondHalf),
    withoutBestPct: round(withoutBest),
    bestStock: { code: best[0].code, name: best[0].name, withoutPct: round(without(1)) },
    checks,
    passed: Object.values(checks).every(Boolean)
  };
}

function overlap(a, b) {
  let shared = 0;
  for (const key of a) if (b.has(key)) shared += 1;
  return shared / (a.size + b.size - shared || 1);
}

function strategyRows(selections, index) {
  const rows = new Map();
  for (const { strategyId, signalDate, market, members } of selections) {
    if (!rows.has(strategyId)) rows.set(strategyId, []);
    for (const { code } of members ?? []) {
      const row = index.get(marketStatusKey(signalDate, market, code));
      if (row) rows.get(strategyId).push(row);
    }
  }
  return rows;
}

const holdsOf = (rows, averages) => Object.fromEntries(SCOREBOARD_HOLDS.map((hold) => [hold, measure(rows, hold, averages)]));
const main = (entry) => entry.holds[SCOREBOARD_MAIN_HOLD];
const passes = (entry) => SCOREBOARD_HOLDS.filter((hold) => entry.holds[hold].passed).length;
// What is left without the luckiest stocks, over all holding periods.
const solid = (entry) => mean(SCOREBOARD_HOLDS.map((hold) => entry.holds[hold].withoutBestPct ?? -Infinity));

// Of 상위 3, 5, 10 and 20 of one ranking, the shortest list that does about as well:
// easier to act on, and the answer does not flip between two lengths from day to day.
function shortestAsGood(entry, entries) {
  if (entry.type !== "ranking") return entry;
  return entries
    .filter((other) => other.type === "ranking" && other.subGroup === entry.subGroup
      && other.passedHolds === entry.passedHolds && solid(other) >= solid(entry) - ABOUT_AS_GOOD_PCT)
    .sort((a, b) => a.topN - b.topN)[0];
}

function rankSteady(entries) {
  const kept = [];
  const sorted = entries
    .filter((entry) => entry.passedHolds > 0)
    .sort((a, b) => b.passedHolds - a.passedHolds || solid(b) - solid(a) || a.id.localeCompare(b.id))
    .map((entry, position, all) => shortestAsGood(entry, all));
  for (const entry of sorted) {
    // 상위 10 next to 상위 20 of one ranking, or two names for one list, is one finding.
    const twin = kept.some((other) => (entry.type === "ranking" && other.type === "ranking" && entry.subGroup === other.subGroup)
      || overlap(entry.keys, other.keys) >= SAME_PICKS);
    if (!twin) kept.push(entry);
    if (kept.length === TOP_LIMIT) break;
  }
  return kept;
}

/** Highest average that does not survive without its single best stock. */
function findLucky(entries) {
  return entries
    .filter((entry) => main(entry).days >= SCOREBOARD_RULES.minDays && main(entry).gapPct > 0 && !main(entry).checks.broad
      && main(entry).bestStock.withoutPct !== null && main(entry).bestStock.withoutPct <= 0)
    .sort((a, b) => main(b).gapPct - main(a).gapPct || a.id.localeCompare(b.id))[0] ?? null;
}

function latestPicks(strategyId, selections, index) {
  const signalDate = selections.reduce((latest, row) => (row.signalDate > latest ? row.signalDate : latest), "");
  const picks = selections
    .filter((row) => row.strategyId === strategyId && row.signalDate === signalDate)
    .flatMap(({ market, members }) => (members ?? []).map(({ code, name, rank }) => {
      const row = index.get(marketStatusKey(signalDate, market, code));
      return { market, code, name: row?.name ?? name, rank: rank ?? null, price: row?.signalPrice ?? null };
    }))
    .sort((a, b) => b.market.localeCompare(a.market) || (a.rank ?? Infinity) - (b.rank ?? Infinity));
  const seen = {};
  const rows = picks.filter(({ market }) => (seen[market] = (seen[market] ?? 0) + 1) <= PICKS_PER_MARKET);
  return { signalDate: signalDate || null, count: picks.length, ranked: picks.every(({ rank }) => rank !== null), rows };
}

/**
 * What the best rule of the one-year review does next: at the open of `orderDate`, and on
 * `decisionDate`, when the list is read again after the close (`buyDate` is the open after it).
 */
export function followPlan(history, follow, trend, openDays) {
  if (!follow) return null;
  const dashed = (date) => String(date).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const { valuedDate } = follow;
  const last = dashed(history.lastSession);
  const left = history.sessionsLeft;
  const next = (date, count = 1) => nextTradingDay(date, count, openDays);
  // The session of the switch when it is not recorded yet is the deciding one itself.
  const decisionDate = left > 0 ? next(last, left) : last > valuedDate ? last : next(last);
  return {
    basis: valuedDate,
    // Without the index close of that day the orders would be made from the day before, and
    // without the opens of a recorded day its trades are missing and its lists are passed over.
    ready: !history.opensMissing && ["KOSPI", "KOSDAQ"].every((market) => trend[market] && dashed(trend[market].date) >= valuedDate),
    orderDate: next(valuedDate),
    decisionDate,
    buyDate: next(decisionDate),
    switchDays: follow.switchDays,
    markets: Object.fromEntries(["KOSPI", "KOSDAQ"].map((market) => [market, {
      above: follow.above[market],
      gapPct: dashed(trend[market]?.date) === valuedDate ? trend[market].gapPct : null,
      held: follow.rest.holding[market],
      order: follow.rest.orders[market],
      stocks: planStocks(history, follow, market)
    }]))
  };
}

/** The names behind an order: { sell, buy, keep }. The list of the switch day is fixed until the next. */
function planStocks(history, follow, market) {
  const order = follow.rest.orders[market];
  const names = (codes) => codes.map((code) => history.names?.[`${market}|${code}`] ?? code);
  const held = follow.rest.held[market];
  const codes = held.map(({ code }) => code);
  if (order === "SELL") return { sell: names(codes), buy: [], keep: [] };
  if (order === "KEEP") return { sell: names(held.filter(({ leaving }) => leaving).map(({ code }) => code)), buy: [], keep: names(held.filter(({ leaving }) => !leaving).map(({ code }) => code)) };
  if (order === "NONE") return { sell: [], buy: [], keep: [] };
  const list = history.switches.at(-1).lists[market];
  return {
    sell: names(codes.filter((code) => !list.includes(code))),
    buy: names(list.filter((code) => !codes.includes(code))),
    keep: names(list.filter((code) => codes.includes(code)))
  };
}

/** Index levels change all day and live in their own small file, so they join on the way out. */
export function withMarketMoves({ followHistory: history, ...board }, indexData, openDays) {
  // Accounts are valued with the latest prices, which can be a session past the last signal.
  const moves = (startDate) => marketMoves(indexData, startDate, board.period.valuedDate);
  const trend = marketTrend(indexData);
  const follow = followAccount(history, settledIndex(indexData), TREND_DAYS);
  return {
    ...board,
    trend,
    follow,
    plan: followPlan(history, follow, trend, openDays),
    period: { ...board.period, marketPct: moves(board.period.firstDate) },
    bestAccounts: board.bestAccounts && { ...board.bestAccounts, marketPct: moves(board.bestAccounts.startDate) },
    accounts: { ...board.accounts, marketPct: moves(board.accounts.startDate) }
  };
}

// The file also takes the unfinished bar of the day. It is a close only if it was fetched
// after one: 15:40 in Seoul is 06:40 UTC.
export function settledIndex(indexData) {
  const at = closeState(indexData?.updatedAt ?? null); // undefined would mean now
  if (!at || at.final) return indexData;
  const today = at.date.replaceAll("-", "");
  return { ...indexData, markets: Object.fromEntries(Object.entries(indexData.markets ?? {}).map(([market, rows]) => [market, rows.filter(({ date }) => date !== today)])) };
}

/** Where each index closed against its average; null while there are too few closes. */
export function marketTrend(indexData, days = TREND_DAYS) {
  return Object.fromEntries(["KOSPI", "KOSDAQ"].map((market) => {
    const all = (settledIndex(indexData)?.markets?.[market] ?? []).filter((row) => Number(row.close) > 0);
    const rows = all.slice(-days);
    if (rows.length < days) return [market, null];
    const average = mean(rows.map((row) => Number(row.close)));
    const states = [...aboveAverage(all, days).values()];
    const { date, close } = rows.at(-1);
    return [market, { date, close: Number(close), average: round(average), gapPct: round((Number(close) / average - 1) * 100), above: Number(close) > average, changed: states.length > 1 && states.at(-1) !== states.at(-2) }];
  }));
}

function marketMoves(indexData, from, to) {
  const compact = (date) => String(date ?? "").replaceAll("-", "");
  return Object.fromEntries(["KOSPI", "KOSDAQ"].map((market) => {
    const rows = (indexData?.markets?.[market] ?? []).filter((row) => row.date >= compact(from) && row.date <= compact(to) && Number(row.close) > 0);
    return [market, rows.length > 1 ? round((Number(rows.at(-1).close) / Number(rows[0].close) - 1) * 100) : null];
  }));
}

function accountRow(account) {
  const { summary } = account;
  return {
    returnPct: summary.comparableReturnPct ?? summary.totalReturnPct,
    trades: summary.closedTrades,
    winRatePct: summary.winRatePct,
    maxDrawdownPct: summary.maxDrawdownPct
  };
}

function accountTable(arena) {
  const accounts = arena?.comparisonAccounts ?? [];
  const twins = new Map(accounts.filter((account) => account.exitVariant !== "fixed3d").map((account) => [account.baseId, account]));
  const rows = accounts.filter((account) => account.exitVariant === "fixed3d").map((account) => ({
    id: account.id,
    label: account.label,
    ...accountRow(account),
    stopTakePct: twins.has(account.id) ? accountRow(twins.get(account.id)).returnPct : null,
    enough: account.summary.closedTrades >= SCOREBOARD_RULES.minAccountTrades
  }));
  return {
    startDate: arena?.arenaPolicy?.startSignalDate ?? null,
    initialCapital: arena?.arenaPolicy?.initialCapitalPerAccount ?? null,
    holdDays: arena?.arenaPolicy?.holdTradingDays ?? null,
    stopLossPct: arena?.arenaPolicy?.stopTakeExperiment?.stopLossPct ?? null,
    takeProfitPct: arena?.arenaPolicy?.stopTakeExperiment?.takeProfitPct ?? null,
    rows: rows.sort((a, b) => Number(b.enough) - Number(a.enough) || b.returnPct - a.returnPct)
  };
}

function labAccounts(lab, strategyId) {
  const account = lab?.leaderboard?.find(({ id }) => id === strategyId);
  if (!account) return null;
  return {
    startDate: lab.startSignalDate,
    holds: Object.fromEntries(Object.entries(account.holds).map(([hold, summary]) => [hold, {
      returnPct: summary.comparableReturnPct, trades: summary.closedTrades, maxDrawdownPct: summary.maxDrawdownPct
    }]))
  };
}

export function buildStrategyScoreboard({
  records = [], selections = [], sessions = [], halted = new Set(), arena = null, lab = null,
  registry = enabledStrategies(), generatedAt = new Date().toISOString()
} = {}) {
  const usable = records.filter((row) => !halted.has(keyOf(row)));
  const index = new Map(usable.map((row) => [keyOf(row), row]));
  const averages = dayAverages(usable);
  const rowsByStrategy = strategyRows(selections, index);

  const entries = registry.filter(({ id }) => !NOT_A_BUY_RULE.has(id)).map((strategy) => {
    const rows = rowsByStrategy.get(strategy.id) ?? [];
    const holds = holdsOf(rows, averages);
    return {
      id: strategy.id, name: strategy.displayName, type: strategy.type, group: strategy.group, subGroup: strategy.subGroup, topN: strategy.topN,
      keys: new Set(rows.map(keyOf)), holds, passedHolds: passes({ holds })
    };
  });
  const publish = ({ id, name, holds, passedHolds }) => ({ id, name, holds, passedHolds });

  const steady = rankSteady(entries);
  const lucky = findLucky(entries);
  const flagged = rowFlags(usable, selections);
  const dates = [...new Set(usable.map((row) => row.signalDate))].sort();
  const lastDate = dates.at(-1) ?? null;
  const valuedDate = usable.reduce((latest, row) => {
    const date = String(row.live?.lastEvaluatedDate ?? "").replaceAll("-", "");
    return date > latest ? date : latest;
  }, (lastDate ?? "").replaceAll("-", ""));
  const best = steady[0] ?? null;

  return {
    schemaVersion: "strategy-scoreboard-v1",
    generatedAt,
    period: { firstDate: dates[0] ?? null, lastDate, valuedDate: valuedDate || null, days: dates.length },
    rules: { ...SCOREBOARD_RULES, holds: SCOREBOARD_HOLDS, mainHold: SCOREBOARD_MAIN_HOLD },
    compared: entries.length,
    steadyCount: entries.filter((entry) => entry.passedHolds === SCOREBOARD_HOLDS.length).length,
    haltedRecords: halted.size,
    steady: steady.map(publish),
    lucky: lucky && publish(lucky),
    groups: GROUPS.map((id) => ({ id, holds: holdsOf(flagged.filter((row) => row[id]), averages) })),
    picks: best && latestPicks(best.id, selections, index),
    followed: lastDate && {
      signalDate: lastDate,
      rows: ["KOSPI", "KOSDAQ"].flatMap((market) => followList(usable.filter((row) => row.signalDate === lastDate), market)
        .map((row) => ({ market, code: row.code, name: row.name, rank: row.factors.leaderRank, price: row.signalPrice ?? null })))
    },
    followHistory: followHistory(usable, sessions),
    bestAccounts: best && labAccounts(lab, best.id),
    accounts: accountTable(arena)
  };
}

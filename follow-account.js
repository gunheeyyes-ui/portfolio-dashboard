// What following the leader list has come to since the radar started recording: the rule of
// the one-year review (public/year-review.json, research/year-review) run forward on
// recorded prices only. Money is split in half between the markets; about every
// FOLLOW_SWITCH_DAYS sessions the list is read again after the close and traded at the next
// open. The resting variant also sells a market the morning after its index closes below
// its average, and comes back only on a switch day.
//
// Two steps, because the records are large and change once a day while index levels change
// all day: followHistory() keeps the few prices the account needs, followAccount() runs it.
export const FOLLOW_SWITCH_DAYS = 10;
export const FOLLOW_COST = Object.freeze({ buy: 0.00115, sell: 0.00315 });
export const FOLLOW_TOP = 10;
const MARKETS = ["KOSPI", "KOSDAQ"];
// As in the review: a little cash for the costs, and small drifts in weight are left alone.
const INVESTED = 0.997;
const LEAVE_DRIFT = 0.15;

const positive = (value) => (Number(value) > 0 ? Number(value) : null);
const compact = (date) => String(date ?? "").replaceAll("-", "");
const round = (value) => Number(value.toFixed(3));

/**
 * The followed list of one day: the highest leader ranks among the 100 largest companies of
 * each market. Stocks that are only in the screener for their turnover are left out; in the
 * year review they made the list worse in every year. A record of such a stock has no rs20,
 * because relative strength is measured inside the 100 largest only. Stocks that shot up in a
 * few sessions are passed over (public/lib/overheat.js); records from before 2027 do not
 * say so and are taken as they are.
 */
export function followList(rows, market) {
  return rows.filter((row) => row.market === market && Number(row.factors?.leaderRank) > 0 && row.factors.rs20 !== null && row.factors.rs20 !== undefined && row.factors.overheated !== true)
    .sort((a, b) => a.factors.leaderRank - b.factors.leaderRank || a.code.localeCompare(b.code))
    .slice(0, FOLLOW_TOP);
}

// Outside the 30% daily limit the price did not move, its basis did (a bonus issue or a
// split). Even further out it is taken as real: a stock being wound up trades without limit.
const outside = (ratio, sessions = 1) => ratio < 0.69 ** sessions || ratio > 1.31 ** sessions;
function basisChange(before, after, sessions = 1) {
  const ratio = after / before;
  return outside(ratio, sessions) && ratio > 0.09 && ratio < 11 ? 1 / ratio : 1;
}

/**
 * The prices of one stock from days[from] to days[to], and on until it trades again when it
 * is halted there, on the basis of its first price, as [close, open, note]. `open` is the
 * next session's opening price. A stock that fell out of the screener has no record any more,
 * but its earlier records are still evaluated for 20 sessions: those prices stand in, and the
 * note says OLD when even they are from before.
 */
const EVALUATED_DAYS = 21;
const OPENS_CHECKED_DAYS = 5;
const OLD = 1;
const HALTED = 2;
const short = (value) => (value ? Number(value.toPrecision(6)) : null);
function priceRow(stockRows, days, from, to, position) {
  const byDate = new Map(stockRows.map((row) => [row.signalDate, row]));
  const known = [];
  const learn = (date, price) => { if (date && price > 0) known.push({ date: compact(date), price }); };
  const latest = (date) => known.reduce((best, point) => (point.date <= date && (!best || point.date > best.date) ? point : best), null);
  // Records from before a split go on being evaluated on their own basis. Two evaluations of
  // the same close settle even a small bonus issue that no daily limit gives away. (Not the
  // signal price: on some days it was taken before the close and is several percent off.)
  const onOldBasis = (close, date, now) => {
    const seen = known.find((point) => point.date === compact(date));
    return seen && Math.abs((close * now) / seen.price - 1) > 0.08 ? seen.price / close : now;
  };
  // What a close has to be multiplied by. The limit is counted from the close before, not
  // from the morning's open: 98 to 130 is an ordinary day after a close of 100.
  const closeFactor = (raw, today, beforeOpen, afterOpen) => {
    const seen = latest(today);
    if (!seen) return afterOpen;
    const sessions = position.get(today) - (position.get(seen.date) ?? position.get(today) - 1);
    if (sessions === 0) return outside((raw * afterOpen) / seen.price) ? seen.price / raw : afterOpen;
    const fits = [beforeOpen, afterOpen].find((factor) => !outside((raw * factor) / seen.price, sessions));
    return fits ?? beforeOpen * basisChange(seen.price, raw * beforeOpen, sessions);
  };
  let beforeOpen = 1;
  let factor = 1;
  const line = [];
  for (let day = from; day < days.length && (day <= to || line.at(-1)[2] === HALTED); day += 1) {
    const row = byDate.get(days[day]);
    const today = compact(days[day]);
    if (!row) {
      const close = latest(today);
      // The morning after: the first evaluated price from then on, if there is one soon.
      const next = days[day + 1] ? latest(compact(days[day + 1])) : close;
      line.push([short(close?.price), short(next?.price), close?.date === today ? 0 : OLD]);
      continue;
    }
    const raw = positive(row.signalPrice);
    if (raw) factor = closeFactor(raw, today, beforeOpen, factor);
    beforeOpen = factor;
    const price = raw && raw * factor;
    let open = positive(row.entryOpen);
    // A halted stock can be recorded with its last price standing still.
    const first = row.entryDayOutcome;
    const still = open === raw && first?.mfePct === 0 && first?.maePct === 0;
    if (open) {
      if (price) factor *= basisChange(price, open * factor);
      if (Number.isFinite(first?.grossReturnPct)) factor = onOldBasis(open * (1 + first.grossReturnPct / 100), first.targetTradingDate, factor);
      open *= factor;
      // Evaluated returns are measured on one basis from this open on, later splits included.
      const evaluated = (date, grossPct) => { if (Number.isFinite(grossPct)) learn(date, open * (1 + grossPct / 100)); };
      for (const outcome of [first, ...Object.values(row.outcomes ?? {})]) evaluated(outcome?.targetTradingDate, outcome?.grossReturnPct);
      evaluated(row.live?.lastEvaluatedDate, row.live?.currentGrossReturnPct);
    }
    learn(today, price);
    if (still) open = null;
    line.push([short(price), short(open), !open && day < days.length - 1 ? HALTED : 0]);
  }
  return line;
}

/**
 * Recorded days, the switch days with their lists, and the prices of the listed stocks.
 * `sessions` are the index dates: records can miss days, and ten sessions are ten sessions.
 * A day without a usable list (no ranks recorded, nothing tradable) is no switch day.
 */
export function followHistory(records = [], sessions = [], switchDays = FOLLOW_SWITCH_DAYS) {
  const byDay = new Map();
  for (const row of records) {
    if (!byDay.has(row.signalDate)) byDay.set(row.signalDate, []);
    byDay.get(row.signalDate).push(row);
  }
  const days = [...byDay.keys()].sort();
  const calendar = [...new Set([...days.map(compact), ...sessions.map(compact)])].filter((date) => days.length && date >= compact(days[0])).sort();
  const position = new Map(calendar.map((date, index) => [date, index]));

  const switches = [];
  days.forEach((date, day) => {
    const last = switches.at(-1);
    if (last && position.get(compact(date)) - position.get(compact(days[last.day])) < switchDays) return;
    const lists = MARKETS.map((market) => followList(byDay.get(date), market));
    const usable = (list) => list.length && (day === days.length - 1 || list.some((row) => positive(row.entryOpen)));
    if (lists.every(usable)) switches.push({ day, lists: Object.fromEntries(MARKETS.map((market, index) => [market, lists[index].map(({ code }) => code)])) });
  });

  // The opens of a day are written by the evaluation of the next evening, which can fail.
  const opensMissing = days.slice(-1 - OPENS_CHECKED_DAYS, -1).some((date) => MARKETS.some((market) => {
    const list = followList(byDay.get(date), market);
    return list.length > 0 && !list.some((row) => positive(row.entryOpen));
  }));

  // Prices from the first day a stock is listed until the switch that drops it.
  const range = new Map();
  switches.forEach(({ day, lists }, index) => MARKETS.forEach((market) => lists[market].forEach((code) => {
    const key = `${market}|${code}`;
    range.set(key, { from: range.get(key)?.from ?? day, to: switches[index + 1]?.day ?? days.length - 1 });
  })));
  const rows = new Map([...range.keys()].map((key) => [key, []]));
  const names = {};
  for (const row of records) {
    const key = `${row.market}|${row.code}`;
    if (!rows.has(key)) continue;
    rows.get(key).push(row);
    if (row.name) names[key] = row.name;
  }
  // Begun a little earlier, because older records can hold the newest price of a stock.
  const prices = Object.fromEntries([...range].map(([key, { from, to }]) => {
    const begin = Math.max(0, from - EVALUATED_DAYS);
    return [key, { from, line: priceRow(rows.get(key).filter((row) => row.signalDate >= days[begin]), days, begin, to, position).slice(from - begin) }];
  }));
  const lastSwitch = switches.at(-1);
  const at = (item) => position.get(compact(days[item.day]));
  return {
    days, switches, prices, names, opensMissing,
    lastSession: calendar.at(-1) ?? null,
    sessions: lastSwitch ? calendar.length - at(switches[0]) : 0,
    // Zero or less: the session is here, its list is not recorded yet.
    sessionsLeft: lastSwitch ? switchDays - (calendar.length - 1 - at(lastSwitch)) : null,
    daysToSwitch: lastSwitch ? Math.max(1, switchDays - (calendar.length - 1 - at(lastSwitch))) : null
  };
}

/** For every index session: did it close above its own average of `days` closes? */
export function aboveAverage(bars = [], days) {
  const states = new Map();
  let sum = 0;
  bars.forEach(({ date, close }, index) => {
    sum += Number(close) - (index >= days ? Number(bars[index - days].close) : 0);
    if (index >= days - 1) states.set(date, Number(close) > sum / days);
  });
  return states;
}

const drawdown = (values) => {
  let top = values[0];
  let worst = 0;
  for (const value of values) { top = Math.max(top, value); worst = Math.min(worst, value / top - 1); }
  return worst * 100;
};

// `mayBuy(market, day)` is asked on switch days, `mustSell(market, day)` on the others.
function runAccount({ days, switches, prices }, mayBuy, mustSell) {
  const quote = (market, code, day) => {
    const stock = prices[`${market}|${code}`];
    const [close = null, open = null, note = OLD] = stock?.line[day - stock.from] ?? [];
    return { close, open, note };
  };
  const halves = Object.fromEntries(MARKETS.map((market) => [market, { cash: 0.5, held: new Map(), leaving: false }]));
  const switchOn = new Map(switches.map((item) => [item.day, item.lists]));
  const openOf = (market, code, day, item) => quote(market, code, day).open ?? item.last;
  const worth = (market, price) => halves[market].cash + [...halves[market].held].reduce((sum, [code, item]) => sum + item.shares * price(code, item), 0);
  const equity = [];
  let bought = false;

  for (let day = switches[0].day; day < days.length; day += 1) {
    for (const market of MARKETS) for (const [code, item] of halves[market].held) item.last = quote(market, code, day).close ?? item.last;
    equity.push(MARKETS.reduce((sum, market) => sum + worth(market, (_, item) => item.last), 0));
    if (day === days.length - 1) break; // Its orders are filled at an open nobody has seen yet.

    const sell = (market, code, item) => {
      halves[market].cash += item.shares * openOf(market, code, day, item) * (1 - FOLLOW_COST.sell);
      halves[market].held.delete(code);
    };
    const halted = (market, code) => quote(market, code, day).note === HALTED;
    const lists = switchOn.get(day);
    if (!lists) {
      for (const market of MARKETS) {
        if (halves[market].held.size && mustSell(market, day)) halves[market].leaving = true;
        // A stock that was halted when it should have been sold goes at its first open.
        for (const [code, item] of [...halves[market].held]) if ((halves[market].leaving || item.leaving) && !halted(market, code)) sell(market, code, item);
      }
      continue;
    }
    const atOpen = Object.fromEntries(MARKETS.map((market) => [market, worth(market, (code, item) => openOf(market, code, day, item))]));
    const half = (atOpen.KOSPI + atOpen.KOSDAQ) / 2;
    const buys = [];
    for (const market of MARKETS) {
      const side = halves[market];
      side.cash += half - atOpen[market];
      const wanted = mayBuy(market, day) ? lists[market] : [];
      side.leaving = !wanted.length;
      for (const [code, item] of [...side.held]) {
        item.leaving = !wanted.includes(code);
        if (item.leaving && !halted(market, code)) sell(market, code, item);
      }
      const stuck = [...side.held].filter(([code]) => halted(market, code));
      const targets = wanted.filter((code) => !halted(market, code) && quote(market, code, day).open);
      const each = targets.length ? ((half - stuck.reduce((sum, [, item]) => sum + item.shares * item.last, 0)) * INVESTED) / targets.length : 0;
      for (const code of targets) {
        const { open } = quote(market, code, day);
        const item = side.held.get(code);
        const change = each - (item?.shares ?? 0) * open;
        if (item && Math.abs(change) < LEAVE_DRIFT * each) continue;
        if (change > 0) buys.push({ side, code, open, change });
        else {
          side.cash -= change * (1 - FOLLOW_COST.sell);
          item.shares = each / open;
        }
      }
    }
    // Buying comes last and never with more than the account has: weights left alone above can
    // tie up part of it.
    const cost = buys.reduce((sum, { change }) => sum + change, 0) * (1 + FOLLOW_COST.buy);
    const share = cost ? Math.max(0, Math.min(1, (halves.KOSPI.cash + halves.KOSDAQ.cash) / cost)) : 0;
    for (const { side, code, open, change } of buys) {
      side.cash -= change * share * (1 + FOLLOW_COST.buy);
      side.held.set(code, { shares: (side.held.get(code)?.shares ?? 0) + (change * share) / open, last: open, leaving: false });
      bought ||= share > 0;
    }
  }

  const lastDay = days.length - 1;
  const order = (market) => {
    const { held, leaving } = halves[market];
    if (switchOn.has(lastDay)) return mayBuy(market, lastDay) ? (held.size ? "SWITCH" : "BUY") : held.size ? "SELL" : "NONE";
    if (!held.size) return "NONE";
    return leaving || mustSell(market, lastDay) ? "SELL" : "KEEP";
  };
  const oldPrices = MARKETS.reduce((count, market) => count + [...halves[market].held.keys()].filter((code) => quote(market, code, lastDay).note === OLD).length, 0);
  return {
    returnPct: round((equity.at(-1) - 1) * 100),
    maxDrawdownPct: round(drawdown(equity)),
    bought,
    oldPrices,
    // What the rule does at the next open.
    orders: Object.fromEntries(MARKETS.map((market) => [market, order(market)])),
    holding: Object.fromEntries(MARKETS.map((market) => [market, halves[market].held.size > 0])),
    // `leaving`: could not be traded on the day it should have been sold.
    held: Object.fromEntries(MARKETS.map((market) => [market, [...halves[market].held].map(([code, { leaving }]) => ({ code, leaving: Boolean(leaving) }))]))
  };
}

/** Null until the first switch day has an index average to be judged by. */
export function followAccount(history, indexData, trendDays) {
  const { days = [], switches = [], sessions, daysToSwitch } = history ?? {};
  if (!switches.length || days.length - switches[0].day < 2) return null;
  const bars = (market) => indexData?.markets?.[market] ?? [];
  const states = Object.fromEntries(MARKETS.map((market) => [market, [...aboveAverage(bars(market), trendDays)]]));
  // The latest index close known on that day; a bar can be missing for one of them.
  const stateOn = (market, day) => states[market].findLast(([date]) => date <= compact(days[day]))?.[1];
  // Any close below since the last recorded day counts: records can miss sessions.
  const fellSince = (market, day) => states[market].some(([date, above]) => !above && date > compact(days[day - 1]) && date <= compact(days[day]));
  const start = switches[0].day;
  if (MARKETS.some((market) => stateOn(market, start) === undefined)) return null;

  const indexMove = (market) => {
    const values = bars(market).filter(({ date }) => date >= compact(days[start]) && date <= compact(days.at(-1))).map(({ close }) => Number(close));
    return values.length < 2 ? null : { returnPct: round((values.at(-1) / values[0] - 1) * 100), maxDrawdownPct: round(drawdown(values)) };
  };
  return {
    startDate: days[start],
    valuedDate: days.at(-1),
    recordedDays: days.length - start,
    sessions,
    switchDays: FOLLOW_SWITCH_DAYS,
    daysToSwitch,
    above: Object.fromEntries(MARKETS.map((market) => [market, stateOn(market, days.length - 1)])),
    rest: runAccount(history, stateOn, fellSince),
    always: runAccount(history, () => true, () => false),
    index: { KOSPI: indexMove("KOSPI"), KOSDAQ: indexMove("KOSDAQ") }
  };
}

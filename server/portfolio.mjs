// Account holdings, revaluation and the portfolio snapshot.
import { buildIndicators, buildPortfolioSummary, classifyHolding, toNumber } from "../signals.js";
import { FREE_FLOAT_RATES, KIS_QUOTE_MARKET, hasKisAccountConfig, kisAccountConfig } from "./config.mjs";
import { portfolio } from "./holdings.mjs";
import { kisGetWithHeaders } from "./kis-client.mjs";
import {
  fetchExecution,
  fetchHistory,
  fetchInvestorDailyStreak,
  fetchInvestorTrend,
  fetchJudalStreaks,
  fetchProgramTrade,
  fetchQuote,
  fetchQuoteWithKrxFallback
} from "./market-data.mjs";
import { cacheGet, cacheSet, clearLiveSnapshotCache } from "./ttl-cache.mjs";
import { mapLimit, withRetry } from "./util.mjs";

export const portfolioItemCount = portfolio.length;

// Newer ETFs have letters in the code (0000A0).
const STOCK_CODE = /^[0-9A-Z]{6}$/;

export async function fetchAccountHoldings(force = false) {
  const cached = cacheGet("account-holdings", 1000 * 20);
  if (cached && !force) return cached;
  const account = kisAccountConfig();
  if (!hasKisAccountConfig()) throw new Error("KIS account number is not configured");

  const holdingsByCode = new Map();
  const seenPageKeys = new Set();
  let accountSummary = null;
  let fk = "";
  let nk = "";
  let trCont = "";

  for (let page = 0; page < 8; page += 1) {
    const { data, headers } = await kisGetWithHeaders(
      "/uapi/domestic-stock/v1/trading/inquire-balance",
      {
        CANO: account.cano,
        ACNT_PRDT_CD: account.product,
        AFHR_FLPR_YN: "N",
        OFL_YN: "",
        INQR_DVSN: "02",
        UNPR_DVSN: "01",
        FUND_STTL_ICLD_YN: "N",
        FNCG_AMT_AUTO_RDPT_YN: "N",
        PRCS_DVSN: "01",
        CTX_AREA_FK100: fk,
        CTX_AREA_NK100: nk
      },
      account.trId,
      trCont
    );
    const rows = Array.isArray(data.output1) ? data.output1 : [];
    const output2 = Array.isArray(data.output2) ? (data.output2[0] ?? {}) : (data.output2 ?? {});
    if (!accountSummary && Object.keys(output2).length) accountSummary = parseAccountSummary(output2);
    const pageKey = rows.map((row) => `${row.pdno}:${row.hldg_qty}:${row.pchs_amt}:${row.evlu_amt}`).join("|");
    if (seenPageKeys.has(pageKey)) break;
    seenPageKeys.add(pageKey);
    for (const row of rows) {
      const code = String(row.pdno ?? "").trim().toUpperCase().padStart(6, "0");
      const qty = toNumber(row.hldg_qty);
      if (!STOCK_CODE.test(code) || !qty || qty <= 0) continue;
      const accountInvested = toNumber(row.pchs_amt) ?? null;
      const avgPrice = toNumber(row.pchs_avg_pric) ?? toNumber(row.pchs_avg_pric_amt) ?? (accountInvested ? accountInvested / qty : 0);
      const currentPrice = toNumber(row.prpr) ?? toNumber(row.now_pric) ?? avgPrice;
      const accountValue = toNumber(row.evlu_amt) ?? (currentPrice ? currentPrice * qty : null);
      const accountPnl = toNumber(row.evlu_pfls_amt) ?? (accountValue !== null && accountInvested !== null ? accountValue - accountInvested : null);
      const accountPnlPct = toNumber(row.evlu_pfls_rt);
      const changeRate = toNumber(row.fltt_rt);
      const previous = holdingsByCode.get(code);
      if (previous) {
        const mergedQty = previous.qty + qty;
        const mergedInvested = (previous.accountInvested ?? previous.avgPrice * previous.qty) + (accountInvested ?? avgPrice * qty);
        const mergedValue = (previous.accountValue ?? previous.fallbackPrice * previous.qty) + (accountValue ?? currentPrice * qty);
        const mergedPnl = (previous.accountPnl ?? previous.accountValue - previous.accountInvested) + (accountPnl ?? mergedValue - mergedInvested);
        holdingsByCode.set(code, {
          ...previous,
          qty: mergedQty,
          avgPrice: mergedQty ? mergedInvested / mergedQty : previous.avgPrice,
          accountInvested: mergedInvested,
          accountValue: mergedValue,
          accountPnl: mergedPnl,
          accountPnlPct: mergedInvested ? (mergedPnl / mergedInvested) * 100 : previous.accountPnlPct
        });
        continue;
      }

      holdingsByCode.set(code, {
        name: String(row.prdt_name ?? row.prdt_name120 ?? code).trim() || code,
        code,
        qty,
        avgPrice,
        fallbackPrice: currentPrice || avgPrice,
        accountInvested,
        accountValue,
        accountPnl,
        accountPnlPct,
        quote: {
          code,
          price: currentPrice,
          changeRate,
          source: "kis-balance"
        }
      });
    }
    const nextFk = data.ctx_area_fk100 ?? output2.ctx_area_fk100 ?? "";
    const nextNk = data.ctx_area_nk100 ?? output2.ctx_area_nk100 ?? "";
    const next = String(headers.get("tr_cont") ?? "").toUpperCase();
    if (next !== "M" || ((!nextFk && !nextNk) || (nextFk === fk && nextNk === nk))) break;
    fk = nextFk;
    nk = nextNk;
    trCont = "N";
  }

  const holdings = [...holdingsByCode.values()];
  if (!holdings.length) throw new Error("KIS account balance returned no holdings");
  return cacheSet("account-holdings", { holdings, accountSummary });
}

async function applyQuoteValuation(holdings, errors, force = false) {
  if (process.env.KIS_REPRICE_ACCOUNT === "0") return { holdings, accountSummary: null };
  const market = KIS_QUOTE_MARKET;
  const repriced = await mapLimit(holdings, 2, async (item) => {
    try {
      const quote = await withRetry(() => fetchQuote(item.code, market, force), 2);
      if (!quote?.price) return item;
      const accountInvested = item.accountInvested ?? item.avgPrice * item.qty;
      const accountValue = Math.round(quote.price * item.qty);
      const accountPnl = accountInvested !== null ? accountValue - accountInvested : item.accountPnl;
      const accountPnlPct = accountInvested ? (accountPnl / accountInvested) * 100 : item.accountPnlPct;
      return {
        ...item,
        fallbackPrice: quote.price,
        accountValue,
        accountPnl,
        accountPnlPct,
        quote: {
          ...item.quote,
          ...quote,
          source: `kis-${market.toLowerCase()}-reprice`
        }
      };
    } catch (error) {
      errors.push({ code: item.code, name: item.name, type: "reprice", market, message: error.message });
      return item;
    }
  });
  return { holdings: repriced, accountSummary: buildAccountSummaryFromHoldings(repriced) };
}

function buildAccountSummaryFromHoldings(holdings) {
  const totalValue = holdings.reduce((sum, item) => sum + (item.accountValue ?? item.fallbackPrice * item.qty), 0);
  const totalInvested = holdings.reduce((sum, item) => sum + (item.accountInvested ?? item.avgPrice * item.qty), 0);
  const totalPnl = totalValue - totalInvested;
  return {
    totalValue,
    totalInvested,
    totalPnl,
    totalPnlPct: totalInvested ? (totalPnl / totalInvested) * 100 : null,
    valuationMarket: KIS_QUOTE_MARKET,
    source: "quote-repriced"
  };
}

async function applyHoldingAnalyticsQuotes(holdings, errors, force = false) {
  const analyticsMarket = process.env.KIS_ANALYTICS_MARKET || "J";
  return mapLimit(holdings, 3, async (item) => {
    try {
      const analyticsQuote = await withRetry(() => fetchQuote(item.code, analyticsMarket, force), 2);
      const currentQuote = item.quote ?? {};
      const hasCurrentChangeRate = Number.isFinite(currentQuote.changeRate)
        && (Number.isFinite(currentQuote.prevClose) || currentQuote.changeRate !== 0);
      return {
        ...item,
        quote: {
          ...analyticsQuote,
          ...currentQuote,
          price: currentQuote.price ?? analyticsQuote.price,
          prevClose: currentQuote.prevClose ?? analyticsQuote.prevClose,
          open: currentQuote.open ?? analyticsQuote.open,
          high: currentQuote.high ?? analyticsQuote.high,
          low: currentQuote.low ?? analyticsQuote.low,
          changeRate: hasCurrentChangeRate ? currentQuote.changeRate : analyticsQuote.changeRate,
          volume: currentQuote.volume ?? analyticsQuote.volume,
          tradingValue: currentQuote.tradingValue ?? analyticsQuote.tradingValue,
          listedShares: currentQuote.listedShares ?? analyticsQuote.listedShares,
          marketCap: currentQuote.marketCap ?? analyticsQuote.marketCap,
          strength: currentQuote.strength ?? analyticsQuote.strength,
          foreignNetQty: currentQuote.foreignNetQty ?? analyticsQuote.foreignNetQty,
          programNetQty: currentQuote.programNetQty ?? analyticsQuote.programNetQty,
          source: currentQuote.source && analyticsQuote.source ? `${currentQuote.source}+${analyticsQuote.market ?? analyticsMarket}-analytics` : (currentQuote.source ?? analyticsQuote.source),
          market: currentQuote.market ?? analyticsQuote.market
        }
      };
    } catch (error) {
      errors.push({ code: item.code, name: item.name, type: "holding-analytics-quote", market: analyticsMarket, message: error.message });
      return item;
    }
  });
}

function parseAccountSummary(row = {}) {
  const totalValue = toNumber(row.evlu_amt_smtl_amt) ?? toNumber(row.scts_evlu_amt) ?? toNumber(row.tot_evlu_amt) ?? null;
  const totalInvested = toNumber(row.pchs_amt_smtl_amt) ?? null;
  const totalPnl = toNumber(row.evlu_pfls_smtl_amt) ?? null;
  const totalPnlPct = toNumber(row.evlu_pfls_rt) ?? (totalInvested && totalPnl !== null ? (totalPnl / totalInvested) * 100 : null);
  return {
    totalValue,
    totalInvested,
    totalPnl,
    totalPnlPct
  };
}

async function fetchHoldingStreaks(holdings, errors) {
  if (process.env.KIS_HOLDING_STREAKS === "0") return new Map();
  const streakMap = new Map();
  await mapLimit(holdings, 2, async (item) => {
    try {
      const price = item.quote?.price ?? item.fallbackPrice ?? item.avgPrice ?? 0;
      const streak = await withRetry(() => fetchInvestorDailyStreak(item.code, price, {}), 2);
      streakMap.set(item.code, streak);
    } catch (error) {
      errors.push({ code: item.code, name: item.name, type: "holding-streak", message: error.message });
    }
  });
  return streakMap;
}

async function fetchHoldingHistories(holdings, errors) {
  if (process.env.KIS_HOLDING_HISTORY === "0") return new Map();
  const historyMap = new Map();
  await mapLimit(holdings, 3, async (item) => {
    try {
      historyMap.set(item.code, await withRetry(() => fetchHistory(item.code), 2));
    } catch (error) {
      errors.push({ code: item.code, name: item.name, type: "holding-history", message: error.message });
    }
  });
  return historyMap;
}

function fallbackHistory(item) {
  const rows = [];
  for (let i = 90; i >= 0; i -= 1) {
    const progress = 1 - i / 90;
    const wave = Math.sin((90 - i + item.code.charCodeAt(0)) / 7) * item.fallbackPrice * 0.018;
    const close = Math.max(1, Math.round(item.avgPrice + (item.fallbackPrice - item.avgPrice) * progress + wave));
    rows.push({ date: "", close, volume: 100000 + (90 - i) * 900 });
  }
  return rows;
}

function buildMarketContext(items) {
  const changes = items.map((item) => item.quote?.changeRate).filter(Number.isFinite);
  const avgChange = changes.length ? changes.reduce((sum, value) => sum + value, 0) / changes.length : 0;
  const downCount = changes.filter((value) => value < 0).length;
  const deepDownCount = changes.filter((value) => value <= -5).length;
  const downRatio = changes.length ? downCount / changes.length : 0;
  const deepDownRatio = changes.length ? deepDownCount / changes.length : 0;
  const dayPnl = items.reduce((sum, item) => {
    const prev = item.quote?.prevClose;
    return Number.isFinite(prev) ? sum + (item.price - prev) * item.qty : sum;
  }, 0);

  let mode = "중립";
  if (avgChange <= -5 || downRatio >= 0.8 || deepDownRatio >= 0.45) mode = "패닉";
  else if (avgChange <= -3 || downRatio >= 0.65 || deepDownRatio >= 0.3) mode = "방어";
  else if (avgChange >= 2 && downRatio <= 0.35) mode = "공격";

  return {
    mode,
    avgChange,
    downCount,
    deepDownCount,
    totalCount: changes.length,
    downRatio,
    deepDownRatio,
    dayPnl
  };
}

export async function buildSnapshot(useLive, force = false) {
  const quoteMap = new Map();
  const historyMap = new Map();
  const executionMap = new Map();
  const investorMap = new Map();
  const programMap = new Map();
  const errors = [];
  let holdings = portfolio;
  let holdingsSource = "screenshot";
  let accountSummary = null;
  if (force) clearLiveSnapshotCache();
  if (useLive && hasKisAccountConfig()) {
    try {
      const accountData = await fetchAccountHoldings(force);
      holdings = accountData.holdings;
      accountSummary = accountData.accountSummary;
      holdingsSource = "kis-balance";
      const repriced = await applyQuoteValuation(holdings, errors, force);
      holdings = repriced.holdings;
      const brokerSummary = accountData.accountSummary;
      accountSummary = brokerSummary
        ? {
            ...brokerSummary,
            source: "kis-balance",
            nxtRepriced: repriced.accountSummary ?? null
          }
        : repriced.accountSummary;
    } catch (error) {
      errors.push({ type: "balance", message: error.message });
    }
  }
  const fastAccountMode = useLive && holdingsSource === "kis-balance" && process.env.KIS_ENRICH_ACCOUNT !== "1";
  const judal = useLive ? await fetchJudalStreaks() : { foreign: {}, fund: {}, source: "off" };
  if (useLive && fastAccountMode) {
    holdings = await applyHoldingAnalyticsQuotes(holdings, errors, force);
    const holdingHistories = await fetchHoldingHistories(holdings, errors);
    for (const [code, history] of holdingHistories.entries()) {
      historyMap.set(code, history);
    }
    const streakMap = await fetchHoldingStreaks(holdings, errors);
    for (const item of holdings) {
      const streak = streakMap.get(item.code) ?? {};
      investorMap.set(item.code, {
        foreignNetAmount: streak.foreignNetAmount ?? 0,
        instNetAmount: streak.instNetAmount ?? 0,
        foreignNetQty: streak.foreignNetQty ?? 0,
        instNetQty: streak.instNetQty ?? 0,
        foreignNetAmount5d: streak.foreignNetAmount5d ?? 0,
        instNetAmount5d: streak.instNetAmount5d ?? 0,
        latestInvestorDate: streak.latestInvestorDate ?? null,
        investorAmountSource: streak.investorAmountSource ?? null,
        foreignStreak: Math.max(streak.foreignStreak ?? 0, judal.foreign?.[item.code] ?? 0),
        instStreak: Math.max(streak.instStreak ?? 0, judal.fund?.[item.code] ?? 0),
        available: Boolean(streakMap.has(item.code) || judal.foreign?.[item.code] || judal.fund?.[item.code])
      });
    }
  }
  if (useLive && !fastAccountMode) {
    await mapLimit(holdings, 2, async (item) => {
      let quote = null;
      try {
        quote = await withRetry(() => fetchQuoteWithKrxFallback(item.code, force));
        quoteMap.set(item.code, quote);
      } catch (error) {
        errors.push({ code: item.code, name: item.name, type: "quote", message: error.message });
      }
      try {
        const history = await withRetry(() => fetchHistory(item.code));
        historyMap.set(item.code, history);
      } catch (error) {
        errors.push({ code: item.code, name: item.name, type: "history", message: error.message });
      }
      if (quote?.price) {
        try {
          executionMap.set(item.code, await withRetry(() => fetchExecution(item.code)));
        } catch (error) {
          errors.push({ code: item.code, name: item.name, type: "execution", message: error.message });
        }
        try {
          const investor = await withRetry(() => fetchInvestorTrend(item.code, quote.price, quote));
          const streak = await withRetry(() => fetchInvestorDailyStreak(item.code, quote.price, investor));
          investorMap.set(item.code, {
            ...investor,
            ...streak,
            foreignStreak: Math.max(streak.foreignStreak ?? 0, judal.foreign?.[item.code] ?? 0),
            instStreak: Math.max(streak.instStreak ?? 0, judal.fund?.[item.code] ?? 0)
          });
        } catch (error) {
          errors.push({ code: item.code, name: item.name, type: "investor", message: error.message });
        }
        try {
          programMap.set(item.code, await withRetry(() => fetchProgramTrade(item.code)));
        } catch (error) {
          errors.push({ code: item.code, name: item.name, type: "program", message: error.message });
        }
      }
    });
  }

  const prepared = holdings.map((item) => {
    const quote = quoteMap.get(item.code) ?? item.quote;
    const price = quote?.price ?? item.fallbackPrice;
    const history = historyMap.get(item.code) ?? fallbackHistory(item);
    const indicators = { ...buildIndicators(history), synthetic: !quote };
    return {
      ...item,
      freeFloatRate: FREE_FLOAT_RATES[item.code] ?? null,
      price,
      quote,
      execution: executionMap.get(item.code) ?? null,
      investor: investorMap.get(item.code) ?? null,
      program: programMap.get(item.code) ?? null,
      judal: {
        foreignStreak: judal.foreign?.[item.code] ?? 0,
        fundStreak: judal.fund?.[item.code] ?? 0
      },
      indicators,
      live: Boolean(quote?.price)
    };
  });
  const total = prepared.reduce((sum, item) => sum + (item.accountValue ?? item.price * item.qty), 0);
  const marketContext = buildMarketContext(prepared);
  const rows = prepared.map((holding) => classifyHolding(holding, total, marketContext)).sort((a, b) => b.priority - a.priority || b.value - a.value);
  const payload = {
    asOf: new Date().toISOString(),
    source: useLive && holdingsSource === "kis-balance" ? "kis-balance" : (useLive && errors.length < holdings.length ? "kis" : "fallback"),
    holdingsSource,
    accountSummary,
    judal: { source: judal.source, fetchedAt: judal.fetchedAt },
    errors,
    rows,
    summary: buildPortfolioSummary(rows, marketContext, accountSummary)
  };
  if (useLive && rows.some((row) => row.live && row.supply?.tradingValue)) {
    cacheSet("snapshot-live", payload);
  }
  return payload;
}

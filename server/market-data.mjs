// Per-stock quotes, candles, investor flows and candidate universes.
import path from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";

import { toNumber } from "../signals.js";
import { fetchNpayMarketCapCandidates, isPreferredShare, isStockCode } from "../market-cap-source.js";
import { DASHBOARD_CACHE_DIR, KIS_QUOTE_MARKET, USER_AGENT } from "./config.mjs";
import { kisGet, kisGetWithHeaders } from "./kis-client.mjs";
import { cacheGet, cacheSet } from "./ttl-cache.mjs";
import { hasPositiveQuoteValue, parseYmd, structuredLog, yyyymmdd } from "./util.mjs";

let backtestPriceFileIndex = null;

export async function fetchQuote(code, market = KIS_QUOTE_MARKET, force = false) {
  const marketCode = String(market || "J").toUpperCase();
  const cached = cacheGet(`quote:${marketCode}:${code}`, 1000 * 20);
  if (cached && !force) return cached;
  const data = await kisGet(
    "/uapi/domestic-stock/v1/quotations/inquire-price",
    { FID_COND_MRKT_DIV_CODE: marketCode, FID_INPUT_ISCD: code },
    "FHKST01010100"
  );
  const out = data.output ?? {};
  return cacheSet(`quote:${marketCode}:${code}`, {
    code,
    price: toNumber(out.stck_prpr),
    prevClose: toNumber(out.stck_prdy_clpr),
    open: toNumber(out.stck_oprc),
    high: toNumber(out.stck_hgpr),
    low: toNumber(out.stck_lwpr),
    changeRate: toNumber(out.prdy_ctrt),
    volume: toNumber(out.acml_vol),
    tradingValue: toNumber(out.acml_tr_pbmn),
    listedShares: toNumber(out.lstn_stcn),
    marketCap: toNumber(out.stck_prpr) && toNumber(out.lstn_stcn) ? toNumber(out.stck_prpr) * toNumber(out.lstn_stcn) : null,
    strength: toNumber(out.prdy_vrss_vol_rate),
    foreignNetQty: toNumber(out.frgn_ntby_qty),
    programNetQty: toNumber(out.pgtr_ntby_qty),
    source: "kis",
    market: marketCode
  });
}

function hasQuoteCoreData(quote) {
  return hasPositiveQuoteValue(quote?.price)
    && hasPositiveQuoteValue(quote?.tradingValue)
    && hasPositiveQuoteValue(quote?.marketCap);
}

function positiveQuoteValue(primary, fallback) {
  return hasPositiveQuoteValue(primary) ? primary : fallback;
}

function mergeQuoteSupplement(primary, fallback, preferredMarket) {
  const primaryHasPrice = hasPositiveQuoteValue(primary?.price);
  const price = positiveQuoteValue(primary?.price, fallback?.price);
  const listedShares = positiveQuoteValue(primary?.listedShares, fallback?.listedShares);
  const marketCap = positiveQuoteValue(primary?.marketCap, price && listedShares ? price * listedShares : fallback?.marketCap);
  return {
    ...fallback,
    ...primary,
    price,
    prevClose: positiveQuoteValue(primary?.prevClose, fallback?.prevClose),
    open: positiveQuoteValue(primary?.open, fallback?.open),
    high: positiveQuoteValue(primary?.high, fallback?.high),
    low: positiveQuoteValue(primary?.low, fallback?.low),
    changeRate: primaryHasPrice && Number.isFinite(primary?.changeRate) ? primary.changeRate : fallback?.changeRate,
    volume: positiveQuoteValue(primary?.volume, fallback?.volume),
    tradingValue: positiveQuoteValue(primary?.tradingValue, fallback?.tradingValue),
    listedShares,
    marketCap,
    strength: primaryHasPrice && Number.isFinite(primary?.strength) ? primary.strength : fallback?.strength,
    foreignNetQty: primaryHasPrice && Number.isFinite(primary?.foreignNetQty) ? primary.foreignNetQty : fallback?.foreignNetQty,
    programNetQty: primaryHasPrice && Number.isFinite(primary?.programNetQty) ? primary.programNetQty : fallback?.programNetQty,
    source: primaryHasPrice ? `kis-${preferredMarket.toLowerCase()}+j-supplement` : "kis-j-fallback",
    market: primaryHasPrice ? preferredMarket : "J",
    supplementedFrom: "J"
  };
}

export async function fetchQuoteWithKrxFallback(code, force = false) {
  const preferredMarket = String(KIS_QUOTE_MARKET || "J").toUpperCase();
  let preferredQuote = null;
  let preferredError = null;
  try {
    preferredQuote = await fetchQuote(code, preferredMarket, force);
  } catch (error) {
    preferredError = error;
  }

  if (preferredMarket === "J") {
    if (hasPositiveQuoteValue(preferredQuote?.price)) return preferredQuote;
    throw preferredError ?? new Error(`${code} KRX 시세 응답이 비어 있습니다.`);
  }
  if (hasQuoteCoreData(preferredQuote)) return preferredQuote;

  let krxQuote = null;
  let krxError = null;
  try {
    krxQuote = await fetchQuote(code, "J", force);
  } catch (error) {
    krxError = error;
  }
  if (hasPositiveQuoteValue(krxQuote?.price)) {
    return mergeQuoteSupplement(preferredQuote, krxQuote, preferredMarket);
  }
  if (hasPositiveQuoteValue(preferredQuote?.price)) return preferredQuote;

  const detail = [preferredError?.message, krxError?.message].filter(Boolean).join(" / ");
  throw new Error(detail || `${code} NXT와 KRX 시세 응답이 모두 비어 있습니다.`);
}

function firstOutput(data) {
  const output = data.output2 ?? data.output ?? [];
  return Array.isArray(output) ? (output[0] ?? {}) : output;
}

function volumeRankInputCode(market) {
  return market === "KOSDAQ" ? "1001" : "0001";
}

function isExcludedMarketCandidate(name = "", code = "") {
  const normalized = String(name).toUpperCase().replace(/\s/g, "");
  const keywords = ["KODEX", "TIGER", "ACE", "SOL", "KBSTAR", "HANARO", "RISE", "PLUS", "TIMEFOLIO", "ETF", "ETN", "인버스", "레버리지", "선물", "스팩", "SPAC"];
  return keywords.some((keyword) => normalized.includes(keyword)) || isPreferredShare(name, code);
}

function stripHtml(value = "") {
  return String(value)
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

async function readKoreanHtml(response) {
  const buffer = await response.arrayBuffer();
  const euckr = new TextDecoder("euc-kr").decode(buffer);
  if (!euckr.includes("�")) return euckr;
  return new TextDecoder("utf-8").decode(buffer);
}

async function fetchLegacyMarketCapCandidates(market, count) {
  const candidates = [];
  const seen = new Set();
  const sosok = market === "KOSDAQ" ? "1" : "0";

  for (let page = 1; page <= 8 && candidates.length < count; page += 1) {
    const response = await fetch(`https://finance.naver.com/sise/sise_market_sum.naver?sosok=${sosok}&page=${page}`, {
      headers: {
        "user-agent": USER_AGENT,
        referer: "https://finance.naver.com/sise/"
      }
    });
    if (!response.ok) break;
    const html = await readKoreanHtml(response);
    const matches = html.matchAll(/<a\s+href="\/item\/main\.naver\?code=(\d[0-9A-Z]{5})"[^>]*class="tltle"[^>]*>([\s\S]*?)<\/a>/g);
    let found = 0;
    for (const match of matches) {
      found += 1;
      const code = match[1];
      const name = stripHtml(match[2]);
      if (!isStockCode(code) || seen.has(code) || isExcludedMarketCandidate(name, code)) continue;
      seen.add(code);
      candidates.push({ market, code, name, rank: candidates.length + 1, rankType: "시총" });
      if (candidates.length >= count) break;
    }
    if (!found) break;
  }
  return candidates;
}

export async function fetchMarketCapCandidates(market, count) {
  const cacheKey = `naver-marketcap:${market}:${count}`;
  const cached = cacheGet(cacheKey, 1000 * 60 * 30);
  if (cached) return cached;

  let candidates = [];
  try {
    candidates = await fetchNpayMarketCapCandidates(market, count, {
      userAgent: USER_AGENT,
      isExcluded: isExcludedMarketCandidate
    });
  } catch (error) {
    structuredLog("MARKET_CAP_SOURCE_FAIL", {
      source: "npay-api",
      market,
      message: error?.message ?? String(error)
    });
  }

  if (candidates.length < count) {
    try {
      const legacy = await fetchLegacyMarketCapCandidates(market, count);
      const seen = new Set(candidates.map((row) => row.code));
      for (const row of legacy) {
        if (candidates.length >= count) break;
        if (seen.has(row.code)) continue;
        seen.add(row.code);
        candidates.push({ ...row, rank: candidates.length + 1 });
      }
    } catch (error) {
      structuredLog("MARKET_CAP_SOURCE_FAIL", {
        source: "legacy-html",
        market,
        message: error?.message ?? String(error)
      });
    }
  }

  if (candidates.length < Math.min(20, count)) {
    structuredLog("MARKET_CAP_SOURCE_LOW_COVERAGE", { market, requested: count, received: candidates.length });
  }
  return cacheSet(cacheKey, candidates);
}

export function mergeCandidates(primary, supplement, count) {
  const seen = new Set(primary.map((row) => row.code));
  const merged = [...primary];
  for (const row of supplement) {
    if (merged.length >= count) break;
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    merged.push({ ...row, rankType: row.rankType ?? "거래" });
  }
  return merged.slice(0, count);
}

export async function fetchVolumeRankCandidates(market, count) {
  const cached = cacheGet(`volume-rank:${market}:${count}`, 1000 * 60 * 5);
  if (cached) return cached;
  const candidates = [];
  const seen = new Set();
  let trCont = "";
  const params = {
    FID_COND_MRKT_DIV_CODE: "J",
    FID_COND_SCR_DIV_CODE: "20171",
    FID_INPUT_ISCD: volumeRankInputCode(market),
    FID_DIV_CLS_CODE: "0",
    FID_BLNG_CLS_CODE: "3",
    FID_TRGT_CLS_CODE: "111111111",
    FID_TRGT_EXLS_CLS_CODE: "0000000000",
    FID_INPUT_PRICE_1: "",
    FID_INPUT_PRICE_2: "",
    FID_VOL_CNT: "",
    FID_INPUT_DATE_1: ""
  };

  for (let page = 0; page < 8 && candidates.length < count; page += 1) {
    const { data, headers } = await kisGetWithHeaders("/uapi/domestic-stock/v1/quotations/volume-rank", params, "FHPST01710000", trCont);
    const output = data.output ?? [];
    for (const row of Array.isArray(output) ? output : []) {
      const code = String(row.mksc_shrn_iscd ?? "").trim().padStart(6, "0");
      const name = String(row.hts_kor_isnm ?? code).trim();
      if (!isStockCode(code) || seen.has(code) || isExcludedMarketCandidate(name, code)) continue;
      seen.add(code);
      candidates.push({ market, code, name, rank: candidates.length + 1, rankType: "거래" });
      if (candidates.length >= count) break;
    }
    const next = String(headers.get("tr_cont") ?? "").toUpperCase();
    if (next !== "M") break;
    trCont = "N";
  }
  return cacheSet(`volume-rank:${market}:${count}`, candidates);
}

export async function fetchExecution(code) {
  const cached = cacheGet(`execution:${code}`, 1000 * 20);
  if (cached) return cached;
  const data = await kisGet(
    "/uapi/domestic-stock/v1/quotations/inquire-ccnl",
    { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: code },
    "FHKST01010300"
  );
  const out = firstOutput(data);
  return cacheSet(`execution:${code}`, {
    strength: toNumber(out.tday_rltv),
    time: out.stck_cntg_hour ?? null
  });
}

export async function fetchInvestorTrend(code, price, quote = {}) {
  const cached = cacheGet(`investor:${code}`, 1000 * 60 * 5);
  if (cached) return cached;
  const data = await kisGet(
    "/uapi/domestic-stock/v1/quotations/investor-trend-estimate",
    { MKSC_SHRN_ISCD: code },
    "HHPTJ04160200"
  );
  const out = firstOutput(data);
  const foreignQty = toNumber(out.frgn_fake_ntby_qty) ?? quote.foreignNetQty ?? 0;
  const instQty = toNumber(out.orgn_fake_ntby_qty) ?? 0;
  return cacheSet(`investor:${code}`, {
    foreignNetQty: foreignQty,
    instNetQty: instQty,
    foreignNetAmount: Math.round(foreignQty * price),
    instNetAmount: Math.round(instQty * price),
    available: Boolean(Object.keys(out).length)
  });
}

export async function fetchInvestorDailyStreak(code, price, currentInvestor = {}) {
  const cached = cacheGet(`investor-streak:${code}`, 1000 * 60 * 30);
  if (cached) return cached;
  const start = new Date();
  start.setDate(start.getDate() - 45);
  const startDate = yyyymmdd(start);
  const data = await kisGet(
    "/uapi/domestic-stock/v1/quotations/investor-trade-by-stock-daily",
    {
      FID_COND_MRKT_DIV_CODE: "J",
      FID_INPUT_ISCD: code,
      FID_INPUT_DATE_1: yyyymmdd(new Date()),
      FID_ORG_ADJ_PRC: "",
      FID_ETC_CLS_CODE: ""
    },
    "FHPTJ04160001"
  );
  const rawRows = data.output2 ?? data.output ?? [];
  const rows = (Array.isArray(rawRows) ? rawRows : []).map((row) => ({
    date: row.stck_bsop_date,
    foreignNetQty: toNumber(row.frgn_ntby_qty) ?? 0,
    instNetQty: toNumber(row.orgn_ntby_qty) ?? 0,
    foreignNetAmount: Math.round((toNumber(row.frgn_ntby_tr_pbmn) ?? 0) * 1_000_000),
    instNetAmount: Math.round((toNumber(row.orgn_ntby_tr_pbmn) ?? 0) * 1_000_000)
  })).filter((row) => row.date && row.date >= startDate).sort((a, b) => a.date.localeCompare(b.date));
  const deduped = rows.filter((row) => row.date !== rows.at(-1)?.date);
  const foreignHist = countPositiveStreak(deduped, "foreignNetQty");
  const instHist = countPositiveStreak(deduped, "instNetQty");
  const latest = rows.at(-1) ?? {};
  const hasCurrentInvestor = currentInvestor.available && (currentInvestor.foreignNetAmount !== undefined || currentInvestor.instNetAmount !== undefined);
  const result = {
    foreignStreak: currentInvestor.foreignNetAmount > 0 ? foreignHist + 1 : countPositiveStreak(rows, "foreignNetQty"),
    instStreak: currentInvestor.instNetAmount > 0 ? instHist + 1 : countPositiveStreak(rows, "instNetQty"),
    foreignNetAmount: Math.round((hasCurrentInvestor ? currentInvestor.foreignNetAmount : latest.foreignNetAmount) ?? 0),
    instNetAmount: Math.round((hasCurrentInvestor ? currentInvestor.instNetAmount : latest.instNetAmount) ?? 0),
    foreignNetQty: currentInvestor.foreignNetQty ?? latest.foreignNetQty ?? 0,
    instNetQty: currentInvestor.instNetQty ?? latest.instNetQty ?? 0,
    latestInvestorDate: latest.date ?? null,
    investorAmountSource: hasCurrentInvestor ? "estimate" : "daily-confirmed",
    foreignNetAmount5d: rows.slice(-5).reduce((sum, row) => sum + row.foreignNetAmount, 0),
    instNetAmount5d: rows.slice(-5).reduce((sum, row) => sum + row.instNetAmount, 0),
    available: rows.length > 0 || Boolean(currentInvestor.available)
  };
  return cacheSet(`investor-streak:${code}`, result);
}

function countPositiveStreak(rows, field) {
  let count = 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if ((rows[i][field] ?? 0) > 0) count += 1;
    else break;
  }
  return count;
}

export function calcThreeDayChangePct(history = [], currentPrice = null) {
  const closes = history.map((row) => row.close).filter(Number.isFinite);
  if (closes.length < 4) return null;
  const base = closes.at(-4);
  const latest = Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : closes.at(-1);
  return base ? ((latest / base) - 1) * 100 : null;
}

export async function fetchProgramTrade(code) {
  const cached = cacheGet(`program:${code}`, 1000 * 60);
  if (cached) return cached;
  const data = await kisGet(
    "/uapi/domestic-stock/v1/quotations/program-trade-by-stock",
    { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: code },
    "FHPPG04650101"
  );
  const out = firstOutput(data);
  return cacheSet(`program:${code}`, {
    programNetAmount: toNumber(out.whol_smtn_ntby_tr_pbmn) ?? 0
  });
}

export async function fetchHistory(code, force = false) {
  const cached = force ? null : cacheGet(`history:${code}`, 1000 * 60 * 30);
  if (cached) return cached;
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - 160);
  const data = await kisGet(
    "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice",
    {
      FID_COND_MRKT_DIV_CODE: "J",
      FID_INPUT_ISCD: code,
      FID_INPUT_DATE_1: yyyymmdd(start),
      FID_INPUT_DATE_2: yyyymmdd(end),
      FID_PERIOD_DIV_CODE: "D",
      FID_ORG_ADJ_PRC: "0"
    },
    "FHKST03010100"
  );
  const rows = (data.output2 ?? []).map((row) => ({
    date: row.stck_bsop_date,
    close: toNumber(row.stck_clpr),
    open: toNumber(row.stck_oprc),
    high: toNumber(row.stck_hgpr),
    low: toNumber(row.stck_lwpr),
    volume: toNumber(row.acml_vol)
  })).filter((row) => row.date && Number.isFinite(row.close)).reverse();
  return cacheSet(`history:${code}`, rows);
}

function buildBacktestPriceFileIndex() {
  if (backtestPriceFileIndex) return backtestPriceFileIndex;
  const index = new Map();
  if (!existsSync(DASHBOARD_CACHE_DIR)) {
    backtestPriceFileIndex = index;
    return index;
  }
  for (const name of readdirSync(DASHBOARD_CACHE_DIR)) {
    const match = name.match(/^price-([0-9A-Z]{6})-(\d{8})-(\d{8})\.json$/);
    if (!match) continue;
    const [, code, , endDate] = match;
    const previous = index.get(code);
    if (!previous || endDate > previous.endDate) {
      index.set(code, { endDate, filePath: path.join(DASHBOARD_CACHE_DIR, name) });
    }
  }
  backtestPriceFileIndex = index;
  return index;
}

function loadBacktestPriceSeed(code) {
  const entry = buildBacktestPriceFileIndex().get(code);
  if (!entry) return [];
  try {
    const parsed = JSON.parse(readFileSync(entry.filePath, "utf8"));
    const rows = Array.isArray(parsed) ? parsed : parsed.value;
    return (Array.isArray(rows) ? rows : []).filter((row) => row?.date && Number.isFinite(Number(row.close))).map((row) => ({
      date: String(row.date),
      close: Number(row.close),
      open: toNumber(row.open),
      high: toNumber(row.high),
      low: toNumber(row.low),
      volume: toNumber(row.volume),
      tradingValue: toNumber(row.tradingValue)
    }));
  } catch {
    return [];
  }
}

function mergeHistoryRows(...groups) {
  const byDate = new Map();
  for (const rows of groups) {
    for (const row of rows ?? []) {
      if (!row?.date || !Number.isFinite(Number(row.close))) continue;
      byDate.set(String(row.date), { ...row, date: String(row.date), close: Number(row.close) });
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Cached bars with the latest ones put in, so that a price from the middle of a session does not
 * stand as the close of that day. Null when the two do not fit: a split changed the basis.
 */
export function withRecentBars(cached, recentRows) {
  const last = cached.at(-1)?.date;
  const recent = (recentRows ?? []).filter((row) => row?.date && Number.isFinite(Number(row.close)));
  if (!last || !recent.length) return cached;
  const before = new Map(cached.map((row) => [row.date, row.close]));
  const shared = recent.filter((row) => row.date < last && before.has(row.date)).at(-1);
  if (!shared || Math.abs(Number(shared.close) / before.get(shared.date) - 1) > 0.005) return null;
  return mergeHistoryRows(cached, recent.filter((row) => row.date >= last));
}

export async function fetchTwoYearHistory(code, force = false, recentRows = null) {
  const cacheKey = `history-2y:${code}`;
  // A manual refresh must update current market data, but it should not download
  // two years of immutable daily candles again for every candidate.
  const cached = cacheGet(cacheKey, 1000 * 60 * 60 * 6);
  const current = cached && withRecentBars(cached, recentRows);
  if (current) return current;
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - 365 * 2 - 10);
  const startDate = yyyymmdd(start);
  const seed = loadBacktestPriceSeed(code);
  if (seed.length) {
    const recent = recentRows ?? await fetchHistory(code, force);
    const seeded = mergeHistoryRows(seed, recent).filter((row) => row.date >= startDate);
    if (seeded.length >= 360) return cacheSet(cacheKey, seeded);
  }
  let cursorEnd = yyyymmdd(end);
  const rows = [];
  const seen = new Set();

  // One response contains roughly 100 sessions. Six pages cover two trading years;
  // the previous 12-page ceiling doubled cold-start KIS calls without adding signal data.
  for (let page = 0; page < 6; page += 1) {
    const data = await kisGet(
      "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice",
      {
        FID_COND_MRKT_DIV_CODE: "J",
        FID_INPUT_ISCD: code,
        FID_INPUT_DATE_1: startDate,
        FID_INPUT_DATE_2: cursorEnd,
        FID_PERIOD_DIV_CODE: "D",
        FID_ORG_ADJ_PRC: "0"
      },
      "FHKST03010100"
    );
    const chunk = data.output2 ?? [];
    if (!chunk.length) break;
    for (const row of chunk) {
      const date = row.stck_bsop_date;
      if (!date || seen.has(date)) continue;
      seen.add(date);
      rows.push({
        date,
        close: toNumber(row.stck_clpr),
        open: toNumber(row.stck_oprc),
        high: toNumber(row.stck_hgpr),
        low: toNumber(row.stck_lwpr),
        volume: toNumber(row.acml_vol),
        tradingValue: toNumber(row.acml_tr_pbmn)
      });
    }
    if (rows.length >= 420) break;
    const oldest = chunk.at(-1)?.stck_bsop_date;
    if (!oldest || oldest <= startDate) break;
    const parsedOldest = parseYmd(oldest);
    if (!parsedOldest) break;
    // Midnight in Seoul is still the day before in UTC, which yyyymmdd() prints.
    cursorEnd = yyyymmdd(parsedOldest);
  }

  const result = rows
    .filter((row) => row.date >= startDate && Number.isFinite(row.close))
    .sort((a, b) => a.date.localeCompare(b.date));
  return cacheSet(cacheKey, result);
}

export async function fetchJudalStreaks() {
  const cached = cacheGet("judal-streaks", 1000 * 60 * 30);
  if (cached) return cached;

  async function fetchPages(typeKey) {
    const result = {};
    for (let page = 1; page <= 4; page += 1) {
      const url = `https://www.judal.co.kr/?view=stockList&type=${typeKey}&market=&themeIdx=&page=${page}`;
      const response = await fetch(url, { headers: { "user-agent": USER_AGENT } });
      if (!response.ok) break;
      const html = await response.text();
      const rows = html.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
      let rowsFound = 0;
      for (const row of rows) {
        const code = row.match(/code=(\d[0-9A-Z]{5})/)?.[1];
        const streak = row.match(/(\d+)일연속/)?.[1];
        if (!code) continue;
        rowsFound += 1;
        if (streak) result[code] = Number(streak);
      }
      if (!rowsFound) break;
    }
    return result;
  }

  try {
    const [foreign, fund] = await Promise.all([fetchPages("foreignerBuy"), fetchPages("fundBuy")]);
    return cacheSet("judal-streaks", { foreign, fund, fetchedAt: new Date().toISOString(), source: "judal" });
  } catch (error) {
    return cacheSet("judal-streaks", { foreign: {}, fund: {}, fetchedAt: new Date().toISOString(), source: "fallback", error: error.message });
  }
}

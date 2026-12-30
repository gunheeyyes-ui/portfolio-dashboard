function finite(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function text(value) {
  return String(value ?? "").trim().toUpperCase();
}

function yes(value) {
  return ["Y", "YES", "1", "TRUE"].includes(text(value));
}

function nonNormalCode(value) {
  const v = text(value);
  return Boolean(v) && !["0", "00", "000", "N", "NO", "FALSE"].includes(v);
}

export function marketStatusKey(signalDate, market, code) {
  return `${signalDate}|${market}|${code}`;
}

export function buildMarketStatusFromKisQuote(output = {}, meta = {}) {
  const referencePrice = finite(output.stck_sdpr) ? Number(output.stck_sdpr) : null;
  const prevClose = finite(output.stck_prdy_clpr) ? Number(output.stck_prdy_clpr) : null;
  const referenceGapPct = referencePrice > 0 && prevClose > 0
    ? (referencePrice / prevClose - 1) * 100
    : null;

  // Checked on real halted stocks (2026-12-30): temp_stop_yn stays "N" while a stock is
  // halted for days or months. The state code is the one that says so.
  const state = text(output.iscd_stat_cls_code);
  const flags = {
    temporaryHalt: yes(output.temp_stop_yn) || state === "58",
    liquidationTrading: yes(output.sltr_yn),
    managedIssue: nonNormalCode(output.mang_issu_cls_code),
    investmentCaution: yes(output.invt_caful_yn),
    marketWarning: nonNormalCode(output.mrkt_warn_cls_code),
    shortTermOverheat: yes(output.short_over_yn) || state === "59",
    referencePriceDiscontinuity: finite(referenceGapPct) && Math.abs(referenceGapPct) >= 45
  };
  const blockReasons = [];
  if (flags.temporaryHalt) blockReasons.push("TEMPORARY_HALT");
  if (flags.liquidationTrading) blockReasons.push("LIQUIDATION_TRADING");
  if (flags.managedIssue) blockReasons.push("MANAGED_ISSUE");
  if (flags.investmentCaution) blockReasons.push("INVESTMENT_CAUTION");
  if (flags.referencePriceDiscontinuity) blockReasons.push("REFERENCE_PRICE_DISCONTINUITY");

  return {
    schemaVersion: "market-integrity-status-v1",
    signalDate: meta.signalDate ?? null,
    checkedAt: meta.checkedAt ?? new Date().toISOString(),
    phase: meta.phase ?? "UNKNOWN",
    market: meta.market ?? null,
    code: meta.code ?? null,
    name: meta.name ?? null,
    flags,
    blockEntry: blockReasons.length > 0,
    blockReasons,
    riskFlags: [
      ...(flags.marketWarning ? ["MARKET_WARNING"] : []),
      ...(flags.shortTermOverheat ? ["SHORT_TERM_OVERHEAT"] : [])
    ],
    raw: {
      iscd_stat_cls_code: state,
      temp_stop_yn: text(output.temp_stop_yn),
      sltr_yn: text(output.sltr_yn),
      mang_issu_cls_code: text(output.mang_issu_cls_code),
      invt_caful_yn: text(output.invt_caful_yn),
      mrkt_warn_cls_code: text(output.mrkt_warn_cls_code),
      short_over_yn: text(output.short_over_yn),
      new_mkop_cls_code: text(output.new_mkop_cls_code),
      stck_sdpr: referencePrice,
      stck_prdy_clpr: prevClose,
      referenceGapPct: finite(referenceGapPct) ? Number(referenceGapPct.toFixed(3)) : null
    }
  };
}

export function buildMarketStatusMap(rows = []) {
  const map = new Map();
  for (const row of rows) {
    if (!row?.signalDate || !row?.market || !row?.code) continue;
    const key = marketStatusKey(row.signalDate, row.market, row.code);
    const prior = map.get(key);
    if (!prior || String(row.checkedAt ?? "") > String(prior.checkedAt ?? "")) map.set(key, row);
  }
  return map;
}

function outcomeFor(record, horizon) {
  return Number(horizon) === 0 ? record?.entryDayOutcome ?? null : record?.outcomes?.[String(horizon)] ?? null;
}

export function classifyOutcomeIntegrity(record, horizon, statusMap = null) {
  const reasons = [];
  const status = statusMap?.get?.(marketStatusKey(record?.signalDate, record?.market, record?.code)) ?? null;
  if (status?.blockEntry) reasons.push(...(status.blockReasons ?? ["MARKET_STATUS_BLOCK"]));

  const signalPrice = finite(record?.signalPrice) ? Number(record.signalPrice) : null;
  const entryOpen = finite(record?.entryOpen) ? Number(record.entryOpen) : null;
  if (signalPrice > 0 && entryOpen > 0) {
    const gapPct = (entryOpen / signalPrice - 1) * 100;
    if (Math.abs(gapPct) >= 45) reasons.push("ENTRY_REFERENCE_DISCONTINUITY");
  }

  const outcome = outcomeFor(record, horizon);
  if (outcome && entryOpen > 0 && finite(outcome.exitPrice) && Number(outcome.exitPrice) > 0) {
    const ratio = Number(outcome.exitPrice) / entryOpen;
    if (ratio <= 0.10 || ratio >= 10) reasons.push("HARD_PRICE_DISCONTINUITY");
  }
  const gross = finite(outcome?.grossReturnPct) ? Number(outcome.grossReturnPct) : null;
  if (gross !== null && Number(horizon) <= 3 && (gross <= -80 || gross >= 200)) {
    reasons.push("HARD_SHORT_HORIZON_DISCONTINUITY");
  }
  // Across every horizon, a 70% collapse or 200% gain requires manual
  // confirmation against exchange corporate actions / price adjustment.
  // Do not mutate the raw OOS return; only flag retrospective comparability.
  const reviewReturn = gross !== null ? gross
    : finite(outcome?.netReturnPct) ? Number(outcome.netReturnPct) : null;
  if (reviewReturn !== null && (reviewReturn <= -70 || reviewReturn >= 200)) {
    reasons.push("EXTREME_RETURN_NEEDS_PRICE_REVIEW");
  }

  const uniqueReasons = [...new Set(reasons)];
  return {
    comparable: uniqueReasons.length === 0,
    reasons: uniqueReasons,
    status
  };
}

export function isEntryBlocked(record, statusMap = null) {
  const status = statusMap?.get?.(marketStatusKey(record?.signalDate, record?.market, record?.code)) ?? null;
  return status?.blockEntry === true ? status : null;
}

// A stock moves at most 30% a day, so from an open to the close n sessions later
// there is a widest possible move. A few percent of slack covers price ticks.
const DAILY_LIMIT = 0.3;

function reachable(ratio, sessions) {
  const up = 1 + DAILY_LIMIT;
  const down = 1 - DAILY_LIMIT;
  return ratio >= (down / up) * down ** sessions * 0.97 && ratio <= (up / down) * up ** sessions * 1.03;
}

// Judged by the stored return, never by exit against entry: after a split or bonus issue
// the two prices are on different bases, while the return was computed on one.
function returnsReachable(record) {
  const reached = (sessions, outcome) => !finite(outcome?.netReturnPct) || reachable(1 + Number(outcome.netReturnPct) / 100, sessions);
  if (!reached(0, record.entryDayOutcome)) return false;
  for (const sessions in record.outcomes) {
    if (!reached(Number(sessions), record.outcomes[sessions])) return false;
  }
  return true;
}

function entryJumped({ signalPrice, entryOpen }) {
  return Number(signalPrice) > 0 && Number(entryOpen) > 0
    && Math.abs(Number(entryOpen) / Number(signalPrice) - 1) > DAILY_LIMIT + 0.01;
}

const entryStood = ({ signalPrice, entryOpen }) => Number(entryOpen) > 0 && Number(signalPrice) === Number(entryOpen);

/** What haltedPriceKeys can ever pick, for callers that see one record at a time. */
export function mayBeHalted(record) {
  return entryJumped(record) || entryStood(record) || !returnsReachable(record);
}

/**
 * Keys of the records whose signal came from the standing quote of a halted stock
 * (코다코: 82,300원 until 800원 on the first day of 정리매매). Proof is a return the daily
 * price limit rules out. For a stock proven that way two more kinds go: an entry that jumps
 * away from its signal price (without the proof only a split or bonus issue), and an older
 * record bought at the same standing price, whose loss 20 sessions later is no proof by itself.
 */
export function haltedPriceKeys(records = []) {
  const keys = new Set();
  const stocks = new Map();
  for (const row of records) {
    if (!row || returnsReachable(row)) continue;
    keys.add(marketStatusKey(row.signalDate, row.market, row.code));
    const stock = `${row.market}|${row.code}`;
    if (!stocks.has(stock)) stocks.set(stock, new Set());
    if (entryStood(row)) stocks.get(stock).add(Number(row.entryOpen));
  }
  if (!stocks.size) return keys;
  for (const row of records) {
    const standing = stocks.get(`${row.market}|${row.code}`);
    if (standing && (entryJumped(row) || (entryStood(row) && standing.has(Number(row.entryOpen))))) keys.add(marketStatusKey(row.signalDate, row.market, row.code));
  }
  return keys;
}

/** The same records as a status, so paper accounts refuse the order like any other halt. */
export function haltedPriceStatuses(keys) {
  return [...keys].map((key) => {
    const [signalDate, market, code] = key.split("|");
    return { signalDate, market, code, checkedAt: "9999", phase: "PRICE_HISTORY", blockEntry: true, blockReasons: ["HALTED_PRICE"] };
  });
}

/** Rows stay, their results do not count: no average, benchmark or running value sees them. */
export function withoutHaltedResults(records, keys = haltedPriceKeys(records)) {
  if (!keys.size) return records;
  return records.map((row) => (keys.has(marketStatusKey(row.signalDate, row.market, row.code))
    ? { ...row, status: "HALTED", outcomes: {}, entryDayOutcome: null, live: null }
    : row));
}

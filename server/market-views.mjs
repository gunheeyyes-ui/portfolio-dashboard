// What the market pages show: screener, leader, scout and strategies, each
// serialised and compressed once per snapshot instead of once per request.
import { rankMarketRowsV2 } from "../public/rebound-ranking-v2.js";
import { simulationCategory } from "../simulation-category.js";
import { createJsonEntity } from "./http.mjs";
import { compareReboundCandidate, summarizeScoutRows } from "./scout.mjs";
import { buildMarketScreener } from "./screener.mjs";
import { cacheGet, cacheSet } from "./ttl-cache.mjs";

const MARKETS = ["KOSPI", "KOSDAQ"];
const PREVIOUS_RANKS_TTL_MS = 10 * 60 * 1000;
const PREVIOUS_RANKS_WAIT_MS = 2500;
// Stands for ranks that are still being computed; the page asks once more for them.
const RANKS_PENDING = { signalDate: null, ranks: new Map(), pending: true };

export function cloudSnapshotMeta(snapshot, managerState = {}) {
  if (!snapshot) return null;
  return {
    enabled: true,
    dataMode: managerState.dataMode ?? snapshot.dataMode,
    generatedAt: snapshot.generatedAt,
    marketDataAsOf: snapshot.marketDataAsOf,
    closedToday: managerState.closedToday ?? null,
    refreshStatus: managerState.status ?? snapshot.refresh?.status ?? "idle",
    lastSuccessAt: managerState.lastSuccessAt ?? snapshot.refresh?.lastSuccessAt ?? null,
    lastError: managerState.error ?? snapshot.refresh?.lastError ?? null
  };
}

function cloudMarketPayload(snapshot, managerState, market) {
  const source = snapshot.marketScreener;
  const normalized = ["KOSPI", "KOSDAQ"].includes(market) ? market : "ALL";
  const rows = normalized === "ALL"
    ? source.rows
    : {
        KOSPI: normalized === "KOSPI" ? source.rows.KOSPI : [],
        KOSDAQ: normalized === "KOSDAQ" ? source.rows.KOSDAQ : []
      };
  return {
    ...source,
    market: normalized,
    rows,
    cloud: cloudSnapshotMeta(snapshot, managerState)
  };
}

function summarizeLeaderRows(rows) {
  return {
    count: rows.length,
    calculable: rows.filter((row) => Number.isFinite(row.leader?.score)).length,
    a: rows.filter((row) => row.leader?.grade === "A").length,
    b: rows.filter((row) => row.leader?.grade === "B").length,
    c: rows.filter((row) => row.leader?.grade === "C").length,
    d: rows.filter((row) => row.leader?.grade === "D").length,
    unavailable: rows.filter((row) => row.leader?.grade === "계산불가" || !row.leader).length
  };
}

function summarizeStrategyRows(rows) {
  return {
    count: rows.length,
    cafe: rows.filter((row) => row.confirmation?.cafePass).length,
    mtt: rows.filter((row) => row.confirmation?.minerviniPass).length,
    leaderRebound: rows.filter((row) => row.confirmation?.leaderReboundPass).length,
    cafeMtt: rows.filter((row) => row.confirmation?.cafeAndMtt).length,
    experimentalNakju: rows.filter((row) => row.confirmation?.experimentalNakjuPass).length
  };
}

async function buildScoutDashboard(limit = 100, force = false, marketFilter = "ALL") {
  const normalizedMarket = ["KOSPI", "KOSDAQ"].includes(marketFilter) ? marketFilter : "ALL";
  const cacheKey = `scout-dashboard:${normalizedMarket}:${limit}`;
  const cached = force ? null : cacheGet(cacheKey, 1000 * 60 * 30);
  if (cached) return cached;
  const screener = await buildMarketScreener(limit, force, normalizedMarket);
  const toReboundRow = (row) => ({
    ...row,
    ...(row.scout ?? {}),
    rank: row.scout?.reboundRank ?? row.scout?.rank ?? null,
    total: row.scout?.reboundTotal ?? row.scout?.total ?? null,
    scout: row.scout,
    liquidityScore: row.supply?.liquidityScore ?? 0
  });
  const byMarket = {
    KOSPI: (screener.rows?.KOSPI ?? []).map(toReboundRow).sort(compareReboundCandidate),
    KOSDAQ: (screener.rows?.KOSDAQ ?? []).map(toReboundRow).sort(compareReboundCandidate)
  };
  const payload = {
    asOf: screener.asOf,
    market: normalizedMarket,
    limit,
    errors: screener.errors,
    rows: byMarket,
    summary: {
      kospi: summarizeScoutRows(byMarket.KOSPI),
      kosdaq: summarizeScoutRows(byMarket.KOSDAQ)
    }
  };
  return cacheSet(cacheKey, payload);
}

// Display-only additions, computed when serving and never fed back into scoring:
// - simCategory: the verdict of the same simulationCategory() the simulator uses,
//   so the dashboard cannot disagree with the positions it opened.
// - rankMove: day-over-day Ranking V2 move. Today's rank comes from the same
//   rankMarketRowsV2 the tracker records, so both days are on one scale.
function decorateRows(byMarket, previous) {
  return Object.fromEntries(MARKETS.map((market) => {
    const rows = byMarket?.[market] ?? [];
    const moves = previous?.ranks?.size ? rankMoves(rows, market, previous) : new Map();
    return [market, rows.map((row) => {
      const { key, label, targetDays, actionable, tone } = simulationCategory(row);
      const simCategory = { key, label, targetDays, actionable, tone };
      return moves.has(row) ? { ...row, rankMove: moves.get(row), simCategory } : { ...row, simCategory };
    })];
  }));
}

function rankMoves(rows, market, previous) {
  return new Map(rankMarketRowsV2(rows).map((row, index) => {
    const todayRank = index + 1;
    const prevRank = previous.ranks.get(`${market}|${row.code}`);
    return [row, {
      rank: todayRank,
      previousRank: Number.isFinite(prevRank) ? prevRank : null,
      // Positive = moved up the table (smaller rank number).
      delta: Number.isFinite(prevRank) ? prevRank - todayRank : null,
      previousSignalDate: previous.signalDate,
      isNew: !Number.isFinite(prevRank)
    }];
  }));
}

const VIEWS = {
  screener: (payload) => payload,
  leader: (payload) => ({
    ...payload,
    summary: {
      kospi: summarizeLeaderRows(payload.rows.KOSPI),
      kosdaq: summarizeLeaderRows(payload.rows.KOSDAQ)
    }
  }),
  scout: (payload) => {
    const toScout = (row) => ({ ...row, ...(row.scout ?? {}), scout: row.scout, liquidityScore: row.supply?.liquidityScore ?? 0 });
    const rows = {
      KOSPI: payload.rows.KOSPI.map(toScout).sort(compareReboundCandidate),
      KOSDAQ: payload.rows.KOSDAQ.map(toScout).sort(compareReboundCandidate)
    };
    return { ...payload, rows, summary: { kospi: summarizeScoutRows(rows.KOSPI), kosdaq: summarizeScoutRows(rows.KOSDAQ) } };
  },
  strategies: (payload) => ({
    ...payload,
    strategySummary: {
      all: summarizeStrategyRows([...payload.rows.KOSPI, ...payload.rows.KOSDAQ]),
      kospi: summarizeStrategyRows(payload.rows.KOSPI),
      kosdaq: summarizeStrategyRows(payload.rows.KOSDAQ)
    }
  })
};

export function createMarketViews({ derived, cloudManager = null }) {
  let rankMoveCache = { signalDate: null, previous: null, loadedAt: 0 };
  // source object (snapshot or local screener payload) -> view key -> { tag, entity }
  const entities = new WeakMap();

  // The page is useful without the day-over-day arrows, so a cold cache (first
  // start after a deploy) may delay it only briefly. The next request has them.
  async function previousRanks(signalDate) {
    if (rankMoveCache.signalDate === signalDate && rankMoveCache.previous
      && Date.now() - rankMoveCache.loadedAt < PREVIOUS_RANKS_TTL_MS) return rankMoveCache.previous;
    const loading = derived.getObject("previous-ranks", { signalDate }).then((value) => {
      const previous = { signalDate: value.signalDate, ranks: new Map(Object.entries(value.ranks ?? {})) };
      rankMoveCache = { signalDate, previous, loadedAt: Date.now() };
      return previous;
    }).catch((error) => {
      console.error(`[market-views] previous ranks unavailable: ${error?.message ?? error}`);
      return null;
    });
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, PREVIOUS_RANKS_WAIT_MS, RANKS_PENDING); });
    return Promise.race([loading, timeout]).finally(() => clearTimeout(timer));
  }

  function remember(source, key, tag, build) {
    if (!entities.has(source)) entities.set(source, new Map());
    const known = entities.get(source).get(key);
    if (known?.tag === tag) return known.entity;
    const entity = createJsonEntity(build());
    entities.get(source).set(key, { tag, entity });
    entity.catch(() => entities.get(source).delete(key));
    return entity;
  }

  function ranksTag(previous) {
    if (previous?.pending) return "pending";
    return previous ? `${previous.signalDate}:${previous.ranks.size}` : "none";
  }

  function decorated(payload, previous) {
    return { ...payload, rows: decorateRows(payload.rows, previous), ...(previous?.pending ? { rankMovesPending: true } : {}) };
  }

  /** Ready-to-send body of one market page, or null while there is no snapshot. */
  async function cloudEntity(view, market = "ALL") {
    const snapshot = cloudManager.getSnapshot();
    if (!snapshot) return null;
    const previous = await previousRanks(snapshot.marketScreener.marketDataAsOf);
    const state = cloudManager.getState();
    const normalized = MARKETS.includes(market) ? market : "ALL";
    const tag = JSON.stringify([cloudSnapshotMeta(snapshot, state), ranksTag(previous)]);
    return remember(snapshot, `${view}|${normalized}`, tag, () => (
      VIEWS[view](decorated(cloudMarketPayload(snapshot, state, normalized), previous))
    ));
  }

  async function localEntity(view, { limit, force, market }) {
    if (view === "scout") {
      const payload = await buildScoutDashboard(limit, force, market);
      return remember(payload, view, "", () => payload);
    }
    const screener = await buildMarketScreener(limit, force, market);
    const previous = await previousRanks(screener.marketDataAsOf);
    return remember(screener, view, ranksTag(previous), () => VIEWS[view](decorated(screener, previous)));
  }

  /** The ALL-market screener as an object, for server-side consumers. */
  async function screenerObject() {
    if (!cloudManager) {
      const screener = await buildMarketScreener(100, false, "ALL");
      return decorated(screener, await previousRanks(screener.marketDataAsOf));
    }
    const snapshot = cloudManager.getSnapshot();
    if (!snapshot) return null;
    const previous = await previousRanks(snapshot.marketScreener.marketDataAsOf);
    return decorated(cloudMarketPayload(snapshot, cloudManager.getState(), "ALL"), previous);
  }

  return { cloudEntity, localEntity, screenerObject };
}

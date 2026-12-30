// The route table: every URL the dashboard answers, and how a request is dispatched.
import { existsSync } from "node:fs";

import { collectRadarDigest } from "./alerts/collect-digest.mjs";
import { createMarketIndexTracker } from "../market-index-tracker.js";
import { PASSWORD_NEEDED } from "../public/lib/words.js";
import { marketTrend } from "../strategy-scoreboard.js";
import { officialMarks, statusByStock } from "./alerts/official-marks.mjs";
import { DIGEST_SLOTS } from "./alerts/radar-digest.mjs";
import { aiReviewStatus, handleReview } from "./ai-review.mjs";
import {
  APP_VERSION,
  CLOUD_MODE,
  MARKET_INDEX_HISTORY_FILE,
  PUBLIC_DIR,
  QUOTE_MARKET,
  RANKING_LIVE_HISTORY_FILE,
  STARTUP_GIT_COMMIT,
  STRATEGY_OOS_HISTORY_FILE,
  hasKisAccountConfig,
  hasKisKeys
} from "./config.mjs";
import { createStaticHandler, isAuthorized, mayReadHoldings, readJsonBody, requestLogin, sendEntity, sendJson, sendPayload } from "./http.mjs";
import { strategyOosHealthSummary } from "./live-trackers.mjs";
import { scheduleMarketIndexMaintenance } from "./market-index.mjs";
import { readMarketStatuses } from "./market-statuses.mjs";
import { cloudSnapshotMeta } from "./market-views.mjs";
import { openDays } from "./open-days.mjs";
import { buildSnapshot, portfolioItemCount } from "./portfolio.mjs";
import { rsDiagnostics, stockEasyCache } from "./screener.mjs";
import { buildSimulation } from "./simulation-ledger.mjs";
import { cacheGet } from "./ttl-cache.mjs";

function marketParam(url) {
  const market = String(url.searchParams.get("market") || "ALL").toUpperCase();
  return ["KOSPI", "KOSDAQ"].includes(market) ? market : "ALL";
}

function limitParam(url, min) {
  return Math.min(100, Math.max(min, Number(url.searchParams.get("limit") || 100)));
}

function forceParam(url) {
  return url.searchParams.has("t") || url.searchParams.get("force") === "1";
}

/**
 * Route fields:
 *   any | GET | POST   handler({ req, res, url })
 *   login              "none" (public), "text" or "json" (shape of the 401 answer)
 *   failure            error code when a handler throws without a message
 *   authFirst          answer 401 before 405; the other JSON routes do the opposite
 *   holdings           the answer names the owner's holdings: 403 for other devices while no password is set
 * A route with GET/POST answers any other method with 405; `any` ignores the method.
 */
const INDEX_ASK_MS = 5 * 60 * 1000;

export function createRoutes({ derived, views, cloudManager }) {
  async function sendDerived(req, res, name, params) {
    const { etag, json, gzip } = await derived.get(name, params);
    sendEntity(req, res, { etag, body: json, gzip });
  }

  function health({ res }) {
    const snapshot = cloudManager?.getSnapshot() ?? null;
    const refreshState = cloudManager?.getState() ?? { status: "local" };
    sendJson(res, 200, {
      ok: true,
      version: APP_VERSION,
      startupGitCommit: STARTUP_GIT_COMMIT,
      mode: CLOUD_MODE ? "cloud" : "local",
      dataMode: refreshState.dataMode ?? null,
      marketDataAsOf: snapshot?.marketDataAsOf ?? null,
      closedToday: refreshState.closedToday ?? null,
      uptimeSeconds: Math.round(process.uptime()),
      snapshotAvailable: Boolean(snapshot),
      snapshotGeneratedAt: snapshot?.generatedAt ?? null,
      snapshotAgeSeconds: snapshot ? Math.max(0, Math.round((Date.now() - new Date(snapshot.generatedAt).getTime()) / 1000)) : null,
      refreshStatus: refreshState.status,
      lastRefreshSuccessAt: refreshState.lastSuccessAt ?? null,
      trackerStatus: existsSync(RANKING_LIVE_HISTORY_FILE) ? "available" : "empty",
      strategyTrackerStatus: existsSync(STRATEGY_OOS_HISTORY_FILE) ? "available" : "empty",
      strategyOos: strategyOosHealthSummary()
    });
  }

  function diagnostics({ res }) {
    const seDiag = stockEasyCache.diagnostics();
    const seCodeSets = stockEasyCache.codeSets();
    const rs = rsDiagnostics();
    const unmatched = (codes) => [...codes].filter((code) => !rs.universeCodes.has(code));
    sendJson(res, 200, {
      rs: {
        universe: { kospi: rs.kospiCount, kosdaq: rs.kosdaqCount },
        valid: rs.valid,
        missing: rs.missing
      },
      stockEasy: {
        fetchedAt: seDiag.fetchedAt,
        cacheAgeSeconds: seDiag.cacheAgeSeconds,
        stale: seDiag.stale,
        ttlSeconds: Math.round(stockEasyCache.ttlMs / 1000),
        momentum: { ...seDiag.momentum, unmatchedCodes: unmatched(seCodeSets.momentum) },
        peak: { ...seDiag.peak, unmatchedCodes: unmatched(seCodeSets.peak) },
        value: { ...seDiag.value, unmatchedCodes: unmatched(seCodeSets.value) }
      }
    });
  }

  function refresh({ res }) {
    const task = cloudManager.run("full", "manual");
    sendJson(res, 202, {
      accepted: task.accepted,
      joined: task.joined,
      refreshId: task.refreshId,
      status: cloudManager.getState().status
    });
  }

  async function snapshot({ req, res, url }) {
    if (CLOUD_MODE) {
      const current = cloudManager.getSnapshot();
      if (!current) return sendJson(res, 503, { error: "SNAPSHOT_NOT_READY", refresh: cloudManager.getState() });
      return sendPayload(req, res, { ...current.portfolio, cloud: cloudSnapshotMeta(current, cloudManager.getState()) });
    }
    const live = url.searchParams.get("live") !== "0" && hasKisKeys();
    if (!live && url.searchParams.get("cached") === "1") {
      const cachedLive = cacheGet("snapshot-live", 1000 * 60 * 60 * 12);
      if (cachedLive) return sendPayload(req, res, { ...cachedLive, source: `${cachedLive.source}-cached` });
    }
    return sendPayload(req, res, await buildSnapshot(live, forceParam(url)));
  }

  function marketView(view, minLimit) {
    return async ({ req, res, url }) => {
      if (CLOUD_MODE) {
        const entity = await views.cloudEntity(view, marketParam(url));
        if (entity) return sendEntity(req, res, entity);
        return sendJson(res, 503, view === "screener"
          ? { error: "SNAPSHOT_NOT_READY", refresh: cloudManager.getState() }
          : { error: "SNAPSHOT_NOT_READY" });
      }
      if (!hasKisKeys()) return sendJson(res, 400, { error: "KIS keys are required" });
      return sendEntity(req, res, await views.localEntity(view, {
        limit: limitParam(url, minLimit),
        force: forceParam(url),
        market: marketParam(url)
      }));
    };
  }

  async function strategyDetail({ req, res, url }) {
    const strategyId = url.searchParams.get("id");
    if (!strategyId) return sendJson(res, 400, { error: "STRATEGY_ID_REQUIRED" });
    const limit = Math.min(120, Math.max(1, Number(url.searchParams.get("limit") || 40)));
    return sendDerived(req, res, "strategy-validation-detail", { strategyId, market: marketParam(url), limit });
  }

  function simulationV2({ req, res, url }) {
    if (hasKisKeys()) scheduleMarketIndexMaintenance();
    const query = url.searchParams;
    return sendDerived(req, res, "simulation-v2", {
      cohort: String(query.get("cohort") || "ALL"),
      regime: String(query.get("regime") || "ALL"),
      offset: Math.max(0, Number(query.get("offset") || 0)),
      limit: Math.min(500, Math.max(1, Number(query.get("limit") || 100))),
      initialCapital: Math.max(1_000_000, Number(query.get("capital") || 100_000_000)),
      maxPositions: Math.min(50, Math.max(1, Number(query.get("maxPositions") || 10)))
    });
  }

  async function simulation({ req, res, url }) {
    if (!hasKisKeys()) return sendJson(res, 400, { error: "KIS keys are required" });
    return sendPayload(req, res, await buildSimulation({
      record: url.searchParams.get("record") === "1",
      force: forceParam(url),
      limit: limitParam(url, 20),
      cloudSnapshot: cloudManager?.getSnapshot() ?? null
    }));
  }

  async function candidateFreshness({ req, res }) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      return sendJson(res, 400, { error: error.message || "INVALID_JSON" });
    }
    try {
      return await sendDerived(req, res, "candidate-freshness", {
        signalDate: body.signalDate,
        candidates: Array.isArray(body.candidates) ? body.candidates : []
      });
    } catch (error) {
      return sendJson(res, 400, { error: error?.message || "CANDIDATE_FRESHNESS_FAILED" });
    }
  }

  let indexAskedAt = 0;
  // The market states need one small file only, so they are there even while the plan is not.
  async function todayPlan() {
    const trend = marketTrend(createMarketIndexTracker({ file: MARKET_INDEX_HISTORY_FILE }).read());
    return derived.getObject("scoreboard").then(({ plan }) => {
      // The evening's attempts can all have failed: whoever looks asks once more.
      if (plan && !plan.ready && Date.now() - indexAskedAt > INDEX_ASK_MS) {
        indexAskedAt = Date.now();
        scheduleMarketIndexMaintenance({ force: true, retries: 0 });
      }
      return { plan, trend };
    }, (error) => {
      console.error(`[today] ${error?.stack || error}`);
      return { plan: null, planFailed: true, trend };
    });
  }

  async function today({ res }) {
    const [answer, statuses] = await Promise.all([todayPlan(), readMarketStatuses({}).catch(() => [])]);
    return sendJson(res, 200, { ...answer, marks: officialMarks(statuses), checked: [...statusByStock(statuses).keys()] });
  }

  async function radarDigest({ res, url }) {
    const slot = url.searchParams.get("slot");
    if (!DIGEST_SLOTS.includes(slot)) return sendJson(res, 400, { error: "INVALID_SLOT", slots: DIGEST_SLOTS });
    if (!CLOUD_MODE && !hasKisKeys()) return sendJson(res, 400, { error: "KIS keys are required" });
    return sendJson(res, 200, await collectRadarDigest({
      slot,
      screener: await views.screenerObject(),
      getFreshness: (params) => derived.getObject("candidate-freshness", params),
      getPreviousCandidates: (params) => derived.getObject("previous-candidates", params),
      getMarketStatuses: readMarketStatuses,
      getToday: todayPlan,
      openDays: openDays.days(),
      radarUrl: process.env.RADAR_PUBLIC_URL || null,
      log: (message) => console.error(`[radar-digest] ${message}`)
    }));
  }

  const derivedRoute = (name, params = () => ({})) => ({ req, res, url }) => sendDerived(req, res, name, params(url));

  return {
    "/api/health": { login: "none", any: health },
    "/favicon.ico": {
      any: ({ res }) => {
        res.writeHead(204);
        res.end();
      }
    },
    "/api/config": {
      any: ({ res }) => sendJson(res, 200, {
        hasKisKeys: hasKisKeys(),
        hasKisAccount: hasKisAccountConfig(),
        quoteMarket: QUOTE_MARKET,
        itemCount: portfolioItemCount,
        cloudMode: CLOUD_MODE
      })
    },
    "/api/diagnostics": { any: diagnostics },
    ...(CLOUD_MODE ? {
      "/api/refresh": { any: ({ req, res }) => (req.method === "POST" ? refresh({ res }) : notFound(res)) },
      "/api/refresh-status": { any: ({ res }) => sendJson(res, 200, cloudManager.getState()) }
    } : {}),

    "/api/snapshot": { holdings: true, any: snapshot },
    "/api/market-screener": { any: marketView("screener", 10) },
    "/api/leader": { any: marketView("leader", 20) },
    "/api/scout": { any: marketView("scout", 20) },
    "/api/strategies": { any: marketView("strategies", 20) },

    "/api/ranking-validation": {
      any: derivedRoute("ranking-validation", (url) => ({ market: marketParam(url), signalDate: url.searchParams.get("date") || null }))
    },
    "/api/strategy-validation": { any: derivedRoute("strategy-validation", (url) => ({ market: marketParam(url) })) },
    "/api/strategy-validation/detail": { any: strategyDetail },
    "/api/simulation-v2": { any: simulationV2 },
    "/api/simulation": { holdings: true, any: simulation },

    "/api/simulation-integrity": { login: "json", failure: "SIMULATION_INTEGRITY_FAILED", GET: derivedRoute("simulation-integrity") },
    "/api/paper-auto": { login: "json", failure: "PAPER_AUTO_FAILED", GET: derivedRoute("paper-auto") },
    "/api/strategy-paper-lab": {
      login: "json", failure: "STRATEGY_PAPER_LAB_FAILED", authFirst: true, GET: derivedRoute("strategy-paper-lab")
    },
    "/api/today": { login: "json", failure: "TODAY_FAILED", GET: today },
    "/api/scoreboard": { login: "json", failure: "SCOREBOARD_FAILED", GET: derivedRoute("scoreboard") },
    "/api/entry-transition-history": {
      login: "json", failure: "ENTRY_TRANSITION_HISTORY_FAILED", GET: derivedRoute("entry-transition-history")
    },
    "/api/candidate-freshness": { login: "json", POST: candidateFreshness },
    "/api/ai-review": { login: "json", failure: "AI_REVIEW_FAILED", POST: ({ req, res }) => handleReview(req, res) },
    "/api/ai-review/status": { login: "json", GET: ({ res }) => sendJson(res, 200, aiReviewStatus()) },
    "/api/ai-review/summary": { login: "json", failure: "AI_REVIEW_SUMMARY_FAILED", GET: derivedRoute("ai-review-summary") },
    "/api/radar-digest": { login: "json", failure: "RADAR_DIGEST_FAILED", GET: radarDigest }
  };
}

function notFound(res) {
  res.writeHead(404);
  res.end("Not found");
}

// Unknown AI review URLs answer 405 for every method, not the static 404.
const UNKNOWN_AI_ROUTE = { login: "json" };

export function createRequestHandler({ routes, publicDir = PUBLIC_DIR }) {
  const serveStatic = createStaticHandler(publicDir);

  async function dispatch(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const route = (Object.hasOwn(routes, url.pathname) && routes[url.pathname])
      || (url.pathname.startsWith("/api/ai-review") ? UNKNOWN_AI_ROUTE : { any: () => serveStatic(req, res, url) });
    const handler = route.any ?? (["GET", "POST"].includes(req.method) ? route[req.method] : undefined);
    const allowed = route.login === "none" || isAuthorized(req);
    if (!allowed && (handler || route.authFirst)) return requestLogin(res, route.login);
    if (!handler) return sendJson(res, 405, { error: "METHOD_NOT_ALLOWED" });
    if (route.holdings && !mayReadHoldings(req)) {
      return sendJson(res, 403, { error: "PASSWORD_REQUIRED", message: PASSWORD_NEEDED });
    }
    try {
      return await handler({ req, res, url });
    } catch (error) {
      if (route.failure) console.error(`[${url.pathname}] ${error?.stack || error}`);
      if (!error?.message && route.failure) throw new Error(route.failure);
      throw error;
    }
  }

  return function handleRequest(req, res) {
    dispatch(req, res).catch((error) => {
      if (res.headersSent) res.destroy(error);
      else sendJson(res, 500, { error: error?.message ?? String(error) });
    });
  };
}

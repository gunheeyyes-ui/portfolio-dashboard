// AI review: settings, eligibility and the POST /api/ai-review handler.
import {
  batchKeyForRequest,
  inputHashForRequest,
  requestLunaReviews,
  sanitizeReviewRequest
} from "../ai-review-service.js";
import { createAiReviewStore } from "../ai-review-store.js";
import { DASHBOARD_DATA_DIR } from "./config.mjs";
import { readJsonBody, sendJson } from "./http.mjs";

let store = null;

function envInt(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function config() {
  return {
    enabled: Boolean(process.env.OPENAI_API_KEY) && process.env.AI_REVIEW_ENABLED !== "0",
    apiKey: process.env.OPENAI_API_KEY || "",
    model: process.env.AI_REVIEW_MODEL || "gpt-5.6-luna",
    reasoningEffort: process.env.AI_REVIEW_REASONING_EFFORT || "low",
    maxCandidates: envInt("AI_REVIEW_MAX_TOTAL_CANDIDATES", 16, 1, 16),
    batchSize: envInt("AI_REVIEW_MAX_CANDIDATES", 5, 1, 5),
    maxDailyBatches: envInt("AI_REVIEW_MAX_DAILY_BATCHES", 3, 1, 12),
    timeoutMs: envInt("AI_REVIEW_TIMEOUT_MS", 60_000, 5_000, 120_000)
  };
}

function aiStore() {
  store ??= createAiReviewStore({ dataDir: DASHBOARD_DATA_DIR });
  return store;
}

function kstStatus(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minuteOfDay: Number(parts.hour) * 60 + Number(parts.minute)
  };
}

function isRecordEligible(request, now = new Date()) {
  const kst = kstStatus(now);
  return request.dataMode === "EOD_FULL"
    && request.signalDate === kst.date
    && request.marketDataAsOf === request.signalDate
    && kst.minuteOfDay >= 15 * 60 + 30;
}

export function aiReviewStatus() {
  const cfg = config();
  return {
    enabled: cfg.enabled,
    model: cfg.model,
    reasoningEffort: cfg.reasoningEffort,
    maxCandidates: cfg.maxCandidates,
    batchSize: cfg.batchSize,
    maxDailyBatches: cfg.maxDailyBatches,
    oosTracking: true
  };
}

export async function handleReview(req, res) {
  const cfg = config();
  if (!cfg.enabled) {
    return sendJson(res, 503, {
      error: "AI_REVIEW_DISABLED",
      message: "OPENAI_API_KEY가 설정되지 않았거나 AI_REVIEW_ENABLED=0 입니다.",
      model: cfg.model
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message || "INVALID_JSON" });
  }

  let request;
  try {
    request = sanitizeReviewRequest(body, cfg.maxCandidates);
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }

  const batchKey = batchKeyForRequest(request);
  const reviewStore = aiStore();
  const cached = reviewStore.getBatch(batchKey);
  if (cached) {
    const record = reviewStore.recordBatchOnce({ ...cached, recordEligible: isRecordEligible(request) });
    return sendJson(res, 200, { ...cached, cached: true, record });
  }

  if (reviewStore.dailyBatchCount(request.signalDate) >= cfg.maxDailyBatches) {
    return sendJson(res, 429, {
      error: "AI_REVIEW_DAILY_BATCH_LIMIT",
      maxDailyBatches: cfg.maxDailyBatches,
      signalDate: request.signalDate
    });
  }

  try {
    const inputHash = inputHashForRequest(request, cfg.model);
    const result = await requestLunaReviews({
      request,
      apiKey: cfg.apiKey,
      model: cfg.model,
      reasoningEffort: cfg.reasoningEffort,
      timeoutMs: cfg.timeoutMs,
      batchSize: cfg.batchSize
    });
    const createdAt = new Date().toISOString();
    const candidateByCode = Object.fromEntries(request.candidates.map((item) => [item.code, item]));
    const batch = {
      schemaVersion: "ai-review-batch-v1",
      batchKey,
      signalDate: request.signalDate,
      marketDataAsOf: request.marketDataAsOf,
      dataMode: request.dataMode,
      createdAt,
      model: result.model,
      inputHash,
      reviews: result.reviews,
      usage: result.usage,
      subBatches: result.subBatches,
      candidateByCode,
      recordEligible: isRecordEligible(request)
    };
    reviewStore.saveBatch(batchKey, batch);
    const record = reviewStore.recordBatchOnce(batch);
    return sendJson(res, 200, { ...batch, cached: false, record });
  } catch (error) {
    console.error(`[ai-review] ${error?.stack || error}`);
    return sendJson(res, 502, { error: error?.message || "AI_REVIEW_FAILED" });
  }
}

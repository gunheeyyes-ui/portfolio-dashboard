// Korea Investment Open API transport: token, request spacing and call metrics.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { KIS_BASE_URL, KIS_TOKEN_FILE, USER_AGENT } from "./config.mjs";
import { cacheGet, cacheSet } from "./ttl-cache.mjs";

let lastKisCallAt = 0;
let kisTokenPromise = null;
const kisRequestMetrics = { total: 0, byEndpoint: {}, errors: 0, timeLimitErrors: 0 };

function recordKisRequest(endpoint) {
  kisRequestMetrics.total += 1;
  kisRequestMetrics.byEndpoint[endpoint] = (kisRequestMetrics.byEndpoint[endpoint] ?? 0) + 1;
}

function recordKisError(error) {
  kisRequestMetrics.errors += 1;
  if (/TIME LIMIT|EGW00201/i.test(error?.message ?? "")) kisRequestMetrics.timeLimitErrors += 1;
}

export function kisMetricsSnapshot() {
  return JSON.parse(JSON.stringify(kisRequestMetrics));
}

export function kisMetricsDelta(before) {
  const byEndpoint = {};
  for (const [endpoint, count] of Object.entries(kisRequestMetrics.byEndpoint)) {
    const delta = count - (before.byEndpoint?.[endpoint] ?? 0);
    if (delta) byEndpoint[endpoint] = delta;
  }
  return {
    total: kisRequestMetrics.total - before.total,
    errors: kisRequestMetrics.errors - before.errors,
    timeLimitErrors: kisRequestMetrics.timeLimitErrors - before.timeLimitErrors,
    byEndpoint
  };
}

function kisSignal(ms = Number(process.env.KIS_TIMEOUT_MS || 8000)) {
  return AbortSignal.timeout(ms);
}

async function getKisToken() {
  const cached = cacheGet("kis-token", 1000 * 60 * 50);
  if (cached) return cached;
  const fileCached = readKisTokenFile();
  if (fileCached) return cacheSet("kis-token", fileCached);
  if (kisTokenPromise) return kisTokenPromise;
  const appkey = process.env.KIS_APP_KEY;
  const appsecret = process.env.KIS_APP_SECRET;
  if (!appkey || !appsecret) throw new Error("KIS_APP_KEY and KIS_APP_SECRET are required");

  kisTokenPromise = (async () => {
    const response = await fetch(`${KIS_BASE_URL}/oauth2/tokenP`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      signal: kisSignal(10000),
      body: JSON.stringify({
        grant_type: "client_credentials",
        appkey,
        appsecret
      })
    });
    const data = await response.json();
    if (!response.ok || !data.access_token) {
      throw new Error(data.msg1 || data.error_description || "KIS token request failed");
    }
    writeKisTokenFile(data);
    return cacheSet("kis-token", data.access_token);
  })();

  try {
    return await kisTokenPromise;
  } finally {
    kisTokenPromise = null;
  }
}

function readKisTokenFile() {
  if (!existsSync(KIS_TOKEN_FILE)) return null;
  try {
    const statAgeMs = Date.now() - new Date(readFileSync(KIS_TOKEN_FILE, "utf8").match(/"cachedAt"\s*:\s*"([^"]+)"/)?.[1] ?? 0).getTime();
    if (!Number.isFinite(statAgeMs) || statAgeMs > 1000 * 60 * 50) return null;
    const data = JSON.parse(readFileSync(KIS_TOKEN_FILE, "utf8"));
    return data.access_token ?? null;
  } catch {
    return null;
  }
}

function writeKisTokenFile(data) {
  try {
    writeFileSync(KIS_TOKEN_FILE, JSON.stringify({ ...data, cachedAt: new Date().toISOString() }, null, 2), "utf8");
  } catch {
    // Token file cache is a convenience only; in-memory cache still works.
  }
}

async function throttleKis() {
  const minGapMs = Number(process.env.KIS_REQUEST_GAP_MS || 250);
  const now = Date.now();
  const waitMs = Math.max(0, lastKisCallAt + minGapMs - now);
  lastKisCallAt = now + waitMs;
  if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
}

export async function kisGet(endpoint, params, trId) {
  const token = await getKisToken();
  await throttleKis();
  recordKisRequest(endpoint);
  const url = new URL(endpoint, KIS_BASE_URL);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, {
    signal: kisSignal(),
    headers: {
      authorization: `Bearer ${token}`,
      appkey: process.env.KIS_APP_KEY,
      appsecret: process.env.KIS_APP_SECRET,
      tr_id: trId,
      custtype: process.env.KIS_CUSTTYPE || "P",
      "user-agent": USER_AGENT
    }
  });
  const data = await response.json();
  if (!response.ok || (data.rt_cd && data.rt_cd !== "0")) {
    const error = new Error(data.msg1 || `KIS request failed: ${endpoint}`);
    recordKisError(error);
    throw error;
  }
  return data;
}

export async function kisGetWithHeaders(endpoint, params, trId, trCont = "") {
  const token = await getKisToken();
  await throttleKis();
  recordKisRequest(endpoint);
  const url = new URL(endpoint, KIS_BASE_URL);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, {
    signal: kisSignal(),
    headers: {
      authorization: `Bearer ${token}`,
      appkey: process.env.KIS_APP_KEY,
      appsecret: process.env.KIS_APP_SECRET,
      tr_id: trId,
      tr_cont: trCont,
      custtype: process.env.KIS_CUSTTYPE || "P",
      "user-agent": USER_AGENT
    }
  });
  const data = await response.json();
  if (!response.ok || (data.rt_cd && data.rt_cd !== "0")) {
    const error = new Error(data.msg1 || `KIS request failed: ${endpoint}`);
    recordKisError(error);
    throw error;
  }
  return { data, headers: response.headers };
}

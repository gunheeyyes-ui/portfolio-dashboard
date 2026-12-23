// The one place a page asks for /api/market-screener. Concurrent callers share
// one request, later callers reuse the answer, and a refresh whose ETag did not
// change returns the same payload object without parsing it again.
const SCREENER_URL = "/api/market-screener?limit=100&market=ALL";
const TIMEOUT_MS = 180000;

const listeners = new Set();
let latest = null;
let current = null;
let pending = false;

function takeEarlyRequest() {
  // index.html starts this request before the modules are downloaded.
  const early = globalThis.__marketScreenerRequest;
  globalThis.__marketScreenerRequest = null;
  return early ?? null;
}

async function request(force) {
  const early = force ? null : takeEarlyRequest();
  const response = await (early
    ?? fetch(`${SCREENER_URL}${force ? `&t=${Date.now()}` : ""}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }));
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error === "SNAPSHOT_NOT_READY"
      ? "저장된 첫 정상 데이터를 준비 중입니다. 잠시 후 다시 확인해 주세요."
      : payload.error || "시장 스크리너를 불러오지 못했습니다.");
  }
  const etag = response.headers.get("etag");
  if (etag && latest?.etag === etag) {
    response.body?.cancel().catch(() => {});
    return latest.payload;
  }
  latest = { etag, payload: await response.json() };
  for (const listener of listeners) {
    try { listener(latest.payload); } catch (error) { console.error("[market-data]", error); }
  }
  return latest.payload;
}

// refresh: ask the server again. force: also ask it to recompute (local mode only).
// Plain calls share the page's current answer, a failure included.
export function loadMarketScreener({ refresh = false, force = false } = {}) {
  if (!pending && (!current || refresh || force)) {
    pending = true;
    current = request(force).finally(() => { pending = false; });
  }
  return current;
}

// Called with every new payload (not when a refresh found nothing new).
export function onMarketScreener(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function allRows(payload) {
  return [...(payload?.rows?.KOSPI ?? []), ...(payload?.rows?.KOSDAQ ?? [])];
}

export function signalDateOf(payload) {
  return payload.marketDataAsOf
    || new Date(payload.asOf || Date.now()).toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
}

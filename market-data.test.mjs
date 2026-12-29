import assert from "node:assert/strict";
import { test } from "node:test";

function json(body, etag) {
  return new Response(JSON.stringify(body), { headers: etag ? { etag } : {} });
}

let copy = 0;
async function freshModule(t, reply) {
  const urls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => { urls.push(String(url)); return reply(urls.length); };
  t.after(() => { globalThis.fetch = original; delete globalThis.__marketScreenerRequest; });
  return { urls, ...await import(`./public/lib/market-data.js?copy=${copy += 1}`) };
}

test("concurrent and later callers share one request", async (t) => {
  const { urls, loadMarketScreener } = await freshModule(t, () => json({ rows: {} }, '"a"'));
  const [first, second] = await Promise.all([loadMarketScreener(), loadMarketScreener()]);
  assert.equal(first, second);
  assert.equal(await loadMarketScreener(), first);
  assert.deepEqual(urls, ["/api/market-screener?limit=100&market=ALL"]);
});

test("the request index.html already started is used, once", async (t) => {
  const { urls, loadMarketScreener } = await freshModule(t, () => json({ from: "refresh" }, '"b"'));
  globalThis.__marketScreenerRequest = Promise.resolve(json({ from: "early" }, '"a"'));
  assert.equal((await loadMarketScreener()).from, "early");
  assert.equal(urls.length, 0);
  assert.equal((await loadMarketScreener({ refresh: true })).from, "refresh");
  assert.equal(urls.length, 1);
});

test("a refresh with an unchanged ETag keeps the payload and tells nobody", async (t) => {
  const { loadMarketScreener, onMarketScreener } = await freshModule(t, (n) => json({ n }, n < 3 ? '"a"' : '"b"'));
  const seen = [];
  onMarketScreener((payload) => seen.push(payload.n));
  const first = await loadMarketScreener();
  assert.equal(await loadMarketScreener({ refresh: true }), first);
  assert.equal((await loadMarketScreener({ refresh: true })).n, 3);
  assert.deepEqual(seen, [1, 3]);
});

test("a failed load is shared, reports the reason and is retried by a refresh", async (t) => {
  const { urls, loadMarketScreener } = await freshModule(t, (n) => n === 1
    ? new Response(JSON.stringify({ error: "SNAPSHOT_NOT_READY" }), { status: 503 })
    : json({ ok: true }));
  await assert.rejects(loadMarketScreener(), /첫 자료를 준비하고 있습니다/);
  await assert.rejects(loadMarketScreener());
  assert.equal(urls.length, 1);
  assert.equal((await loadMarketScreener({ refresh: true })).ok, true);
});

test("what the server or the browser says never becomes the message", async (t) => {
  for (const reply of [() => new Response(JSON.stringify({ error: "raw words" }), { status: 500 }), () => { throw new TypeError("Failed to fetch"); }]) {
    const { loadMarketScreener, marketFailureText } = await freshModule(t, reply);
    await assert.rejects(loadMarketScreener(), { message: "시장 자료를 불러오지 못했습니다. 위쪽 새로고침을 눌러 주세요." });
    assert.match(marketFailureText(new TypeError("x is undefined")), /^시장 자료를/);
  }
});

test("force asks the server to recompute", async (t) => {
  const { urls, loadMarketScreener } = await freshModule(t, () => json({}));
  await loadMarketScreener({ force: true });
  assert.match(urls[0], /&t=\d+$/);
});

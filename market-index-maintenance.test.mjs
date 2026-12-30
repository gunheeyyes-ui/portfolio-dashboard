import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("index candles are fetched and written once, not on every simulation page view", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "market-index-"));
  let candleCalls = 0;
  let broken = false;
  let served = ["20260904", "20260903", "20260902"];
  const kis = http.createServer((req, res) => {
    if (req.url.startsWith("/oauth2")) return res.end(JSON.stringify({ access_token: "test" }));
    candleCalls += 1;
    if (broken) return res.end(JSON.stringify({ rt_cd: "1", msg1: "failed" }));
    // Two bars an answer, newest first, like the real one: never the whole range at once.
    const end = new URL(req.url, "http://kis").searchParams.get("FID_INPUT_DATE_2");
    const bars = served.filter((date) => date <= end).slice(0, 2);
    return res.end(JSON.stringify({ rt_cd: "0", output2: bars.map((date) => ({ stck_bsop_date: date, bstp_nmix_prpr: "2500" })) }));
  });
  await new Promise((resolve) => kis.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    DASHBOARD_ENV_FILE: path.join(dir, "none.env"),
    DASHBOARD_DATA_DIR: dir,
    DASHBOARD_CACHE_DIR: dir,
    KIS_APP_KEY: "test",
    KIS_APP_SECRET: "test",
    KIS_BASE_URL: `http://127.0.0.1:${kis.address().port}`
  });
  const file = path.join(dir, "market-index-history.json");
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    const { scheduleMarketIndexMaintenance } = await import("./server/market-index.mjs");
    // Friday, after the close.
    let now = () => new Date("2026-09-04T07:00:00Z");
    scheduleMarketIndexMaintenance({ now });
    for (let i = 0; i < 300 && !existsSync(file); i += 1) await wait(10);
    const first = readFileSync(file, "utf8");
    assert.equal(JSON.parse(first).markets.KOSPI[0].close, 2500);
    assert.deepEqual(JSON.parse(first).markets.KOSPI.map(({ date }) => date), ["20260902", "20260903", "20260904"], "goes on past a short page");
    const calls = candleCalls;
    await wait(50);
    scheduleMarketIndexMaintenance({ now });
    await wait(100);
    assert.equal(readFileSync(file, "utf8"), first, "same bytes, including updatedAt");
    assert.equal(candleCalls, calls);

    // The close of the day is asked for once: a failure then must not cost the plan of the day.
    broken = true;
    rmSync(file);
    scheduleMarketIndexMaintenance({ force: true, retryMs: 20, now });
    while (candleCalls === calls) await wait(5);
    broken = false;
    for (let i = 0; i < 600 && !existsSync(file); i += 1) await wait(10);
    assert.ok(existsSync(file), "a failed forced run is tried again");

    // Monday's bar is not in the answer yet. The file must not pass for one of after the close.
    await wait(50);
    now = () => new Date("2026-09-07T07:00:00Z");
    const before = readFileSync(file, "utf8");
    const asked = candleCalls;
    scheduleMarketIndexMaintenance({ force: true, retryMs: 20, now });
    while (candleCalls < asked + 6) await wait(5);
    assert.equal(readFileSync(file, "utf8"), before);
    served = ["20260907", ...served];
    const newest = () => JSON.parse(readFileSync(file, "utf8")).markets.KOSDAQ.at(-1).date;
    for (let i = 0; i < 600 && newest() !== "20260907"; i += 1) await wait(10);
    assert.equal(newest(), "20260907", "asked until the bar of the day is there");
  } finally {
    await new Promise((resolve) => { kis.close(resolve); kis.closeAllConnections(); });
    rmSync(dir, { recursive: true, force: true });
  }
});

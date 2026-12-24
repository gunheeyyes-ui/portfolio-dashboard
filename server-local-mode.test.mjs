import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = mkdtempSync(path.join(os.tmpdir(), "server-local-"));
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dataDir, "none.env"),
  DASHBOARD_DATA_DIR: dataDir,
  DASHBOARD_CACHE_DIR: dataDir
});
for (const name of ["DASHBOARD_RUNTIME_MODE", "CLOUD_DASHBOARD", "DASHBOARD_PASSWORD", "KIS_APP_KEY", "KIS_APP_SECRET"]) delete process.env[name];

const { createRequestHandler, createRoutes } = await import("./server/routes.mjs");

test("local mode without KIS keys: market pages answer 400 and the cloud-only URLs do not exist", async () => {
  const server = http.createServer(createRequestHandler({ routes: createRoutes({ derived: {}, views: {}, cloudManager: null }) }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const name of ["market-screener", "leader", "scout", "strategies", "simulation", "radar-digest?slot=close"]) {
      const response = await fetch(`${base}/api/${name}`);
      assert.equal(response.status, 400, name);
      assert.deepEqual(await response.json(), { error: "KIS keys are required" });
    }
    assert.equal((await fetch(`${base}/api/refresh`, { method: "POST" })).status, 404);
    assert.equal((await fetch(`${base}/api/refresh-status`)).status, 404);
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.deepEqual([health.mode, health.refreshStatus, health.trackerStatus], ["local", "local", "empty"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
  }
});

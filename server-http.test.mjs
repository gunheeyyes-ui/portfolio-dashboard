import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { gunzipSync } from "node:zlib";

import { createEntity, createStaticHandler, sendEntity } from "./server/http.mjs";

const root = mkdtempSync(path.join(os.tmpdir(), "server-http-"));
const publicDir = path.join(root, "public");
const bigScript = `export const text = "${"주식 ".repeat(2000)}";`;
let server;
let port;

// fetch() hides content-encoding handling, so talk to the socket level directly.
function request(target, headers = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    http.request({ port, host: "127.0.0.1", path: target, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on("error", reject).end();
  });
}

before(async () => {
  mkdirSync(publicDir);
  mkdirSync(path.join(root, "public-private"));
  writeFileSync(path.join(root, "secret.txt"), "secret");
  writeFileSync(path.join(root, "public-private", "secret.txt"), "secret");
  writeFileSync(path.join(publicDir, "index.html"), "<h1>home</h1>");
  writeFileSync(path.join(publicDir, "app.js"), bigScript);
  const serveStatic = createStaticHandler(publicDir);
  const entity = await createEntity(JSON.stringify({ rows: Array(500).fill("row") }));
  server = http.createServer((req, res) => {
    if (req.url === "/entity") return sendEntity(req, res, entity);
    // A raw pathname, as if a client had bypassed URL normalisation.
    if (req.url.startsWith("/raw")) return serveStatic(req, res, { pathname: req.url.slice(4) });
    return serveStatic(req, res, new URL(req.url, "http://localhost"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

test("static files are compressed, revalidated, and re-read after a change", async () => {
  const plain = await request("/app.js");
  assert.equal(plain.status, 200);
  assert.equal(plain.headers["content-type"], "text/javascript; charset=utf-8");
  assert.equal(plain.headers["cache-control"], "no-cache");
  assert.equal(plain.headers["content-encoding"], undefined);
  assert.equal(plain.body.toString(), bigScript);

  const zipped = await request("/app.js", { "accept-encoding": "gzip, br" });
  assert.equal(zipped.headers["content-encoding"], "gzip");
  assert.equal(Number(zipped.headers["content-length"]), zipped.body.length);
  assert.ok(zipped.body.length < plain.body.length / 10);
  assert.equal(gunzipSync(zipped.body).toString(), bigScript);
  assert.notEqual(zipped.headers.etag, plain.headers.etag, "one strong ETag per encoding");

  const unchanged = await request("/app.js", { "accept-encoding": "gzip", "if-none-match": zipped.headers.etag });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body.length, 0);
  assert.equal(unchanged.headers.etag, zipped.headers.etag);

  writeFileSync(path.join(publicDir, "app.js"), "export const text = 1;");
  const changed = await request("/app.js", { "accept-encoding": "gzip", "if-none-match": zipped.headers.etag });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.toString(), "export const text = 1;");
});

test("static serving stays inside public/", async () => {
  assert.equal((await request("/")).body.toString(), "<h1>home</h1>");
  assert.equal((await request("/raw/../secret.txt")).status, 403);
  assert.equal((await request("/raw/../public-private/secret.txt")).status, 403);
  for (const target of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/missing.js"]) {
    const response = await request(target);
    assert.equal(response.status, 404, target);
    assert.doesNotMatch(response.body.toString(), /^secret/);
  }
});

test("API bodies may be stored only privately and always revalidate", async () => {
  const response = await request("/entity", { "accept-encoding": "gzip" });
  assert.equal(response.headers["cache-control"], "private, no-cache");
  assert.equal(response.headers.vary, "accept-encoding");
  assert.equal(JSON.parse(gunzipSync(response.body)).rows.length, 500);
  assert.equal((await request("/entity", { "accept-encoding": "gzip;q=0" })).headers["content-encoding"], undefined);

  const list = `"other", W/${response.headers.etag}`;
  assert.equal((await request("/entity", { "accept-encoding": "gzip", "if-none-match": list })).status, 304);
  const post = await request("/entity", { "if-none-match": "*" }, "POST");
  assert.equal(post.status, 200, "conditional headers only apply to GET and HEAD");
  assert.equal(post.headers["cache-control"], "no-store");
});

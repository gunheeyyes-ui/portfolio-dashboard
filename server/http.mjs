// HTTP building blocks: authentication, JSON bodies, compression, ETags, static files.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";

const gzip = promisify(gzipCallback);
const JSON_TYPE = "application/json; charset=utf-8";
const REALM = 'Basic realm="Private Stock Dashboard", charset="UTF-8"';
// Below this size the gzip header and CPU cost more than they save.
const MIN_GZIP_BYTES = 1024;

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": JSON_TYPE,
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2"
};

export function isAuthorized(req) {
  const password = process.env.DASHBOARD_PASSWORD || "";
  if (!password) return true;
  const authorization = String(req.headers.authorization || "");
  if (!authorization.startsWith("Basic ")) return false;
  const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  return decoded.slice(0, separator) === (process.env.DASHBOARD_USERNAME || "gunhee")
    && decoded.slice(separator + 1) === password;
}

const THIS_COMPUTER = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

/**
 * Without a password the holdings go to this computer, and to a visitor named by `tailscale serve`.
 * That name can be trusted: serve removes one the visitor made up and puts in its own, and gives
 * none to Funnel, which is open to everyone. This holds while the app listens on loopback with only
 * serve in front: another proxy could let a made-up name through, or pass for this computer itself.
 */
export function mayReadHoldings(req) {
  if (process.env.DASHBOARD_PASSWORD) return true;
  if (!THIS_COMPUTER.includes(req.socket.remoteAddress)) return false;
  return req.headers["x-forwarded-for"] === undefined || Boolean(req.headers["tailscale-user-login"]);
}

export function requestLogin(res, format = "text") {
  const asJson = format === "json";
  res.writeHead(401, {
    "content-type": asJson ? JSON_TYPE : "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "www-authenticate": REALM
  });
  res.end(asJson ? JSON.stringify({ error: "UNAUTHORIZED" }) : "로그인이 필요합니다.");
}

/** Small or one-off answers: errors, health, refresh state. */
export function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": JSON_TYPE, "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("REQUEST_TOO_LARGE");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

/**
 * An entity is a ready-to-send body: { etag, body, gzip }. Build it once and
 * keep it, so neither JSON.stringify nor gzip is repeated per request.
 */
export async function createEntity(content) {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return {
    etag: createHash("sha1").update(body).digest("base64url"),
    body,
    gzip: body.length >= MIN_GZIP_BYTES ? await gzip(body) : null
  };
}

export function createJsonEntity(payload) {
  return createEntity(JSON.stringify(payload));
}

function acceptsGzip(req) {
  return String(req.headers["accept-encoding"] || "").split(",").some((part) => {
    const [coding, ...params] = part.trim().toLowerCase().split(/\s*;\s*/);
    return coding === "gzip" && !params.some((param) => /^q=0(\.0*)?$/.test(param));
  });
}

function matchesEtag(req, etag) {
  const header = String(req.headers["if-none-match"] || "");
  return header.trim() === "*" || header.split(",").some((value) => value.trim().replace(/^W\//, "") === etag);
}

export function sendEntity(req, res, entity, { type = JSON_TYPE, cacheControl = "private, no-cache" } = {}) {
  const compressed = Boolean(entity.gzip) && acceptsGzip(req);
  const body = compressed ? entity.gzip : entity.body;
  const conditional = req.method === "GET" || req.method === "HEAD";
  // A strong ETag names exact bytes, so the two encodings need different ones.
  const tag = String(entity.etag).replace(/^W\//, "").replaceAll('"', "");
  const etag = `"${tag}${compressed ? "-gz" : ""}"`;
  const headers = conditional
    ? { "cache-control": cacheControl, etag, vary: "accept-encoding" }
    : { "cache-control": "no-store" };
  if (conditional && matchesEtag(req, etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, {
    ...headers,
    "content-type": type,
    "content-length": body.length,
    ...(compressed ? { "content-encoding": "gzip" } : {})
  });
  res.end(body);
}

export async function sendPayload(req, res, payload) {
  sendEntity(req, res, await createJsonEntity(payload));
}

export function createStaticHandler(rootDir) {
  const files = new Map();

  async function load(filePath) {
    const { mtimeMs, size } = await stat(filePath);
    const known = files.get(filePath);
    if (known?.mtimeMs === mtimeMs && known.size === size) return known.entity;
    const body = await readFile(filePath);
    const entity = await createEntity(body);
    const extension = path.extname(filePath);
    if (!CONTENT_TYPES[extension] || extension === ".woff2") entity.gzip = null;
    files.set(filePath, { mtimeMs, size, entity });
    return entity;
  }

  return async function serveStatic(req, res, url) {
    const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
    const filePath = path.normalize(path.join(rootDir, pathname));
    if (!filePath.startsWith(rootDir + path.sep)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    let entity;
    try {
      entity = await load(filePath);
    } catch {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    sendEntity(req, res, entity, {
      type: CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream",
      cacheControl: "no-cache"
    });
  };
}

// One pack = one immutable file with several ready-to-send responses.
// Layout: [entry bytes ...][header JSON][u32 header length][8 byte magic].
// The header comes last so the writer can stream entries without knowing them
// in advance; a truncated file fails the magic/size check and is recomputed,
// which is why nothing here waits for fsync.
import { closeSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

const MAGIC = Buffer.from("SRPACK01", "latin1");
const FLUSH_BYTES = 1024 * 1024;
const TRAILER_BYTES = 4 + MAGIC.length;
// Packs up to this size stay in memory; bigger ones are read by range.
export const PACK_IN_MEMORY_BYTES = 4 * 1024 * 1024;

export function etagOf(buffer) {
  return `"${createHash("sha1").update(buffer).digest("base64url")}"`;
}

/** Writes to `path`, or keeps everything in memory when path is null. */
export class PackWriter {
  constructor(path = null) {
    this.path = path;
    this.tempPath = path ? `${path}.${process.pid}.tmp` : null;
    this.fd = path ? openSync(this.tempPath, "w") : null;
    this.chunks = [];
    this.pending = 0;
    this.position = 0;
    this.entries = {};
    this.meta = {};
    this.inputs = {};
  }

  write(buffer) {
    const offset = this.position;
    this.chunks.push(buffer);
    this.pending += buffer.length;
    this.position += buffer.length;
    if (this.fd !== null && this.pending >= FLUSH_BYTES) this.flush();
    return offset;
  }

  flush() {
    if (!this.pending) return;
    const block = Buffer.concat(this.chunks, this.pending);
    let written = 0;
    while (written < block.length) written += writeSync(this.fd, block, written);
    this.chunks = [];
    this.pending = 0;
  }

  /** Adds one JSON response; `gzip` also stores the compressed body. */
  add(id, value, { gzip = false } = {}) {
    const json = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
    const entry = { o: this.write(json), l: json.length };
    if (gzip) {
      const packed = gzipSync(json, { level: 6 });
      entry.go = this.write(packed);
      entry.gl = packed.length;
      entry.e = etagOf(json);
    }
    this.entries[id] = entry;
  }

  /** Returns null when written to disk, or the whole pack as a Buffer. */
  finish() {
    const header = Buffer.from(JSON.stringify({ bodyBytes: this.position, computedAt: Date.now(), inputs: this.inputs, meta: this.meta, entries: this.entries }));
    const trailer = Buffer.alloc(TRAILER_BYTES);
    trailer.writeUInt32LE(header.length, 0);
    MAGIC.copy(trailer, 4);
    this.chunks.push(header, trailer);
    this.pending += header.length + trailer.length;
    if (this.fd === null) return Buffer.concat(this.chunks, this.pending);
    this.flush();
    closeSync(this.fd);
    this.fd = null;
    renameSync(this.tempPath, this.path);
    return null;
  }

  abort() {
    this.chunks = [];
    if (this.fd === null) return;
    try { closeSync(this.fd); } catch { /* already closed */ }
    this.fd = null;
    try { unlinkSync(this.tempPath); } catch { /* never created */ }
  }
}

function parseTrailer(trailer, totalBytes) {
  if (trailer.length !== TRAILER_BYTES || !trailer.subarray(4).equals(MAGIC)) return null;
  const headerBytes = trailer.readUInt32LE(0);
  return headerBytes > 0 && headerBytes + TRAILER_BYTES <= totalBytes ? headerBytes : null;
}

/** Read side. Keeps the file open only for packs that are too big for memory. */
export class Pack {
  constructor({ header, body = null, handle = null, path = null }) {
    this.computedAt = header.computedAt;
    // Stamps of the input files this pack was computed from.
    this.inputs = header.inputs ?? {};
    this.meta = header.meta;
    this.entries = header.entries;
    this.body = body;
    this.handle = handle;
    this.path = path;
    this.users = 0;
    this.objects = new Map();
    this.retired = false;
  }

  static fromBuffer(buffer) {
    const headerBytes = parseTrailer(buffer.subarray(-TRAILER_BYTES), buffer.length);
    if (!headerBytes) throw new Error("PACK_INVALID");
    const headerStart = buffer.length - TRAILER_BYTES - headerBytes;
    const header = JSON.parse(buffer.toString("utf8", headerStart, headerStart + headerBytes));
    if (header.bodyBytes !== headerStart) throw new Error("PACK_INVALID");
    return new Pack({ header, body: buffer.subarray(0, headerStart) });
  }

  /** Resolves to null when the file is missing, truncated or not a pack. */
  static async open(path) {
    let handle;
    let keepOpen = false;
    try {
      handle = await open(path, "r");
      const { size } = await handle.stat();
      if (size < TRAILER_BYTES) return null;
      if (size <= PACK_IN_MEMORY_BYTES) {
        const pack = Pack.fromBuffer(await readRange(handle, 0, size));
        pack.path = path;
        return pack;
      }
      const headerBytes = parseTrailer(await readRange(handle, size - TRAILER_BYTES, TRAILER_BYTES), size);
      if (!headerBytes) return null;
      const headerStart = size - TRAILER_BYTES - headerBytes;
      const header = JSON.parse((await readRange(handle, headerStart, headerBytes)).toString("utf8"));
      if (header.bodyBytes !== headerStart) return null;
      keepOpen = true;
      return new Pack({ header, handle, path });
    } catch {
      return null;
    } finally {
      if (handle && !keepOpen) await handle.close().catch(() => {});
    }
  }

  has(id) {
    return Object.hasOwn(this.entries, id);
  }

  async read(offset, length) {
    if (this.body) return this.body.subarray(offset, offset + length);
    return readRange(this.handle, offset, length);
  }

  /** Runs `task` with the file guaranteed to stay open until it settles. */
  async use(task) {
    this.users += 1;
    try {
      return await task(this);
    } finally {
      this.users -= 1;
      if (this.retired && !this.users) await this.dispose();
    }
  }

  /** `{ json, gzip, etag }`; gzip/etag are null for entries stored raw. */
  async entry(id) {
    const { o, l, go, gl, e } = this.entries[id];
    const [json, gzip] = await Promise.all([this.read(o, l), gl ? this.read(go, gl) : null]);
    return { json, gzip, etag: e ?? null };
  }

  async object(id) {
    return JSON.parse((await this.entry(id)).json.toString("utf8"));
  }

  /** Parsed entry kept for the life of the pack; callers must not change it. */
  memo(id) {
    if (!this.objects.has(id)) this.objects.set(id, this.object(id));
    return this.objects.get(id);
  }

  /** Call when a newer pack replaced this one; waits for running use() calls. */
  async retire({ remove = true } = {}) {
    this.retired = true;
    this.remove = remove;
    if (!this.users) await this.dispose();
  }

  async dispose() {
    const { handle, path } = this;
    this.handle = null;
    this.path = null;
    if (handle) await handle.close().catch(() => {});
    if (path && this.remove) await unlink(path).catch(() => {});
  }
}

async function readRange(handle, offset, length) {
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, offset + done);
    if (!bytesRead) throw new Error("PACK_TRUNCATED");
    done += bytesRead;
  }
  return buffer;
}

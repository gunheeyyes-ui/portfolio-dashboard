// Low-memory JSONL reading. readFileSync(file, "utf8").split("\n") on a 50 MB
// file with Korean text needs ~200 MB of strings before the first JSON.parse;
// this keeps one small buffer and one line alive at a time.
import { closeSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, writeSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

const CHUNK_BYTES = 256 * 1024;
const NEWLINE = 0x0a;

/**
 * Feeds complete lines to `onRow(row, offset, bytes)`. Lines are split on
 * bytes, so a multi-byte character cut by a chunk boundary is never decoded in
 * halves. `bytes` is only valid during the callback.
 */
class LineScanner {
  constructor(onRow, onInvalid, chunkBytes) {
    this.onRow = onRow;
    this.onInvalid = onInvalid;
    this.buffer = Buffer.allocUnsafe(chunkBytes);
    this.start = 0;
    this.end = 0;
    this.base = 0;
  }

  // Returns the free tail of the buffer, making room first when it is full.
  free() {
    if (this.start > 0) {
      this.buffer.copyWithin(0, this.start, this.end);
      this.base += this.start;
      this.end -= this.start;
      this.start = 0;
    }
    if (this.end === this.buffer.length) {
      const larger = Buffer.allocUnsafe(this.buffer.length * 2);
      this.buffer.copy(larger, 0, 0, this.end);
      this.buffer = larger;
    }
    return { offset: this.end, length: this.buffer.length - this.end };
  }

  commit(bytesRead) {
    let searchFrom = this.end;
    this.end += bytesRead;
    const view = this.buffer.subarray(0, this.end);
    for (;;) {
      const newline = view.indexOf(NEWLINE, searchFrom);
      if (newline < 0) return;
      this.line(this.start, newline);
      this.start = newline + 1;
      searchFrom = this.start;
    }
  }

  finish() {
    if (this.end > this.start) this.line(this.start, this.end);
    this.start = this.end;
  }

  line(start, end) {
    const text = this.buffer.toString("utf8", start, end);
    if (!text.trim()) return;
    let row;
    try {
      row = JSON.parse(text);
    } catch {
      // Also covers a last line that is still being appended.
      this.onInvalid();
      return;
    }
    this.onRow(row, this.base + start, this.buffer.subarray(start, end));
  }
}

/** Streams a JSONL file synchronously. A missing file is an empty file. */
export function scanJsonlSync(filePath, onRow, { chunkBytes = CHUNK_BYTES } = {}) {
  let fd;
  try {
    fd = openSync(filePath, "r");
  } catch (error) {
    if (error.code === "ENOENT") return { invalidLines: 0 };
    throw error;
  }
  let invalidLines = 0;
  const scanner = new LineScanner(onRow, () => { invalidLines += 1; }, chunkBytes);
  try {
    for (;;) {
      const { offset, length } = scanner.free();
      const bytesRead = readSync(fd, scanner.buffer, offset, length, null);
      if (!bytesRead) break;
      scanner.commit(bytesRead);
    }
    scanner.finish();
  } finally {
    closeSync(fd);
  }
  return { invalidLines };
}

/** Same as scanJsonlSync, but yields to the event loop after every chunk. */
export async function scanJsonl(filePath, onRow, { chunkBytes = CHUNK_BYTES } = {}) {
  let handle;
  try {
    handle = await open(filePath, "r");
  } catch (error) {
    if (error.code === "ENOENT") return { invalidLines: 0 };
    throw error;
  }
  let invalidLines = 0;
  const scanner = new LineScanner(onRow, () => { invalidLines += 1; }, chunkBytes);
  try {
    for (;;) {
      const { offset, length } = scanner.free();
      const { bytesRead } = await handle.read(scanner.buffer, offset, length, null);
      if (!bytesRead) break;
      scanner.commit(bytesRead);
    }
    scanner.finish();
  } finally {
    await handle.close();
  }
  return { invalidLines };
}

/** `{ records, invalidLines }`, the shape the live trackers use. */
export function readJsonlRecordsSync(filePath) {
  const records = [];
  const { invalidLines } = scanJsonlSync(filePath, (row) => { records.push(row); });
  return { records, invalidLines };
}

// A process killed while rewriting leaves its copy (up to the full file size)
// behind. Every history file has one writer at a time, so any copy found is one.
function removeAbandonedCopies(filePath) {
  const directory = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}.`;
  try {
    for (const name of readdirSync(directory)) {
      if (name.startsWith(prefix) && /^\d+\.\d+\.tmp$/.test(name.slice(prefix.length))) rmSync(path.join(directory, name), { force: true });
    }
  } catch { /* the rewrite itself matters more */ }
}

/**
 * Replaces a JSONL file in one step (temporary file, then rename). Written in
 * pieces: joining 50 MB of rows first needs a second and a third copy in memory.
 */
export function writeJsonlRecordsSync(filePath, records, { chunkBytes = CHUNK_BYTES } = {}) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  removeAbandonedCopies(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const fd = openSync(tempPath, "w");
    try {
      let text = "";
      let buffer = Buffer.allocUnsafe(chunkBytes);
      // One reused buffer: hundreds of short-lived ones pile up before they are collected.
      const flush = () => {
        const length = Buffer.byteLength(text, "utf8");
        if (length > buffer.length) buffer = Buffer.allocUnsafe(length * 2);
        buffer.write(text, 0, "utf8");
        for (let written = 0; written < length;) written += writeSync(fd, buffer, written, length - written);
        text = "";
      };
      for (const record of records) {
        text += `${JSON.stringify(record)}\n`;
        if (text.length >= chunkBytes) flush();
      }
      flush();
    } finally {
      closeSync(fd);
    }
    renameSync(tempPath, filePath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

const DATE_PATTERN = /"signalDate":"(\d{4}-\d{2}-\d{2})"/g;

/**
 * The last two distinct signal dates of an append-only history file, found by
 * reading backwards from the end. Used to prove that an older index is still
 * exact for a given date without parsing the file.
 */
export async function lastSignalDates(filePath, { blockBytes = 256 * 1024, maxBytes = 16 * 1024 * 1024 } = {}) {
  let handle;
  try {
    handle = await open(filePath, "r");
  } catch {
    return [];
  }
  try {
    const dates = new Set();
    let end = (await handle.stat()).size;
    const limit = Math.max(0, end - maxBytes);
    let overlap = "";
    while (end > limit && dates.size < 2) {
      const start = Math.max(0, end - blockBytes);
      const block = Buffer.allocUnsafe(end - start);
      const { bytesRead } = await handle.read(block, 0, block.length, start);
      // latin1 keeps one character per byte; the key and the date are ASCII.
      const text = block.toString("latin1", 0, bytesRead) + overlap;
      for (const match of text.matchAll(DATE_PATTERN)) dates.add(match[1]);
      overlap = text.slice(0, 64);
      end = start;
    }
    return [...dates].sort().reverse().slice(0, 2);
  } finally {
    await handle.close();
  }
}

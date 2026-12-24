// Latest trading-halt / warning rows for the radar digest.
import { open } from "node:fs/promises";

import { MARKET_STATUS_FILE } from "./config.mjs";

// The file is append-only and holds about 95 KB per trading day, so the end of
// it is enough; reading all of it (4 MB and growing) is not.
const TAIL_BYTES = 512 * 1024;

/** Rows of `signalDate`, or of the newest earlier date that has any. */
export async function readMarketStatuses({ signalDate, file = MARKET_STATUS_FILE }) {
  let handle;
  try {
    handle = await open(file, "r");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - start), 0, size - start, start);
    const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
    if (start > 0) lines.shift();
    const rows = lines.flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    }).filter((row) => !signalDate || row.signalDate <= signalDate);
    const newest = rows.map((row) => row.signalDate).sort().at(-1);
    return rows.filter((row) => row.signalDate === newest);
  } finally {
    await handle.close();
  }
}

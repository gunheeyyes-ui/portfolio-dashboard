// Whether the market opens, asked of the broker once a day: it knows the holidays declared
// after the table of alerts/krx-calendar.mjs was written.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { kstDateTime } from "./alerts/krx-calendar.mjs";
import { OPEN_DAYS_FILE, hasKisKeys } from "./config.mjs";
import { kisGet } from "./kis-client.mjs";
import { readJsonFileSafe, structuredLog } from "./util.mjs";

const ASK_FROM = "07:30";

async function askBroker(date) {
  const data = await kisGet(
    "/uapi/domestic-stock/v1/quotations/chk-holiday",
    { BASS_DT: date.replaceAll("-", ""), CTX_AREA_NK: "", CTX_AREA_FK: "" },
    "CTCA0903R"
  );
  return data.output;
}

/** The rows of the broker as { "2026-12-31": false, "2027-01-04": true, ... }. */
function daysOf(rows) {
  const days = Object.fromEntries((Array.isArray(rows) ? rows : [])
    .filter((row) => /^\d{8}$/.test(row?.bass_dt) && /^[YN]$/.test(row.opnd_yn))
    .map((row) => [row.bass_dt.replace(/^(\d{4})(\d{2})/, "$1-$2-"), row.opnd_yn === "Y"]));
  // An answer covers weeks. One without an open day is broken and would stop every refresh.
  if (!Object.values(days).includes(true)) throw new Error("no open day in the answer");
  return days;
}

export function createOpenDays({ file, ask = askBroker, enabled = hasKisKeys, now = () => new Date(), log = structuredLog }) {
  let { askedOn = null, days = {} } = readJsonFileSafe(file) ?? {};
  let asking = null;

  function save() {
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ askedOn, days }), "utf8");
    renameSync(temp, file);
  }

  // A question that failed is not repeated the same day: until tomorrow the earlier answers
  // and the table have to do.
  async function askOnce(date) {
    try {
      days = { ...days, ...daysOf(await ask(date)) };
    } catch (error) {
      log("OPEN_DAYS_FAILED", { message: error.message });
    }
    try {
      save();
    } catch (error) {
      log("OPEN_DAYS_WRITE_FAILED", { message: error.message });
    }
  }

  return {
    /** What is known, for the `openDays` of the calendar. */
    days: () => days,
    /** Asks when it is morning and nobody has asked today; waits for the answer, never rejects. */
    async ensure() {
      const { date, time } = kstDateTime(now());
      if (askedOn !== date && time >= ASK_FROM && enabled()) {
        askedOn = date;
        asking = askOnce(date);
      }
      await asking;
    }
  };
}

export const openDays = createOpenDays({ file: OPEN_DAYS_FILE });

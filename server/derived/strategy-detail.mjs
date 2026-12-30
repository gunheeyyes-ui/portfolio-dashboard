// /api/strategy-validation/detail from per-record JSON fragments.
//
// Every stored record is written once as the constant part of a detail row;
// each strategy only stores which fragments its cohorts use. A request reads
// those ranges and joins them: no record is parsed in the main process.
import { haltedPriceKeys, mayBeHalted } from "../../market-integrity.js";
import { STRATEGY_HORIZONS } from "../../strategy-oos-registry.js";
import { buildStrategyDetail } from "../../strategy-oos-tracker.js";
import { rowKey } from "./oos-source.mjs";

function fragment(record) {
  return JSON.stringify({
    signalPrice: record?.signalPrice ?? null,
    entryDate: record?.entryDate ?? null,
    entryOpen: record?.entryOpen ?? null,
    status: record?.status ?? "MISSING",
    factors: record?.factors ?? null,
    live: record?.live ?? null,
    outcomes: Object.fromEntries(STRATEGY_HORIZONS.map((horizon) => [String(horizon), record?.outcomes?.[String(horizon)] ?? null]))
  }).slice(1);
}

const MISSING_FRAGMENT = fragment(null);

export function createDetailWriter(pack) {
  const index = new Map();
  const suspects = new Map();
  return {
    addRecord(row, slim) {
      if (mayBeHalted(row)) suspects.set(rowKey(row.signalDate, row.market, row.code), row);
      const bytes = Buffer.from(fragment(row));
      index.set(rowKey(row.signalDate, row.market, row.code), { slim, offset: pack.write(bytes), length: bytes.length });
    },
    finish(selections) {
      // Known only now that every record was seen: these get a fragment without results.
      for (const key of haltedPriceKeys([...index.values()].map(({ slim }) => slim))) {
        const row = { ...suspects.get(key), status: "HALTED", live: null, outcomes: {} };
        const slim = { ...index.get(key).slim, status: row.status, live: null, outcomes: {} };
        const bytes = Buffer.from(fragment(row));
        index.set(key, { slim, offset: pack.write(bytes), length: bytes.length });
      }
      const byStrategy = new Map();
      for (const selection of selections) {
        if (!byStrategy.has(selection.strategyId)) byStrategy.set(selection.strategyId, []);
        byStrategy.get(selection.strategyId).push(selection);
      }
      for (const [strategyId, scoped] of byStrategy) {
        const records = new Set();
        for (const selection of scoped) {
          for (const member of selection.members) {
            const found = index.get(rowKey(selection.signalDate, selection.market, member.code));
            if (found) records.add(found.slim);
          }
        }
        // The real builder decides order, names, ranks and averages.
        const { cohorts } = buildStrategyDetail([...records], scoped, { strategyId, limit: Infinity });
        pack.add(`strategy:${strategyId}`, cohorts.map(({ rows, ...cohort }) => ({
          market: cohort.market,
          head: `${JSON.stringify(cohort).slice(0, -1)},"rows":[`,
          rows: rows.map((row) => {
            const found = index.get(rowKey(cohort.signalDate, cohort.market, row.code));
            const lead = `${JSON.stringify({ code: row.code, name: row.name, strategyRank: row.strategyRank }).slice(0, -1)},`;
            return found ? [lead, found.offset, found.length] : [lead + MISSING_FRAGMENT];
          })
        })));
      }
    }
  };
}

const MERGE_GAP_BYTES = 32 * 1024;
const MAX_READ_BYTES = 1024 * 1024;

// Fragments of one day are neighbours, so nearby ranges become one read.
async function readFragments(pack, ranges) {
  const sorted = [...new Map(ranges.map((range) => [range[0], range])).values()].sort((a, b) => a[0] - b[0]);
  const reads = [];
  for (const [offset, length] of sorted) {
    const last = reads.at(-1);
    if (last && offset - last.end <= MERGE_GAP_BYTES && offset + length - last.start <= MAX_READ_BYTES) last.end = offset + length;
    else reads.push({ start: offset, end: offset + length });
  }
  const blocks = await Promise.all(reads.map(({ start, end }) => pack.read(start, end - start)));
  let current = 0;
  const found = new Map();
  for (const [offset, length] of sorted) {
    while (offset >= reads[current].end) current += 1;
    const from = offset - reads[current].start;
    found.set(offset, blocks[current].subarray(from, from + length));
  }
  return found;
}

export async function renderStrategyDetail(pack, { strategyId, market, limit }) {
  const id = `strategy:${strategyId}`;
  const cohorts = pack.has(id)
    ? (await pack.object(id)).filter((cohort) => market === "ALL" || cohort.market === market).slice(0, limit)
    : [];
  const ranges = cohorts.flatMap((cohort) => cohort.rows.filter((row) => row.length > 1).map(([, offset, length]) => [offset, length]));
  const fragments = await readFragments(pack, ranges);
  const parts = [Buffer.from(`${JSON.stringify({ strategyId, market }).slice(0, -1)},"cohorts":[`)];
  cohorts.forEach((cohort, position) => {
    parts.push(Buffer.from((position ? "," : "") + cohort.head));
    cohort.rows.forEach(([lead, offset], row) => {
      parts.push(Buffer.from((row ? "," : "") + lead));
      if (offset !== undefined) parts.push(fragments.get(offset));
    });
    parts.push(Buffer.from("]}"));
  });
  parts.push(Buffer.from("]}"));
  return Buffer.concat(parts);
}

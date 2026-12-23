// /api/simulation-v2 without re-reading history per request.
//
// Statistics do not depend on paging or filters, so the worker stores them once
// and stores every row as a ready JSON fragment; a page is spliced together
// from those. Only a custom capital/maxPositions needs (cheap) re-simulation.
import {
  SIM_V2_COHORTS,
  SIM_V2_PORTFOLIO_HORIZONS,
  buildSimulationV2ServerModel,
  simulatePortfolio
} from "../../simulation-v2-service.js";

const PAGE = 500;
const DEFAULT_CAPITAL = 100_000_000;
const DEFAULT_POSITIONS = 10;

/** Same normalisation as the route and the service had, in one place. */
export function simulationParams(params = {}) {
  const initialCapital = Math.max(1_000_000, Number(params.initialCapital ?? (params.capital || DEFAULT_CAPITAL)));
  const maxPositions = Math.min(50, Math.max(1, Number(params.maxPositions || DEFAULT_POSITIONS)));
  const limit = Number(params.limit || 100);
  return {
    cohort: String(params.cohort || "ALL"),
    regime: String(params.regime || "ALL"),
    offset: Math.max(0, Number(params.offset) || 0),
    limit: Math.min(500, Math.max(1, Number.isNaN(limit) ? 100 : limit)),
    initialCapital: Number.isFinite(initialCapital) ? initialCapital : DEFAULT_CAPITAL,
    maxPositions: Number.isFinite(maxPositions) ? Math.floor(maxPositions) : DEFAULT_POSITIONS
  };
}

// Rows that are not candidates only count in the health block.
function placeholderRecords({ others, dates }) {
  const shapes = [{}, { frozenConsensus: {} }, { entryDayOutcome: {} }, { frozenConsensus: {}, entryDayOutcome: {} }];
  const rows = others.flatMap((count, index) => new Array(count).fill(shapes[index]));
  // Enough placeholders exist for every date that has no candidate at all.
  const missing = dates.slice(0, rows.length);
  missing.forEach((signalDate, index) => { rows[index] = { ...rows[index], signalDate }; });
  return rows;
}

function portfolioRow(row) {
  const outcomesV2 = {};
  for (const horizon of SIM_V2_PORTFOLIO_HORIZONS) {
    const outcome = row.outcomesV2?.[String(horizon)];
    if (outcome) outcomesV2[horizon] = { netReturnPct: outcome.netReturnPct, targetTradingDate: outcome.targetTradingDate };
  }
  return {
    actual: row.actual, core: row.core, strong: row.strong,
    code: row.code, name: row.name, entryDate: row.entryDate,
    strategyCount: row.strategyCount, axisCount: row.axisCount,
    factors: { leaderRank: row.factors?.leaderRank, rs20: row.factors?.rs20 },
    outcomesV2
  };
}

/** Worker side: fills `pack` from the candidate rows. */
export function writeSimulationPack(pack, { simulation, candidates }, { state, indexData }) {
  const placeholderDates = new Set(simulation.dates);
  for (const row of candidates) placeholderDates.delete(row.signalDate);
  const input = {
    records: [...candidates, ...placeholderRecords({ others: simulation.others, dates: [...placeholderDates] })],
    selections: [
      ...simulation.selections,
      ...new Array(simulation.selectionCount - simulation.selections.length).fill({ strategyId: null })
    ],
    invalidLines: simulation.invalidLines,
    state,
    indexData
  };
  const model = buildSimulationV2ServerModel(input);
  pack.add("default", model, { gzip: true });

  const rows = [];
  const index = [];
  const total = model.meta.filteredRows;
  for (let offset = 0; offset < total; offset += PAGE) {
    const page = offset === 0 && total <= model.rows.length
      ? model.rows
      : buildSimulationV2ServerModel({ ...input, offset, limit: PAGE }).rows;
    for (const row of page) {
      const json = Buffer.from(JSON.stringify(row));
      const flags = SIM_V2_COHORTS.reduce((bits, cohort, bit) => bits | (row[cohort.id] === true ? 1 << bit : 0), 0);
      index.push([pack.write(json), json.length, flags, row.regime?.key ?? null]);
      rows.push(portfolioRow(row));
    }
  }
  const { meta, cohorts, portfolio, rows: _rows, ...head } = model;
  pack.add("head", head);
  pack.add("cohorts", cohorts);
  pack.add("portfolio", portfolio);
  pack.add("portfolio-rows", rows);
  pack.meta = { model: meta, index };
}

/** Main side: a page as a JSON Buffer (byte-identical to the full model). */
export async function renderSimulationPage(pack, params) {
  const { cohort, regime, offset, limit, initialCapital, maxPositions } = params;
  const bit = SIM_V2_COHORTS.findIndex((item) => item.id === cohort);
  const matches = pack.meta.index.filter(([, , flags, regimeKey]) =>
    (cohort === "ALL" || (bit >= 0 && (flags & (1 << bit)) !== 0))
    && (regime === "ALL" || regimeKey === regime));
  const page = matches.slice(offset, offset + limit);

  const custom = initialCapital !== DEFAULT_CAPITAL || maxPositions !== DEFAULT_POSITIONS;
  const raw = async (id) => (await pack.entry(id)).json.toString("utf8");
  const portfolio = custom
    ? JSON.stringify(simulatePortfolios(await pack.object("portfolio-rows"), { initialCapital, maxPositions }))
    : await raw("portfolio");
  const { latestSignalDate, note, totalCandidateRows, universeVersions } = pack.meta.model;
  const meta = JSON.stringify({ totalCandidateRows, filteredRows: matches.length, offset, limit, universeVersions, latestSignalDate, note });
  const prefix = `${(await raw("head")).slice(0, -1)},"meta":${meta},"cohorts":${await raw("cohorts")},"portfolio":${portfolio},"rows":[`;

  const parts = [Buffer.from(prefix)];
  const comma = Buffer.from(",");
  const bodies = await Promise.all(page.map(([o, l]) => pack.read(o, l)));
  bodies.forEach((body, position) => {
    if (position) parts.push(comma);
    parts.push(body);
  });
  parts.push(Buffer.from("]}"));
  return Buffer.concat(parts);
}

function simulatePortfolios(rows, options) {
  return Object.fromEntries(SIM_V2_COHORTS.map((cohort) => [cohort.id, Object.fromEntries(
    SIM_V2_PORTFOLIO_HORIZONS.map((horizon) => [String(horizon), simulatePortfolio(rows, { cohortId: cohort.id, horizon, ...options })])
  )]));
}

export function isDefaultSimulation(params) {
  return JSON.stringify(params) === JSON.stringify(simulationParams());
}

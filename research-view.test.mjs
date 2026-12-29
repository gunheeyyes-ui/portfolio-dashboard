import assert from "node:assert/strict";
import test from "node:test";
import { cell, fullDay, gapCell, gateMissingDays, gateReasons, missingTradingDays, nameCell, pct2, returnCell, strategyName } from "./public/research-view.js";
import { enabledStrategies } from "./strategy-oos-registry.js";

test("every strategy gets its own name without the old abbreviations", () => {
  const names = enabledStrategies().map((s) => strategyName(s.displayName));
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.doesNotMatch(name, /Leader|Scout|Ranking|TOP|RS\d|Risk|Stab|[≤≥]|\+$| · /, name);
});

test("missing numbers stay a dash and signs follow the market colours", () => {
  assert.equal(pct2(null), "-");
  assert.equal(pct2(0), "0%");
  assert.equal(pct2(-0.004), "0%");
  assert.match(returnCell("수익", -0.004), /class="flat">0%/);
  assert.equal(pct2(-3.756), "-3.76%");
  assert.match(returnCell("수익", 1.5), /class="up">\+1\.50%/);
  assert.match(returnCell("수익", -1.5), /class="down">-1\.50%/);
  assert.match(returnCell("수익", 0), /class="flat"/);
  assert.equal(returnCell("수익", null), '<td data-label="수익">-</td>');
});

test("text from data files is escaped", () => {
  assert.doesNotMatch(nameCell({ id: "<u>", name: "<b>\"" }, { note: "<i>", detail: true }), /<b>|<i>|<u>/);
  assert.doesNotMatch(cell("수익", "<b>", { note: "<i>" }), /<b>|<i>/);
});

test("audit codes read as one plain reason each", () => {
  assert.deepEqual(gateReasons(["MISSING_OOS", "MISSING_OOS_SNAPSHOTS", "NEW_CODE"]), ["실전 기록이 빠진 거래일이 있음", "NEW_CODE"]);
});

test("a difference between two returns is written in percentage points", () => {
  assert.match(gapCell("시장 대비", 4.229), /class="up">\+4\.23%p/);
  assert.equal(gapCell("시장 대비", null), '<td data-label="시장 대비">-</td>');
});

test("tables show the plain strategy name, never its id or its old name", () => {
  const strategy = { id: "LEADER_A_AND_RS90", name: "Leader A + RS90" };
  for (const html of [nameCell(strategy), nameCell(strategy, { detail: true })]) {
    assert.match(html, />주도력 A \+ 상대강도 90 이상</);
    assert.doesNotMatch(html, /LEADER_A_AND_RS90|Leader|title=/);
  }
});

test("missing days are trading days, and an unknown calendar is never zero days", () => {
  assert.equal(missingTradingDays(["2026-09-15", "2026-09-24", "2026-12-25"]), 1);
  assert.equal(missingTradingDays(["2026-12-28", "2027-01-04"]), null);
  assert.equal(gateMissingDays({ reasons: ["MISSING_OOS_SNAPSHOTS"], missingDates: ["2026-09-15"] }), 1);
  assert.equal(gateMissingDays({ reasons: ["AUDIT_OR_LIVE_CALENDAR_UNAVAILABLE"], missingDates: [] }), null);
});

test("dates of the past data keep their year", () => {
  assert.equal(fullDay("2024-09-19"), "2024년 9월 19일");
  assert.equal(fullDay(null), "-");
});

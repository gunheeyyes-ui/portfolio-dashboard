import test from "node:test";
import assert from "node:assert/strict";
import { dayText, momentText, pct, pctTone } from "./public/lib/format.js";

test("times are Korean time with 오전 and 오후 on every runtime", () => {
  assert.equal(momentText("2026-12-29T07:03:00Z"), "12월 29일 오후 4:03");
  assert.equal(momentText("2026-12-29T02:45:00Z"), "12월 29일 오전 11:45");
  assert.equal(momentText("2026-12-31T15:00:00Z"), "1월 1일 오전 12:00");
  assert.equal(momentText("2026-12-29T03:05:00Z"), "12월 29일 오후 12:05");
  assert.equal(momentText(null), "-");
  assert.equal(momentText("nonsense"), "-");
  assert.equal(dayText("20261229"), "12월 29일");
  assert.equal(dayText("2026-12-29"), "12월 29일");
});

test("a change that rounds to zero has no sign and no colour", () => {
  assert.deepEqual([0, 0.04, -0.04].map((value) => [pct(value), pctTone(value)]), Array(3).fill(["0%", "flat"]));
  assert.deepEqual([pct(1.25), pct(-0.05), pct(null)], ["+1.3%", "-0.1%", "-"]);
});

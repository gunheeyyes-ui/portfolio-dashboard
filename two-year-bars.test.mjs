import assert from "node:assert/strict";
import { test } from "node:test";
import { withRecentBars } from "./server/market-data.mjs";

const bar = (date, close) => ({ date, close });
const cached = [bar("20270104", 100), bar("20270105", 110), bar("20270106", 150)];

test("a price kept from the middle of a session gives way to the close", () => {
  const rows = withRecentBars(cached, [bar("20270105", 110), bar("20270106", 205), bar("20270107", 210)]);
  assert.deepEqual(rows.map(({ date, close }) => [date, close]), [["20270104", 100], ["20270105", 110], ["20270106", 205], ["20270107", 210]]);
  assert.equal(cached[2].close, 150, "the cached rows stay as they are");
});

test("without newer bars the cached ones are used; after a split they are not", () => {
  assert.equal(withRecentBars(cached, null), cached);
  assert.equal(withRecentBars(cached, []), cached);
  assert.equal(withRecentBars(cached, [bar("20270105", 55), bar("20270106", 102)]), null, "another basis");
  assert.equal(withRecentBars(cached, [bar("20270107", 210)]), null, "nothing to compare with");
});

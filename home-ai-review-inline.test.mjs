import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { renderDetail, renderShortlistRow } from "./public/index-entry-review-core.js";

const read = (path) => readFileSync(new URL(`./public/${path}`, import.meta.url), "utf8");
const base = { code: "000001", name: "테스트", market: "KOSPI", strategyCount: 5, axisCount: 3 };

test("AI and freshness have their own slots, so late answers never re-render a row", () => {
  const row = renderShortlistRow({ ...base, coreCandidate: true });
  assert.match(row, /data-slot="ai"/);
  assert.match(row, /data-slot="why"/);
  const detail = renderDetail({ ...base, coreCandidate: true }, { aiHtml: "<h3>AI 검토</h3>" });
  assert.match(detail, /data-slot="detail-why"/);
  assert.match(detail, /data-slot="detail-ai"><h3>AI 검토<\/h3>/);
});

test("the review is part of the detail view, not a dialog", () => {
  const source = read("home-ai-review.js");
  for (const label of ["좋게 보는 이유", "나쁘게 보는 이유", "위험", "이러면 틀린 판단"]) assert.ok(source.includes(`<dt>${label}</dt>`), label);
  assert.doesNotMatch(source, /dialog|document\./);
});

test("home modules pass rows to each other instead of reading the page back", () => {
  for (const path of ["index-entry-review.js", "index-entry-review-core.js", "home-ai-review.js", "home-candidate-freshness.js", "home-explorer.js", "app.js"]) {
    const source = read(path);
    assert.doesNotMatch(source, /MutationObserver|\.children\[/, path);
    assert.doesNotMatch(source, /"\/api\/market-screener/, path);
  }
});

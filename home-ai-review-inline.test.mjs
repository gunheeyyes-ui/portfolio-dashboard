import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { renderShortlistRow } from "./public/index-entry-review-core.js";

const read = (path) => readFileSync(new URL(`./public/${path}`, import.meta.url), "utf8");
const css = read("home-entry-compact.css");
const base = { code: "000001", name: "테스트", market: "KOSPI", strategyCount: 5, axisCount: 3 };

test("AI and freshness have their own slot inside the candidate cell", () => {
  const firstCell = renderShortlistRow({ ...base, coreCandidate: true }).match(/<td[\s\S]*?<\/td>/)[0];
  assert.match(firstCell, /data-slot="ai"/);
  assert.match(firstCell, /data-slot="freshness"/);
});

test("the repeated core badge is hidden while strong stays visible", () => {
  assert.match(renderShortlistRow({ ...base, coreCandidate: true }), /home-entry-tags core/);
  assert.match(renderShortlistRow({ ...base, strongCandidate: true }), /home-entry-tags strong[\s\S]*⭐강한/);
  assert.match(css, /\.home-entry-tags\.core \.home-entry-badge[\s\S]*?display: none/);
  assert.doesNotMatch(css, /\.home-entry-tags\.strong[^{]*\{[^}]*display: none/);
});

test("home modules pass rows to each other instead of reading the page back", () => {
  for (const path of ["index-entry-review.js", "index-entry-review-core.js", "home-ai-review.js", "home-candidate-freshness.js", "home-explorer.js", "app.js"]) {
    const source = read(path);
    assert.doesNotMatch(source, /MutationObserver|\.children\[/, path);
    assert.doesNotMatch(source, /"\/api\/market-screener/, path);
  }
});

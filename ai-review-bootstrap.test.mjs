import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const homePage = read("./public/index-entry-review.js");
const homeCandidates = read("./public/home-candidates.js");
const homeAiReview = read("./public/home-ai-review.js");
const homeFreshness = read("./public/home-candidate-freshness.js");

test("the home shortlist is selected in one place, and freshness and AI review only decorate it", () => {
  assert.match(homeCandidates, /buildStrategyCandidates\(/);
  assert.match(homeCandidates, /buildEntryReviewCandidates\(/);
  assert.match(homeCandidates, /filter\(\(row\) => row\.coreCandidate \|\| row\.strongCandidate\)/);
  assert.match(homePage, /buildHomeEntryCandidates\(/);
  for (const source of [homePage, homeAiReview, homeFreshness]) {
    assert.doesNotMatch(source, /buildStrategyCandidates|buildEntryReviewCandidates|rankMarketRowsV2/);
  }
});

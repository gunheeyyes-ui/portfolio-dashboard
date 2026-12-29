import test from "node:test";
import assert from "node:assert/strict";
import { STRATEGY_REGISTRY } from "./public/strategy-oos-registry.js";
import { CONSENSUS_STRATEGIES } from "./public/strategy-consensus-cohorts.js";
import { plainWords, reboundState, reboundStep, strategyName, strategyRule } from "./public/lib/words.js";

const strategies = [...STRATEGY_REGISTRY, ...CONSENSUS_STRATEGIES];

test("every strategy gets its own name without shorthand", () => {
  const names = strategies.map(strategyName);
  assert.equal(new Set(names).size, strategies.length);
  for (const name of names) {
    const rest = name.replace(/\((CAFE|MTT)\)/g, "").replace(/주도력 (A나 B|[AB])/g, "");
    assert.doesNotMatch(rest, /[A-Za-z·①-⑤]|낙주|수급|정찰|대조군|진입후보|종합/, name);
  }
});

test("a rule line never repeats the name", () => {
  for (const strategy of strategies) assert.notEqual(strategyRule(strategy), strategyName(strategy));
});

test("one name per idea across pages", () => {
  assert.equal(plainWords("좋은종목 반등"), "주도주 반등");
  assert.equal(plainWords("깊은낙폭 회복"), "깊은 하락 뒤 회복");
  assert.equal(plainWords("종합 분할후보"), "분할 후보");
  assert.equal(plainWords("⭐ 강한 · SL5"), "강한, SL5");
  assert.equal(reboundStep("정찰병 1주"), "1주만 시험 매수");
  assert.equal(reboundState({ confirmation: { reboundState: { key: "ready" } } }).label, "반등 1차 후보");
  assert.equal(reboundState(undefined).label, "계산 못 함");
});

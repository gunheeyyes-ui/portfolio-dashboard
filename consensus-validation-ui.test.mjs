import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixedPct, fixedPoints, rankingVerdict, strategyVerdict } from "./public/lib/validation.js";
import { GROUP_NAMES, strategyName, strategyRule } from "./public/lib/words.js";
import { CONSENSUS_STRATEGIES } from "./public/strategy-consensus-cohorts.js";
import { enabledStrategies } from "./public/strategy-oos-registry.js";

const html = readFileSync(new URL("./public/strategy-validation.html", import.meta.url), "utf8");
const js = readFileSync(new URL("./public/strategy-validation.js", import.meta.url), "utf8");
const rankingHtml = readFileSync(new URL("./public/ranking-validation.html", import.meta.url), "utf8");
const rankingJs = readFileSync(new URL("./public/ranking-validation.js", import.meta.url), "utf8");
const simulatorHtml = readFileSync(new URL("./public/simulator.html", import.meta.url), "utf8");
const simulatorJs = readFileSync(new URL("./public/simulator-strategy-candidates.js", import.meta.url), "utf8");

test("strategy validation exposes a dedicated consensus-only scope", () => {
  assert.match(js, /strategies\.filter\(\(row\) => row\.group === state\.scope\)/);
  assert.match(js, /기본 \$\{baseCount\}개, 전략과 계열 수 \$\{consensusCount\}개/);
  for (const [id, name] of Object.entries(GROUP_NAMES)) {
    assert.match(html, new RegExp(`data-scope="${id}"[^>]*>${name}<`));
  }
});

test("ranking verdict repeats the table figures and says when average and median disagree", () => {
  const block = (n, averageReturnPct, medianReturnPct) => ({ 5: { n, averageReturnPct, medianReturnPct } });
  const { headline, notes } = rankingVerdict({
    "1": block(148, 0.36495, -0.998), "2~3": block(298, -0.023, -0.29), "4~5": block(296, -0.171, -1.13),
    "6~10": block(740, -0.076, -0.84), "11~30": block(2961, -0.354, -1.33), "31+": block(10912, -1.199, -1.84)
  }, 5);
  assert.equal(headline.replace(/\u00a0/g, " "), "5거래일 뒤, 반등 우선 1위 종목은 평균 +0.36%, 30위 밖은 -1.2%였습니다.");
  assert.match(notes[0], /1위의 중앙값은 -1%로 평균과 방향이 다릅니다/);
  assert.match(notes[1], /4~5위는 -0.17%, 6~10위는 -0.08%/);
  assert.equal(notes.length, 2);
});

test("ranking verdict warns about thin samples and does not invent a result", () => {
  const block = (n, value) => ({ 10: { n, averageReturnPct: value, medianReturnPct: value } });
  assert.match(rankingVerdict({ "1": block(2, 1), "31+": block(151, -1) }, 10).notes[0], /1위 기록이 2건뿐/);
  const waiting = rankingVerdict({ "1": block(0, null), "31+": block(0, null) }, 10, "2026-12-29");
  assert.match(waiting.headline, /12월 29일에 기록한 순위는 10거래일 뒤 결과가 아직 확정되지 않았습니다/);
});

test("strategy verdict counts winners, skewed winners and thin samples of the visible rows", () => {
  const row = (n, avgReturnPct, medianReturnPct, avgExcessReturnPct) => ({ horizons: { 10: { cohorts: { n, avgReturnPct, medianReturnPct, avgExcessReturnPct } } } });
  const { headline, notes } = strategyVerdict([row(126, 1, -1, 2), row(5, 3, 2, 1), row(80, -1, -1, 1), row(0, null, null, null)], "cohorts", "전체 전략");
  assert.equal(headline, "10거래일 뒤, 결과가 나온 전체 전략 3개 가운데 평균 수익이 난 것은 2개, 시장 평균보다 나았던 것은 3개였습니다.");
  assert.match(notes[0], /2개 중 1개는 중앙값이 마이너스/);
  assert.match(notes[1], /2개 중 1개는 기록이 50묶음 미만/);
  assert.match(notes[2], /나머지 1개는 아직 결과가 없습니다/);
});

test("strategy verdict counts thin samples in the view on screen", () => {
  const block = (n) => ({ n, avgReturnPct: 1, medianReturnPct: 1, avgExcessReturnPct: 1 });
  const rows = [{ horizons: { 10: { cohorts: block(39), trades: block(66), sampleGrade: { key: "comparable" } } } }];
  assert.match(strategyVerdict(rows, "cohorts", "대표 전략").notes[0], /1개는 기록이 50묶음 미만/);
  assert.deepEqual(strategyVerdict(rows, "trades", "대표 전략").notes, []);
  rows[0].horizons[10].trades = block(45);
  assert.match(strategyVerdict(rows, "trades", "대표 전략").notes[0], /1개는 기록이 50건 미만/);
  assert.match(js, /return sampleCount\(strategy\) >= ENOUGH_RECORDS;/);
});

test("figures show zero without a sign and differences in points", () => {
  assert.equal(fixedPct(-0.001), "0%");
  assert.equal(fixedPct(1.2), "+1.20%");
  assert.equal(fixedPoints(-0.24), "-0.24%p");
  assert.equal(fixedPoints(null), "-");
});

test("every strategy name and rule reads without shorthand", () => {
  const strategies = [...enabledStrategies(), ...CONSENSUS_STRATEGIES];
  const names = strategies.map(strategyName);
  assert.equal(new Set(names).size, strategies.length);
  for (const text of [...names, ...strategies.map(strategyRule)]) {
    assert.doesNotMatch(text, /Leader|\bRS|Ranking|Scout|Risk|Stab|TOP|flag|낙폭 |상위 N|·|진입후보|실제 ?진입/, text);
  }
});

test("a failed request puts the choices back and leaves the note until the next answer", () => {
  for (const [source, page] of [[js, html], [rankingJs, rankingHtml]]) {
    assert.match(page, /class="failure" id="loadFailure" role="alert" hidden/);
    assert.equal(source.match(/clearFailure\(\);/g).length, 1);
    assert.match(source, /state\.data = data;\s+clearFailure\(\);/);
    assert.doesNotMatch(source, /error\.message/);
  }
  assert.match(js, /state\.market = state\.data\.market;/);
  assert.match(rankingJs, /Object\.assign\(state, state\.shown\);/);
});

test("ranking validation says whose ranking it is", () => {
  assert.match(rankingHtml, /<p class="lead">후보 화면의 반등 우선 순위/);
  assert.match(rankingHtml, /주도 순위와는 다릅니다/);
  assert.match(rankingHtml, /반등 매수 단계별/);
  assert.match(rankingJs, /reboundStep\(row\.scoutStatus\)/);
});

test("validation pages use the shared up and down colours", () => {
  for (const source of [js, rankingJs]) {
    assert.match(source, /toneClass\(round2\(value\)\)/);
    assert.doesNotMatch(source, /good-score|bad-score/);
  }
});

test("simulator exposes high-consensus filters while preserving the legacy ACTIONABLE ledger", () => {
  assert.match(simulatorHtml, /data-strategy-filter="five-three"/);
  assert.match(simulatorHtml, /data-strategy-filter="four-actionable"/);
  assert.match(simulatorHtml, /data-strategy-filter="leader-rs-three"/);
  assert.match(simulatorJs, /state\.filter === "five-three"/);
  assert.match(simulatorJs, /state\.filter === "four-actionable"/);
  assert.match(simulatorHtml, /옛 방식 기록은 진입판정만 따름/);
  assert.match(simulatorHtml, /진입판정을 통과한 종목만 기록하며/);
  assert.match(simulatorJs, /옛 방식 기록은 진입판정을 통과한 종목만 삽니다/);
  assert.match(simulatorHtml, /신호 뒤에 얼마나 올랐나/);
  assert.match(simulatorHtml, /처음 만든 모의 장부입니다[\s\S]*비교하려고 남겨 두었습니다/);
});

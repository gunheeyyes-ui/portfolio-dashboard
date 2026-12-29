import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const json = JSON.parse(readFileSync(new URL("./public/historical-backtest-107.json", import.meta.url), "utf8"));
const html = readFileSync(new URL("./public/historical-backtest-107.html", import.meta.url), "utf8");
const script = readFileSync(new URL("./public/historical-backtest-107.js", import.meta.url), "utf8");
const live = readFileSync(new URL("./public/strategy-paper-lab.html", import.meta.url), "utf8");

test("historical research snapshot has a full 107 strategy by four horizon comparison", () => {
  assert.equal(json.accounts.length, 107);
  assert.equal(json.universe, 200);
  assert.equal(json.rawObservations, 90909);
  assert.equal(json.completeObservations, 86709);
  assert.equal(json.observedEnd, "20260714");
  assert.equal(json.testStart, "20251024");
  assert.ok(json.accounts.every((a) => ["3","5","10","20"].every((h) =>
    ["train","test","full"].every((p) => a.holds[h]?.[p] && typeof a.holds[h][p].trades === "number"))));
  assert.ok(json.caveats.some((t) => /survivor bias/i.test(t)));
});

test("the historical UI explicitly distinguishes biased retrospective results from live OOS", () => {
  assert.match(html, /지난 자료로 다시 계산한 연구용 값이며 실전 기록이 아닙니다/);
  assert.match(html, /지금 명단으로 고른 200종목만 써서 결과가 크게 치우쳐 있습니다/);
  assert.match(html, /진짜 실전 기록이나 독립된 시험이 아닙니다/);
  assert.match(html, /실제로 벌 수 있는 수익으로 보면 안 됩니다/);
  assert.match(script, /실제로 벌 수 있던 수익이 아닙니다/);
  assert.match(script, /거래가 20건 이상인/);
  assert.match(script, /매수 추천 순위가 아닙니다/);
  assert.match(live, /historical-backtest-107.html/);
});

test("zero-trade historical cohorts remain zero samples, not proven winning strategies", () => {
  const cafe = json.accounts.find((a) => a.id === "CAFE");
  assert.ok(cafe);
  assert.equal(cafe.matched, 0);
  assert.equal(cafe.holds["10"].test.trades, 0);
  assert.equal(cafe.holds["10"].test.pct, 0);
});

test("the periods are named by the dates in the snapshot", () => {
  const month = (date) => `${date.slice(0, 4)}.${Number(date.slice(4, 6))}`;
  const labels = { train: `${month(json.observedStart)}~${month(json.trainEnd)}`, test: `${month(json.testStart)}~${month(json.observedEnd)}` };
  for (const [period, label] of Object.entries(labels)) {
    assert.ok(html.includes(`data-period="${period}" type="button" aria-pressed="${period === "test"}">${label}<`), label);
    assert.ok(script.includes(`${period}: "${label}"`), label);
  }
});

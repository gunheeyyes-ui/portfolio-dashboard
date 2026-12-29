import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the stock lists load both markets in one request and choose the market on the page", () => {
  const leader = read("./public/leader.js");
  const scout = read("./public/scout.js");
  const strategies = read("./public/strategies.js");
  const frame = read("./public/lib/ranking-page.js");

  assert.match(leader, /api\/leader\?market=ALL/);
  assert.match(scout, /api\/scout\?market=ALL/);
  assert.match(strategies, /api\/strategies\?market=ALL/);
  assert.equal(frame.match(/fetchJson\(/g).length, 1);
  assert.match(frame, /market-row/);
  const marketPick = frame.match(/pickOne\("#marketPick"[\s\S]*?\n  \}\);/)[0];
  assert.doesNotMatch(marketPick, /load\(|fetch/);
});

test("ranking terms are explained in one place that starts closed", () => {
  for (const page of ["leader", "scout", "strategies"]) {
    const html = read(`./public/${page}.html`);
    assert.equal(html.match(/<details class="help">/g).length, 1);
    assert.doesNotMatch(html.match(/<thead>[\s\S]*<\/thead>/)[0], /<small/);
  }
});

test("simulator shows drawdown and explicit three-day move", () => {
  const simulator = read("./public/simulator.js");
  assert.match(simulator, /data-label="2년 고점 대비">\$\{pct\(row\.drawdownFromHighPct\)\}/);
  assert.match(simulator, /data-label="3일 등락"[^>]*>\$\{pct\(row\.changeRate3d\)\}/);
});

test("strategy candidates expose an explicit non-performance review order", () => {
  const strategies = read("./public/strategies.js");
  assert.match(strategies, /strategyCount\(b\) - strategyCount\(a\)/);
  assert.match(read("./public/strategies.html"), /통과한 조건이 많은 순서이며 수익률 순위가 아닙니다/);
  assert.match(strategies, /initialSort: \{ sortKey: "rank", sortDirection: "asc" \}/);
  assert.match(strategies, /개 통과/);
});

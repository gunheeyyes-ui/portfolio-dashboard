import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./public/simulator.html", import.meta.url), "utf8");
const sim = readFileSync(new URL("./public/simulator.js", import.meta.url), "utf8");
const paper = readFileSync(new URL("./public/paper-auto.js", import.meta.url), "utf8");
const words = readFileSync(new URL("./public/lib/words.js", import.meta.url), "utf8");

test("simulator answers the owner's questions in order and folds the reference parts at the end", () => {
  const open = ["accounts", "queued", "today", "holdings", "trades"].map((id) => html.indexOf(`<section class="panel" id="${id}">`));
  const folded = ["evidence", "rules", "old"].map((id) => html.indexOf(`<details class="panel fold" id="${id}">`));
  const order = [...open, ...folded];
  assert.ok(order.every((position) => position > 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("today's list says how many stocks there are and never hides one that passed the verdict", () => {
  assert.match(sim, /all\.filter\(\(row, index\) => index < state\.shown \|\| row\.actualEntry\)/);
  assert.match(sim, /`모두 \$\{rows\.length\}종목입니다/);
  assert.match(sim, /todayStatus\(all\)/);
  assert.match(sim, /basisText\(\{ dataMode, marketDataAsOf, asOf: pricedAt \}\)/, "the same words for its basis as on the first page");
});

test("failure notes name what is missing, keep server texts off the page, and say when old data is shown", () => {
  const sources = ["simulator-view.js", "simulator.js", "simulator-v2.js", "paper-auto.js", "market-integrity-ui.js", "simulator-strategy-candidates.js"]
    .map((name) => readFileSync(new URL(`./public/${name}`, import.meta.url), "utf8"));
  for (const source of sources) assert.doesNotMatch(source, /error\.message/);
  assert.match(sources[0], /불러오지 못했습니다\. 위쪽 새로고침을 눌러 주세요\./);
  assert.match(sources[0], /앞서 받은 자료입니다/);
  for (const id of ["accountsFailure", "todayFailure", "evidenceFailure", "rulesFailure", "healthFailure", "integrityFailure", "oldFailure"]) {
    assert.match(html, new RegExp(`<p class="failure" id="${id}" role="alert" hidden>`));
    assert.ok(sources.some((source) => source.includes(`clearFailure("#${id}")`)), id);
  }
});

test("simulator clearly separates current signals, held positions, and closed history", () => {
  assert.match(html, /<h2>오늘 검토할 후보<\/h2>/);
  assert.match(html, /<h2 id="holdingsTitle" tabindex="-1">지금 들고 있는 종목<\/h2>/);
  assert.match(html, /오늘 새로 살 후보가 아닙니다/);
  assert.match(html, /연습 계좌가 다음 거래일에 살 것/);
  assert.match(html, /<h2>최근에 판 종목<\/h2>/);
  assert.match(html, /옛 방식으로 끝난 거래/);
  assert.doesNotMatch(html, /실제진입/);
});

test("old ledger labels actionable signals separately from existing holdings", () => {
  assert.match(sim, /`오늘 \$\{entryCount\(\)\}`/);
  assert.match(sim, /source === "holding"/);
  assert.match(sim, /진입판정 \$\{rows\.length\}종목\$\{held \? `\(보유 \$\{held\} 포함\)` : ""\}/);
  assert.match(sim, /이미 들고 있는 종목과는 별개/);
  assert.match(sim, /data-label="산 날과 산 값">\$\{day\(row\.entryDate\)\}/);
  assert.doesNotMatch(sim, /실제진입/);
});

test("manual recording stays in the old ledger section and still asks the server to record", () => {
  assert.ok(html.indexOf('id="recordBtn"') > html.indexOf('id="old"'));
  assert.match(sim, /loadSimulation\(\{ record: true, force: true \}\)/);
  assert.match(sim, /params\.set\("record", "1"\)/);
});

test("paper account rows distinguish held queued and closed states", () => {
  assert.match(words, /actual: \["진입판정"/);
  assert.match(paper, /이미 산 종목이며 오늘 새로 살 후보가 아닙니다/);
  assert.match(paper, /다음 거래일을 기다리는 주문/);
  assert.match(paper, /이미 끝난 거래/);
  assert.doesNotMatch(paper, /실제진입/);
});

test("accounts are compared by cumulative return, best first", () => {
  assert.match(paper, /Number\(b\.summary\?\.totalReturnPct \?\? -Infinity\) - Number\(a\.summary\?\.totalReturnPct \?\? -Infinity\)/);
});

test("the word list tells the core-free account and the entry axis apart from their namesakes", () => {
  assert.match(html, /<dt>강한 후보<\/dt><dd>[^<]*모의 계좌의 강한 후보는 핵심 후보를 빼고/);
  assert.match(html, /<dt>계열 수<\/dt><dd>[^<]*매매 신호, 반등 자리/);
  assert.match(words, /strong: \["강한 후보\(핵심 제외\)"/);
});

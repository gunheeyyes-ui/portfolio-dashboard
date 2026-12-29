import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const pages = ["leader", "scout", "strategies"].map((name) => ({
  name, html: read(`./public/${name}.html`), js: read(`./public/${name}.js`)
}));
const css = read("./public/css/leader.css");
const frame = read("./public/lib/ranking-page.js");

test("the three stock lists share one stylesheet and one frame", () => {
  for (const { html, js } of pages) {
    assert.match(html, /href="\/ui\.css"/);
    assert.match(html, /href="\/css\/leader\.css"/);
    assert.match(html, /<table class="tbl stack ranking[ "]/);
    assert.match(js, /^rankingPage\(\{$/m);
    assert.doesNotMatch(html, /mobile-(compact-ranking|top-nav)/);
  }
});

test("every heading has its cell", () => {
  for (const { name, html, js } of pages) {
    const headings = html.match(/<thead>[\s\S]*<\/thead>/)[0].match(/<th[ >]/g).length;
    const cells = js.match(/function renderCells[\s\S]*?\n\}/)[0].match(/^    cell\(/gm).length;
    assert.equal(headings, cells + 4, name); // rank, stock, price, open button
    assert.match(html, new RegExp(`colspan="${headings}"`));
  }
});

test("a phone card shows three figures and the opened row has the rest", () => {
  assert.match(css, /td\[data-label\]:not\(\.core\) \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 1299px\) \{\s*\.tbl\.ranking \.extra \{ display: none; \}/);
  assert.match(frame, /aria-expanded=/);
  for (const { name, js } of pages) {
    const [cells, detail] = js.split("function renderDetail");
    const all = [...cells.matchAll(/^    cell\(["`]([^"`$]+?)(?: \$\{.*?\}개)?["`],(.*)$/gm)];
    assert.equal(all.filter(([, , rest]) => rest.includes("core: true")).length, 3, name);
    for (const [, label, rest] of all) {
      if (!rest.includes("core: true")) assert.ok(detail.includes(`"${label}"`), `${name}: ${label} is missing from the opened row`);
    }
  }
});

test("a row opens as a whole and leads to Naver only from inside", () => {
  assert.match(frame, /event\.target\.closest\("tr\[data-code\]"\)/);
  assert.doesNotMatch(frame, /stockLink/);
  assert.equal(frame.match(/naverStockUrl\(row\.code\)/g).length, 1);
  assert.match(frame, /open \? ` aria-controls=/);
});

test("each market starts with 30 stocks, after filter, search and sort", () => {
  assert.match(frame, /const PAGE_ROWS = 30;/);
  assert.match(frame, /rows: visibleRows\(market\)/);
  assert.match(frame, /rows\.slice\(0, shown\)/);
});

test("a failed refresh stays on screen until the next good answer", () => {
  for (const { html } of pages) assert.match(html, /<p id="rankingFailure" class="failure" role="alert" hidden><\/p>/);
  assert.equal(frame.match(/failure\.hidden = true/g).length, 1);
  assert.match(frame, /state\.data = await fetchJson\(.*\);\s*failure\.hidden = true;/);
  assert.doesNotMatch(frame, /error\.message/);
});

test("headers and the phone sort control share one two-way sort", () => {
  assert.match(frame, /button\.addEventListener\("click", \(\) => sortBy\(button\.dataset\.sort\)\)/);
  assert.match(frame, /sortPick\.addEventListener\("change", \(\) => sortBy\(sortPick\.value\)\)/);
  assert.match(frame, /state\.sortDirection = state\.sortDirection === "desc" \? "asc" : "desc"/);
  assert.match(frame, /setAttribute\("aria-sort"/);
  for (const { html } of pages) {
    assert.match(html, /id="sortPick"/);
    assert.match(html, /id="sortDirection"/);
    for (const [heading] of html.matchAll(/<th[^>]*><button class="sort"[^>]*>/g)) assert.match(heading, /aria-sort="/);
  }
});

test("the four parts of the leader score can be sorted by at any width", () => {
  const [leader] = pages;
  const select = leader.html.match(/<select id="sortPick"[\s\S]*?<\/select>/)[0];
  for (const key of ["trendScore", "relativeStrengthScore", "highRetentionScore", "persistenceScore"]) {
    assert.match(select, new RegExp(`<option value="${key}">`));
    assert.match(leader.js, new RegExp(`^  ${key}: \\[`, "m"));
  }
  assert.match(leader.html, /class="sort-pick always"/);
  assert.match(css, /\.sort-pick\.always \{ display: flex; \}/);
});

test("the distance from a high sorts as shown, deepest fall first", () => {
  const [, scout, strategies] = pages;
  for (const { js } of [scout, strategies]) assert.doesNotMatch(js, /Math\.abs/);
  assert.match(scout.js, /ascendingFirst: \[.*"drawdownFromHighPct"\]/);
  assert.match(strategies.js, /ascendingFirst: \[.*"drawdown"\]/);
  assert.match(frame, /많이 내린 것부터/);
});

test("the strategy page ranks both markets together", () => {
  const [leader, scout, strategies] = pages;
  assert.match(strategies.js, /mergeMarkets: true/);
  for (const { js } of [leader, scout]) assert.doesNotMatch(js, /mergeMarkets/);
});

test("names come from the shared word list and the pages show no raw keys", () => {
  assert.match(frame, /import \{ marketName, plainWords, reboundState, strategyName \} from "\.\/words\.js"/);
  assert.doesNotMatch(frame, /ready: \{ label/);
  for (const { html } of pages) assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), /Risk|Leader|RS|KOSPI|KOSDAQ|진입후보|깊은 하락 회복|좋은 종목 반등/);
});

test("the two distances from a high are named apart", () => {
  const [leader, scout, strategies] = pages;
  assert.match(leader.js, /cell\("52주 고점 대비", fromHigh\(leader\.drawdown52wPct\)/);
  assert.match(scout.js, /cell\("2년 고점 대비", fromHigh\(row\.drawdownFromHighPct\)/);
  assert.match(strategies.js, /cell\("2년 고점 대비", fromHigh\(row\.scout\?\.drawdownFromHighPct\)/);
  for (const { js } of pages) assert.doesNotMatch(js, /"고점 대비"/);
});

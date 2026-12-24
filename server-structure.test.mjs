import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const modules = Object.fromEntries(readdirSync(new URL("./server/", import.meta.url))
  .filter((name) => name.endsWith(".mjs"))
  .map((name) => [name, readFileSync(new URL(`./server/${name}`, import.meta.url), "utf8")]));
const entry = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");

test("one explicit server: nobody patches http.createServer or listens a second time", () => {
  assert.equal(entry.match(/createServer\(/g).length, 1);
  for (const [name, source] of Object.entries(modules)) {
    assert.doesNotMatch(source, /createServer/, name);
  }
});

test("server modules have no circular imports", () => {
  const imports = (name) => [...modules[name].matchAll(/from "\.\/([\w-]+\.mjs)"/g)].map((match) => match[1]);
  const visit = (name, trail) => {
    assert.ok(!trail.includes(name), `import cycle: ${[...trail, name].join(" -> ")}`);
    for (const next of imports(name)) visit(next, [...trail, name]);
  };
  for (const name of Object.keys(modules)) visit(name, []);
});

test("the server has no code path that places a real order", () => {
  for (const [name, source] of Object.entries({ ...modules, "server.mjs": entry })) {
    assert.doesNotMatch(source, /TTTC0802U|TTTC0801U|TTTC0012U|TTTC0011U|order-cash/, name);
  }
});

test("AI review and paper trading stay out of the ranking formula", () => {
  assert.doesNotMatch(modules["ai-review.mjs"], /rankMarketRowsV2|buildCombinedDecision/);
  assert.doesNotMatch(entry, /rankMarketRowsV2/);
});

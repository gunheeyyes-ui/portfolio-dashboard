import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const read = (file) => readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
// Every module in server/ and the folders below it: "cloud.mjs", "alerts/krx-calendar.mjs".
const modules = Object.fromEntries(readdirSync(new URL("./server/", import.meta.url), { recursive: true })
  .map((name) => name.replaceAll("\\", "/"))
  .filter((name) => name.endsWith(".mjs"))
  .map((name) => [name, read(`server/${name}`)]));
const entry = read("server.mjs");

test("the checks below see the folders below server/ as well", () => {
  assert.deepEqual([...new Set(Object.keys(modules).map((name) => path.posix.dirname(name)))].sort(), [".", "alerts", "derived"]);
});

test("one explicit server: nobody patches http.createServer or listens a second time", () => {
  assert.equal(entry.match(/createServer\(/g).length, 1);
  for (const [name, source] of Object.entries(modules)) {
    assert.doesNotMatch(source, /createServer/, name);
  }
});

test("server modules have no circular imports, not even by way of a module outside server/", () => {
  const imports = (file) => [...read(file).matchAll(/\b(?:from|import)\s*["'](\.[^"']+)["']/g)]
    .map(([, target]) => path.posix.join(path.posix.dirname(file), target));
  const done = new Set();
  const visit = (file, trail) => {
    assert.ok(!trail.includes(file), `import cycle: ${[...trail, file].join(" -> ")}`);
    if (done.has(file)) return;
    for (const next of imports(file)) visit(next, [...trail, file]);
    done.add(file);
  };
  for (const name of Object.keys(modules)) visit(`server/${name}`, []);
  assert.ok(done.has("signals.js"), "which itself imports from server/");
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

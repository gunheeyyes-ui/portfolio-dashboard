import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// Set before the server modules read them: no real key or token file is touched.
const dir = mkdtempSync(path.join(os.tmpdir(), "open-days-"));
Object.assign(process.env, {
  DASHBOARD_ENV_FILE: path.join(dir, "none.env"), DASHBOARD_DATA_DIR: dir, DASHBOARD_CACHE_DIR: dir,
  KIS_APP_KEY: "test-key", KIS_APP_SECRET: "test-secret", KIS_REQUEST_GAP_MS: "0"
});
const { createOpenDays } = await import("./server/open-days.mjs");
after(() => rmSync(dir, { recursive: true, force: true }));

const row = (day, opens) => ({ bass_dt: day.replaceAll("-", ""), opnd_yn: opens ? "Y" : "N" });
const YEAR_END = [row("2026-12-31", false), row("2027-01-01", false), row("2027-01-04", true), row("2027-01-05", false), row("2027-01-06", true)];

let files = 0;
function setup({ answers = [YEAR_END], file = path.join(dir, "data", `open-days-${files += 1}.json`), ...options } = {}) {
  const asked = [];
  const logged = [];
  let now;
  const days = createOpenDays({
    file,
    now: () => now,
    log: (event) => logged.push(event),
    enabled: () => true,
    ask: async (date) => {
      asked.push(date);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ...options
  });
  return { days, asked, logged, file, at: (time) => { now = new Date(`${time}:00+09:00`); return days.ensure(); } };
}

test("the broker is asked once a day, in the morning, and its answer outlives a restart", async () => {
  const { days, asked, file, at } = setup();
  await at("2026-12-31T07:29");
  assert.deepEqual([asked, days.days()], [[], {}]);
  await at("2026-12-31T07:30");
  await at("2026-12-31T07:31");
  await at("2026-12-31T23:59");
  assert.deepEqual(asked, ["2026-12-31"]);
  assert.deepEqual(days.days(), { "2026-12-31": false, "2027-01-01": false, "2027-01-04": true, "2027-01-05": false, "2027-01-06": true });

  const restarted = setup({ file, answers: [[row("2027-01-01", false), row("2027-01-05", true)]] });
  assert.deepEqual(restarted.days.days(), days.days());
  await restarted.at("2026-12-31T12:00");
  assert.deepEqual(restarted.asked, []);
  await restarted.at("2027-01-01T08:00");
  assert.deepEqual(restarted.asked, ["2027-01-01"]);
  assert.equal(restarted.days.days()["2027-01-05"], true, "the newer answer counts");
  assert.equal(restarted.days.days()["2027-01-06"], true, "a day it does not name keeps the older one");
});

test("no answer or a broken one changes nothing and is not asked for again the same day", async () => {
  const broken = [new Error("TIME LIMIT"), undefined, [], {}, [row("2027-01-04", false)], [{ bass_dt: "20270104" }], [{ bass_dt: "2027-01-04", opnd_yn: "Y" }]];
  const { days, asked, logged, at } = setup({ answers: [YEAR_END, ...broken] });
  await at("2026-12-20T08:00");
  const known = days.days();
  for (const [index] of broken.entries()) {
    await at(`2026-12-${21 + index}T08:00`);
    await at(`2026-12-${21 + index}T09:00`);
    assert.deepEqual(days.days(), known);
  }
  assert.equal(asked.length, 1 + broken.length);
  assert.deepEqual(logged, broken.map(() => "OPEN_DAYS_FAILED"));
});

test("without keys nobody is asked, and a file that cannot be read is an empty one", async () => {
  const file = path.join(dir, "broken.json");
  writeFileSync(file, "{broken");
  const { days, asked, at } = setup({ file, enabled: () => false });
  await at("2026-12-31T08:00");
  assert.deepEqual([asked, days.days()], [[], {}]);
});

test("everyone who comes while the question is out waits for its answer", async () => {
  let answer;
  const { days, asked, at } = setup({ ask: (date) => { asked.push(date); return new Promise((resolve) => { answer = resolve; }); } });
  let waiting = 2;
  const both = [at("2026-12-31T08:00"), at("2026-12-31T08:00")].map((done) => done.then(() => { waiting -= 1; }));
  await new Promise(setImmediate);
  assert.equal(waiting, 2);
  answer(YEAR_END);
  await Promise.all(both);
  assert.deepEqual([asked.length, days.days()["2027-01-05"]], [1, false]);
});

test("the question is the one the broker documents", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "token" }));
    requests.push({ url: new URL(url), id: init.headers.tr_id });
    return new Response(JSON.stringify({ rt_cd: "0", output: YEAR_END }));
  });
  const file = path.join(dir, "asked.json");
  const days = createOpenDays({ file, now: () => new Date("2026-12-31T08:00:00+09:00") });
  assert.equal(existsSync(file), false);
  await days.ensure();
  const [{ url, id }] = requests;
  assert.deepEqual([requests.length, id, url.pathname], [1, "CTCA0903R", "/uapi/domestic-stock/v1/quotations/chk-holiday"]);
  assert.deepEqual(Object.fromEntries(url.searchParams), { BASS_DT: "20261231", CTX_AREA_NK: "", CTX_AREA_FK: "" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { askedOn: "2026-12-31", days: days.days() });
  assert.equal(days.days()["2027-01-04"], true);
});

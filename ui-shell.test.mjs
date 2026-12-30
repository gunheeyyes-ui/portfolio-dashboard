import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const dir = new URL("./public/", import.meta.url);
const read = (path) => readFileSync(new URL(path, dir), "utf8").replaceAll("\r\n", "\n");
const pages = readdirSync(dir).filter((name) => name.endsWith(".html"));
const block = (html, tag) => html.match(new RegExp(`<${tag}[\\s\\S]*?</${tag.split(" ")[0]}>`))?.[0] ?? "";
const links = (html) => [...html.matchAll(/<a[^>]*href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/g)]
  .map(([, href, body]) => `${href} ${body.replace(/<[^>]+>/g, "").trim()}`);

test("every page has the same top bar and one current tab", () => {
  const first = links(block(read("index.html"), 'header class="bar"'));
  assert.deepEqual(first.map((link) => link.split(" ")[0]), ["/", "/", "/leader.html", "/scoreboard.html"]);
  for (const page of pages) {
    const bar = block(read(page), 'header class="bar"');
    assert.deepEqual(links(bar), first, page);
    assert.equal(bar.match(/aria-current="(?:page|true)"/g)?.length, 1, page);
    assert.match(bar, /id="refreshBtn"/, page);
    assert.match(bar, /id="themeBtn"/, page);
  }
});

test("local files a page asks for exist, and every stylesheet is used", () => {
  const used = new Set();
  for (const page of pages) {
    for (const [, path] of read(page).matchAll(/(?:href|src)="\/([^"#?]+\.(?:css|js|svg|woff2))/g)) {
      assert.ok(existsSync(new URL(path, dir)), `${page}: ${path}`);
      used.add(path);
    }
  }
  const sheets = ["ui.css", ...readdirSync(new URL("css/", dir)).map((name) => `css/${name}`)];
  for (const sheet of sheets) assert.ok(used.has(sheet), `${sheet} is not linked anywhere`);
});

test("every var() has a definition", () => {
  const sheets = ["ui.css", ...readdirSync(new URL("css/", dir)).map((name) => `css/${name}`)].map(read).join("\n");
  const scripts = [...pages, ...readdirSync(dir).filter((name) => name.endsWith(".js"))].map(read).join("\n");
  const defined = new Set([...`${sheets}\n${scripts}`.matchAll(/(--[a-z0-9-]+)["']?\s*[:,]/g)].map(([, name]) => name));
  for (const [, name] of sheets.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(defined.has(name), name);
});

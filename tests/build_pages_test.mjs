// Tests for tools/build-pages.mjs. Run: node tests/build_pages_test.mjs
import assert from "node:assert/strict";
import { buildPages, loadSources } from "../tools/build-pages.mjs";

const decode = (s) => s.replace(/&#10;/g, "\n").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const meta = (html, key) => {
  const m = html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`));
  return m ? decode(m[1]) : null;
};
const desc = (html) => meta(html, "og:description");

const members = {
  Zed: { 1: { recipes: [10], savedAt: 200, added: { 11: 50, x: 1 } } },
  Amy: { 1: { recipes: [10], savedAt: 100 }, 2: { recipes: [11], savedAt: 300 } },
  Bob: { 1: { recipes: [10], savedAt: 100, added: { 10: 0 } } },
  Odd: "nope",
};
const data = { recipes: { 10: { name: "Data Name" }, 12: { name: "" } }, members };
const recipes = {
  recipes: {
    10: { name: "Db Name", output: 500 },
    11: { name: "Enchant Thing" },
    12: { name: "Db Fallback", output: 501 },
    13: { name: "No Entry", output: 999 },
    14: { name: "Bad Icon", output: 502 },
    abc: { name: "Skipped" },
  },
};
const tooltips = {
  items: {
    500: { quality: 4, icon: "inv_sword_01" },
    501: { quality: 99 },
    502: { quality: 2, icon: "../evil" },
  },
};
const build = (over = {}) => buildPages({ data, recipes, tooltips, ...over });
const page = (id, over) => build(over).get(`r/${id}/index.html`);

// Name precedence: data.json, then recipes.json when empty or not a string, then "Recipe <id>".
assert.equal(meta(page(10), "og:title"), "Data Name");
assert.equal(meta(page(12), "og:title"), "Db Fallback");
const numeric = page(10, { data: { recipes: { 10: { name: 42 } }, members }, recipes: { recipes: { 10: { name: {} } } } });
assert.equal(meta(numeric, "og:title"), "Recipe 10");

// Known by: oldest first, ties by name, invalid date (manual Bob*) last; other professions count.
assert.equal(desc(page(10)), "Known by:\nAmy\nBob\nZed\nBob*");
assert.equal(desc(page(11)), "Known by:\nZed*\nAmy");
assert.equal(desc(page(13)), "Known by:\nNobody");

// Description limits: 350 bytes and 20 lines, "+N more" stays inside both.
const many = (n, name) => Object.fromEntries(Array.from({ length: n }, (_, i) => [name(i), { 1: { recipes: [10], savedAt: i + 1 } }]));
for (const [n, name] of [[40, (i) => "N" + String(i).padStart(2, "0")], [12, (i) => "Ä".repeat(15) + i]]) {
  const d = desc(page(10, { data: { recipes: {}, members: many(n, name) } }));
  assert.ok(Buffer.byteLength(d) <= 350, "bytes " + Buffer.byteLength(d));
  assert.ok(d.split("\n").length <= 20);
  assert.match(d.split("\n").at(-1), /^\+\d+ more$/);
}
const short = desc(page(10, { data: { recipes: {}, members: many(19, (i) => "N" + String(i).padStart(2, "0")) } }));
assert.ok(!short.includes("more") && short.split("\n").length === 20);

// Title cut at 70 bytes on a code point boundary, "…" inside the limit.
const long = { recipes: { 10: { name: "日本語".repeat(20) } } };
const title = meta(page(10, { data: { recipes: {}, members }, recipes: long }), "og:title");
assert.ok(Buffer.byteLength(title) <= 70 && title.endsWith("…") && !title.includes("�"));

// Escaping of a hostile name in title, attribute and link.
const evil = `<"&'`;
const hostile = page(10, { data: { recipes: { 10: { name: evil } }, members } });
assert.ok(!hostile.includes(evil));
assert.ok(hostile.includes("<title>&lt;&quot;&amp;&#39;</title>"));
assert.equal(meta(hostile, "og:title"), evil);

// theme-color from the output item quality; absent without one.
assert.equal(meta(page(10), "theme-color"), "#a335ee");
assert.equal(meta(page(12), "theme-color"), null);
assert.equal(meta(page(10, { tooltips: null }), "theme-color"), null);
for (const quality of ["4", 4.5]) {
  assert.equal(meta(page(10, { tooltips: { items: { 500: { quality } } } }), "theme-color"), null, String(quality));
}

// og:image: present for a valid icon; absent for spells, missing items, bad icon names, no tooltips.
assert.equal(meta(page(10), "og:image"), "https://wow.zamimg.com/images/wow/icons/large/inv_sword_01.jpg");
for (const id of [11, 12, 13, 14]) assert.equal(meta(page(id), "og:image"), null, "recipe " + id);
assert.equal(meta(page(10, { tooltips: null }), "og:image"), null);

// Redirect target and plain link.
const shared = page(10);
assert.ok(shared.includes('location.replace("../../#r/10")') && shared.includes('<a href="../../#r/10">Open Data Name'));

// A control character in a member name cannot add a line to the description.
const ctl = desc(page(10, { data: { recipes: {}, members: { "A\nB\u0000": { 1: { recipes: [10], savedAt: 1 } } } } }));
assert.equal(ctl, "Known by:\nAB");

// Only numeric keys get a page.
assert.deepEqual([...build().keys()].sort(), [10, 11, 12, 13, 14].map((i) => `r/${i}/index.html`));

// Loading the gists with a fake fetch.
const gistOf = (files) => ({ files });
function fakeFetch({ dataStatus = 200, tooltipsBuild = 1, seen = [] } = {}) {
  const resp = (status, body) => ({
    ok: status === 200, status, json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
  const big = JSON.stringify({ recipes: { 10: { name: "Raw" } }, build: 1 });
  return async (url, opts) => {
    seen.push([url, opts.headers.Authorization]);
    if (url.endsWith("/c803392e2c8feab58116865da0876b73")) {
      return resp(dataStatus, gistOf({ "data.json": { content: JSON.stringify({ members: {} }) } }));
    }
    if (url.endsWith("/a229a76ded57b22ddd1de07ac980ec3b")) {
      return resp(200, gistOf({
        "recipes.json": { truncated: true, raw_url: "https://raw/recipes" },
        "tooltips.json": { content: JSON.stringify({ build: tooltipsBuild, items: {} }) },
      }));
    }
    if (url === "https://raw/recipes") return resp(200, big);
    return resp(404, "");
  };
}
const warn = console.warn;
const warnings = [];
console.warn = (m) => warnings.push(m);
try {
  const ok = await loadSources(fakeFetch());
  assert.equal(ok.recipes.recipes[10].name, "Raw");
  assert.deepEqual(ok.tooltips, { build: 1, items: {} });
  assert.equal((await loadSources(fakeFetch({ tooltipsBuild: 2 }))).tooltips, null);
  assert.equal(warnings.length, 1);
} finally {
  console.warn = warn;
}
await assert.rejects(loadSources(fakeFetch({ dataStatus: 500 })), /HTTP 500/);
// The token goes to the API only, never to the raw_url host.
{
  const seen = [];
  await loadSources(fakeFetch({ seen }), "tok");
  for (const [url, auth] of seen) assert.equal(auth, url.startsWith("https://api.github.com/") ? "Bearer tok" : undefined, url);
  assert.ok(seen.some(([url]) => url === "https://raw/recipes"));
}

console.log("build_pages_test: ok");

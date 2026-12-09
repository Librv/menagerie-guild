// Headless browser test for the guild recipe site. Run: node tests/site_test.mjs
// Drives Helium (Chromium) over the DevTools protocol. No npm dependencies.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BROWSER = process.env.HELIUM_BIN || process.env.BROWSER || "/opt/helium-browser-bin/helium";
const XSS = "<img src=x onerror=window.__xss=1>";
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const FAIL_URL = "https://wow.zamimg.com/images/wow/icons/small/inv_bracer_failme.jpg";
// Wowhead Forever answers for the fixture items. Unknown ids answer 404, 2576
// answers 200 with an error body, 2589 answers 500, ids 9000+ (long list) are
// generic. Item 7000 holds the hostile tooltip parts. Spells (recipes with no
// output item) answer for 13937 only, the rest 404.
const MACE_TIP = "<table><tr><td><!--nstart--><b class=\"q2\">Copper Mace</b><span class=\"q\"><br>Item Level 15</span><br>Binds when picked up<table width=\"100%\"><tr><td>One-Hand</td><th>Mace</th></tr></table></td></tr></table><table><tr><td><a href=\"javascript:alert(1)\">link</a> <img src=x onerror=\"window.__xss=1\"><script>window.__xss=1</script><span style=\"color:red;font-size:50px\">styled</span><div class=\"whtt-sellprice\">Sell Price: <span class=\"moneysilver\">15</span></div></td></tr></table>";
const WH_ITEMS = {
  2851: { icon: "inv_bracer_failme", quality: 1, tooltip: '<table><tr><td><b class="q1">Copper Bracers</b><br>Two words here</td></tr></table>' },
  7000: { icon: "inv_mace_01", quality: 2, tooltip: MACE_TIP },
  2840: { icon: "inv_ingot_copper", quality: 1, tooltip: '<b class="q1">Copper Ingot</b>' },
  2320: { icon: "../x", quality: 1, tooltip: '<b class="q1">Coarse Thread</b>' },
};
const WH_SPELLS = {
  13937: { icon: "spell_holy_greaterheal", quality: -1, tooltip: '<table><tr><td><b class="whtt-name">Enchant 2H Weapon - Greater Impact</b><br />5 sec cast</td></tr></table><table><tr><td>Reagents:<br /><div class="indent q1"><a href="/forever/item=11178">Large Radiant Shard</a>&nbsp;(2), <a href="/forever/item=11176">Dream Dust</a></div><div class="q">Permanently enchant a two-handed melee weapon to do +7 damage.</div></td></tr></table>' },
};
function whAnswer(id) {
  if (id === 2589) return { code: 500, body: "boom" };
  if (id === 2576) return { code: 200, body: JSON.stringify({ error: "not found" }) };
  if (id >= 9000) return { code: 200, body: JSON.stringify({ name: "L", icon: "inv_misc_01", quality: 4, tooltip: "<b class=\"q4\">L</b>" }) };
  if (WH_ITEMS[id]) return { code: 200, body: JSON.stringify({ name: "n", ...WH_ITEMS[id] }) };
  return { code: 404, body: "" };
}
const SHARE_LINE = '/run local n,m=0,"" for _,i in ipairs(C_TradeSkillUI.GetAllRecipeIDs()) do if C_TradeSkillUI.GetRecipeInfo(i).learned then n=n+1 m=m..i.."," end end m=n..":"..m for i=1,#m,250 do C_ChatInfo.SendAddonMessage("MngH1Ash40B",m:sub(i,i+249),"GUILD") end';

let failed = 0;
function check(name, ok, detail) {
  console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : detail !== undefined ? "  -> " + JSON.stringify(detail) : ""));
  if (!ok) failed++;
}
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(BROWSER)) {
  console.error("browser binary not found: " + BROWSER + " (set HELIUM_BIN or BROWSER)");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "guild-site-"));
const siteDir = path.join(tmp, "site");
fs.mkdirSync(siteDir);
for (const f of ["common.js", "site.js", "list.js", "site.css"]) fs.copyFileSync(path.join(ROOT, f), path.join(siteDir, f));
// The real page reads the gist: point the data-url meta tag at the local fixture.
const dataUrlMeta = /(<meta name="data-url" content=")[^"]*(")/;
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
if (!dataUrlMeta.test(indexHtml)) throw new Error("index.html has no data-url meta tag");
// The ?v= query on common.js, site.js and site.css makes browsers drop their cached copy
// on each release: it must match the version text.
const pageVersion = (indexHtml.match(/<span id="site-version"[^>]*>([^<]+)</) || [])[1];
const listHtml = fs.readFileSync(path.join(ROOT, "list.html"), "utf8");
for (const [page, html, files] of [["index.html", indexHtml, ["common.js", "site.js", "site.css"]], ["list.html", listHtml, ["common.js", "list.js", "site.css"]]]) {
  for (const f of files) {
    if (!pageVersion || !html.includes(`${f}?v=${pageVersion}"`)) throw new Error(`${page}: ${f} needs ?v=${pageVersion} (the footer site version)`);
  }
}
if (!listHtml.includes(`<span id="site-version">${pageVersion}</span>`)) throw new Error("list.html: the footer site version differs from index.html");
// The Discord card of list links: the page title, and the color of the titles (--gold in site.css)
const gold = /--gold:\s*(#[0-9a-f]{6})/i.exec(fs.readFileSync(path.join(ROOT, "site.css"), "utf8"))?.[1];
if (!listHtml.includes(`<meta property="og:title" content="Menagerie: Craftable consume list">`)) throw new Error("list.html: no og:title for the link card");
if (!gold || !listHtml.includes(`<meta name="theme-color" content="${gold}">`)) throw new Error(`list.html: the theme-color of the link card must be --gold (${gold})`);
// The plain pages have no recipes-url meta tag: the flat list, as before the recipe gist. The cat pages have it.
const recipesMeta = /<meta name="recipes-url" content="[^"]*">\n?/;
const recipesUrlMeta = /(<meta name="recipes-url" content=")[^"]*(")/;
if (!recipesUrlMeta.test(indexHtml)) throw new Error("index.html has no recipes-url meta tag");
const plainHtml = indexHtml.replace(recipesMeta, "");
fs.writeFileSync(path.join(siteDir, "index.html"), plainHtml.replace(dataUrlMeta, "$1data.json$2"));
fs.writeFileSync(path.join(siteDir, "list.html"), listHtml.replace(recipesMeta, "").replace(dataUrlMeta, "$1data.json$2"));
fs.copyFileSync(path.join(ROOT, "tests/site-fixture/recipes.json"), path.join(siteDir, "recipes.json"));
fs.writeFileSync(path.join(siteDir, "recipes-bad.json"), JSON.stringify({ version: 1, professions: { 164: { categories: "x" } }, recipes: {} }));
// Unusable recipes.json variants: ids that are strings (hostile "constructor"), an id that has no recipe entry, a recipe without a name.
const badRecipes = (cats, recipes) => JSON.stringify({ version: 1, professions: { 164: { categories: cats } }, recipes });
fs.writeFileSync(path.join(siteDir, "recipes-bad2.json"), badRecipes([{ id: 1, name: "X", recipes: ["constructor"] }], {}));
fs.writeFileSync(path.join(siteDir, "recipes-bad3.json"), badRecipes([{ id: 1, name: "X", recipes: [3319] }], {}));
fs.writeFileSync(path.join(siteDir, "recipes-bad4.json"), badRecipes([{ id: 1, name: "X", recipes: [3319] }], { 3319: {} }));
for (const [page, file] of [["cat", "recipes.json"], ["catfail", "missing.json"], ["catbad", "recipes-bad.json"], ["catbad2", "recipes-bad2.json"], ["catbad3", "recipes-bad3.json"], ["catbad4", "recipes-bad4.json"], ["cathang", "hang.json"]]) {
  fs.writeFileSync(path.join(siteDir, page + ".html"), indexHtml.replace(dataUrlMeta, "$1data.json$2").replace(recipesUrlMeta, "$1" + file + "$2"));
}
fs.copyFileSync(path.join(ROOT, "tests/site-fixture/data.json"), path.join(siteDir, "data.json"));
fs.copyFileSync(path.join(ROOT, "tests/site-fixture/long.json"), path.join(siteDir, "long.json"));
// Hand-added recipes (the "added" map of data.json), see the "hand-added" checks.
fs.copyFileSync(path.join(ROOT, "tests/site-fixture/added.json"), path.join(siteDir, "added.json"));
fs.copyFileSync(path.join(ROOT, "tests/site-fixture/added-recipes.json"), path.join(siteDir, "added-recipes.json"));
fs.writeFileSync(path.join(siteDir, "added.html"), indexHtml.replace(dataUrlMeta, "$1added.json$2").replace(recipesUrlMeta, "$1added-recipes.json$2"));
fs.writeFileSync(path.join(siteDir, "long.html"), plainHtml.replace(dataUrlMeta, "$1long.json$2"));

// Footer builds: data.json without a build, and hostile or odd builds (markup, a number) in both files.
const fixData = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/site-fixture/data.json"), "utf8"));
const fixRecipes = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/site-fixture/recipes.json"), "utf8"));
const footerVariant = (page, dataBuild, recipesBuild) => {
  fs.writeFileSync(path.join(siteDir, page + "-data.json"), JSON.stringify({ ...fixData, build: dataBuild }));
  fs.writeFileSync(path.join(siteDir, page + "-recipes.json"), JSON.stringify({ ...fixRecipes, build: recipesBuild }));
  fs.writeFileSync(path.join(siteDir, page + ".html"), indexHtml.replace(dataUrlMeta, "$1" + page + "-data.json$2").replace(recipesUrlMeta, "$1" + page + "-recipes.json$2"));
};
footerVariant("footnodata", undefined, "1.60.1.71140");
footerVariant("footodd", "1.2<img src=x onerror=window.__xss=1>", 5);
// recipes.json wins over the scan: other name, reagents and outputQty for Copper Bracers (2663), the same reagents
// for the Brown Linen Robe (7623), which the scan marks incomplete.
fs.writeFileSync(path.join(siteDir, "dbwins-recipes.json"), JSON.stringify({ ...fixRecipes, recipes: { ...fixRecipes.recipes,
  2663: { ...fixRecipes.recipes[2663], name: "Db Bracers", outputQty: 2, reagents: [[2840, 4], [2589, 1]] } } }));
fs.writeFileSync(path.join(siteDir, "dbwins.html"), indexHtml.replace(dataUrlMeta, "$1data.json$2").replace(recipesUrlMeta, "$1dbwins-recipes.json$2"));
// requiresLinks missing, and not a map (an array).
for (const [page, links] of [["reqnolinks", undefined], ["reqbadlinks", [{ Anvil: { object: 1685 } }]]]) {
  fs.writeFileSync(path.join(siteDir, page + "-recipes.json"), JSON.stringify({ ...fixRecipes, requiresLinks: links }));
  fs.writeFileSync(path.join(siteDir, page + ".html"), indexHtml.replace(dataUrlMeta, "$1data.json$2").replace(recipesUrlMeta, "$1" + page + "-recipes.json$2"));
}
// Search filters (>N, <N, >rarity): seven "Boots" recipes with levels in the desc and qualities in
// recipes.json or, as a fallback, on the data.json output item. Ids 5 (99) and 6 ("3") have invalid recipes.json qualities.
{
  const boots = [
    // [id, name, level, recipes.json quality, data.json item quality]
    [1, "Iron Boots", 45, 3, undefined],
    [2, "Plate Boots", 50, 2, undefined],
    [3, "Cloth Boots", 30, 4, undefined],
    [4, "Leather Boots", 45, undefined, 3],
    [5, "Odd Boots", 45, 99, 4],
    [6, "Str Boots", 45, "3", undefined],
    [7, "Plain Boots", null, undefined, undefined],
  ];
  const rec = {}, drec = {}, items = {};
  for (const [id, name, level, q, itemQ] of boots) {
    rec[id] = { name, categories: [1], output: 100 + id, outputQty: 1, reagents: [], quality: q, desc: level === null ? undefined : name + "\nRequires Level " + level };
    drec[id] = { name, output: 100 + id };
    items[100 + id] = { name, quality: itemQ };
  }
  fs.writeFileSync(path.join(siteDir, "filt-recipes.json"), JSON.stringify({ version: 1, professions: { 164: { name: "Blacksmithing", categories: [{ id: 1, name: "Boots", recipes: boots.map((b) => b[0]) }] } }, recipes: rec }));
  fs.writeFileSync(path.join(siteDir, "filt-data.json"), JSON.stringify({ professions: { 164: "Blacksmithing" }, members: { M: { 164: { savedAt: 1795383147, recipes: boots.map((b) => b[0]) } } }, recipes: drec, items }));
  fs.writeFileSync(path.join(siteDir, "filt.html"), indexHtml.replace(dataUrlMeta, "$1filt-data.json$2").replace(recipesUrlMeta, "$1filt-recipes.json$2"));
}
fs.writeFileSync(path.join(siteDir, "bad.json"), JSON.stringify({ professions: { 1: "A" }, members: { m: { 1: { savedAt: 1, recipes: [5] } } }, recipes: { 5: { name: "R", reagents: [7, 8] } }, items: {} }));
fs.writeFileSync(path.join(siteDir, "bad.html"), plainHtml.replace(dataUrlMeta, "$1bad.json$2"));
// Spell-backed recipes (no output item). 13937 has an addon tip and the spell answers,
// 14000 has an addon tip and the spell 404s, 15000 has the string id "s5" as output and reagent.
fs.writeFileSync(path.join(siteDir, "spell.json"), JSON.stringify({ professions: { 1: "E" }, members: { m: { 1: { savedAt: 1795383147, recipes: [13937, 14000, 15000] } } },
  recipes: { 13937: { name: "Ench A", tip: "Ench A\nAddon fallback line" }, 14000: { name: "Ench B", tip: "Ench B\nKept addon line" }, 15000: { name: "Hostile", output: "s5", reagents: [["s5", 1]] } }, items: {} }));
fs.writeFileSync(path.join(siteDir, "spell.html"), plainHtml.replace(dataUrlMeta, "$1spell.json$2"));
// Known by order: oldest save first, equal times by name, missing savedAt last. Name order differs from time order.
fs.writeFileSync(path.join(siteDir, "order.json"), JSON.stringify({ professions: { 1: "E" }, members: {
  Amy: { 1: { savedAt: 2000, recipes: [5] } }, Bob: { 1: { recipes: [5] } }, Cy: { 1: { savedAt: 2000, recipes: [5] } }, Zed: { 1: { savedAt: 1000, recipes: [5] } } },
  recipes: { 5: { name: "R", reagents: [] } }, items: {} }));
fs.writeFileSync(path.join(siteDir, "order.html"), plainHtml.replace(dataUrlMeta, "$1order.json$2"));
// A member knows recipes that no member scanned: data.json has no entry for them, recipes.json has (3320 reagents, 3321 desc only).
fs.writeFileSync(path.join(siteDir, "dbonly.json"), JSON.stringify({ professions: { 164: "Blacksmithing" }, members: { Ng: { 164: { savedAt: 1795383147, recipes: [3320, 3321] } } }, recipes: {}, items: {} }));
fs.writeFileSync(path.join(siteDir, "dbonly.html"), indexHtml.replace(dataUrlMeta, "$1dbonly.json$2").replace(recipesUrlMeta, "$1recipes.json$2"));
// A guild profession (1) that recipes.json does not list.
fs.writeFileSync(path.join(siteDir, "catnoprof.html"), indexHtml.replace(dataUrlMeta, "$1spell.json$2").replace(recipesUrlMeta, "$1recipes.json$2"));

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
let dataDelayMs = 0; // delays data.json responses, to type before the data arrives
const server = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  let file;
  try {
    const decoded = decodeURIComponent(p);
    if (decoded.includes("\0")) throw new Error("NUL in path");
    file = path.join(siteDir, p === "/" ? "index.html" : path.normalize(decoded));
  } catch (e) { res.writeHead(400); res.end("bad"); return; }
  const send = () => {
    if (!file.startsWith(siteDir + path.sep)) { res.writeHead(404); res.end("nf"); return; }
    fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end("nf"); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "text/plain" });
    res.end(buf);
    });
  };
  if (p.endsWith("/hang.json")) return; // never answers: the page gives up by itself
  if (dataDelayMs && p.endsWith("/data.json")) setTimeout(send, dataDelayMs);
  else send();
});

let browser = null;
async function cleanup() {
  if (browser && browser.exitCode === null) {
    browser.kill("SIGKILL");
    await new Promise((r) => browser.once("exit", r));
  }
  server.close();
  server.closeAllConnections?.();
  fs.rmSync(tmp, { recursive: true, force: true });
}

function startBrowser() {
  return new Promise((resolve, reject) => {
    // TZ=UTC so the DD/MM HH:MM expectations below do not depend on the machine.
    browser = spawn(BROWSER, [
      "--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + path.join(tmp, "profile"),
      "--no-first-run", "--no-sandbox", "--disable-gpu", "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TZ: "UTC" } });
    let buf = "";
    const timer = setTimeout(() => reject(new Error("no DevTools URL")), 15000);
    browser.stderr.on("data", (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    browser.on("error", reject);
  });
}

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.handlers = []; }
  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("ws error"));
      this.ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
        } else if (msg.method) this.handlers.forEach((h) => h(msg));
      };
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
}

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const cdp = new CDP(await startBrowser());
  await cdp.open();
  await cdp.send("Browser.grantPermissions", { origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p) => cdp.send(m, p, sessionId);

  const consoleErrors = [];
  const requestUrls = [];
  const zamimgPaused = []; // icon requests caught by the Fetch interception
  const netherLog = []; // item ids asked of nether.wowhead.com, in order
  const spellLog = []; // spell ids asked of nether.wowhead.com, in order
  const netherBad = []; // nether requests that are not on the /forever/ path
  const netherDelay = {}; // item id -> answer delay in ms (default 40)
  let netherPending = 0;
  let netherMax = 0;
  cdp.handlers.push((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === "Network.requestWillBeSent") requestUrls.push(msg.params.request.url);
    if (msg.method === "Fetch.requestPaused") {
      // No icon request may reach the real host: answer each one locally.
      const { requestId, request } = msg.params;
      if (request.url.includes("nether.wowhead.com")) {
        const m = request.url.match(/^https:\/\/nether\.wowhead\.com\/forever\/tooltip\/(item|spell)\/(\d+)$/);
        if (!m) {
          netherBad.push(request.url);
          S("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {});
          return;
        }
        const id = Number(m[2]);
        const isSpell = m[1] === "spell";
        (isSpell ? spellLog : netherLog).push(id);
        netherMax = Math.max(netherMax, ++netherPending);
        const { code, body } = isSpell
          ? (WH_SPELLS[id] ? { code: 200, body: JSON.stringify({ name: "n", ...WH_SPELLS[id] }) } : { code: 404, body: "" })
          : whAnswer(id);
        setTimeout(() => {
          netherPending--;
          S("Fetch.fulfillRequest", { requestId, responseCode: code, responseHeaders: [{ name: "Content-Type", value: "application/json" }, { name: "Access-Control-Allow-Origin", value: "*" }], body: Buffer.from(body).toString("base64") })
            .catch((e) => { if (!/Invalid InterceptionId/.test(e.message)) consoleErrors.push("fetch answer failed: " + e.message); }); // a navigation may have cancelled the request
        }, netherDelay[id] ?? 40);
        return;
      }
      zamimgPaused.push(request.url);
      const answer = request.url.endsWith("/js/tooltips.js")
        ? S("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/javascript" }], body: "" })
        : request.url === FAIL_URL
        ? S("Fetch.failRequest", { requestId, errorReason: "Failed" })
        : S("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "image/png" }], body: PNG_1X1 });
      answer.catch((e) => { if (!/Invalid InterceptionId/.test(e.message)) consoleErrors.push("fetch answer failed: " + e.message); }); // a navigation may have cancelled the request
    }
    if (msg.method === "Runtime.exceptionThrown") consoleErrors.push(msg.params.exceptionDetails.text + " " + (msg.params.exceptionDetails.exception?.description || ""));
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") consoleErrors.push("console.error " + JSON.stringify(msg.params.args.map((a) => a.value)));
    // The deliberately failed icon request and the fixture 404/500 answers are logged by the browser: expected (matched by url only). The CSP also reports the onerror attribute of the hostile tooltip while DOMParser parses it (inert: it never runs).
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error" && msg.params.entry.url !== FAIL_URL && !/^Executing inline event handler violates/.test(msg.params.entry.text) && !(msg.params.entry.url || "").includes("nether.wowhead.com")) consoleErrors.push("log " + msg.params.entry.text + " " + (msg.params.entry.url || ""));
  });
  await S("Runtime.enable");
  await S("Log.enable");
  await S("Page.enable");
  await S("Network.enable");
  await S("Fetch.enable", { patterns: [{ urlPattern: "*wow.zamimg.com*" }, { urlPattern: "*nether.wowhead.com*" }] });
  await S("Emulation.setFocusEmulationEnabled", { enabled: true });
  await S("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  const ev = async (expr) => {
    const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error("eval failed: " + expr + " :: " + JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const waitFor = async (expr, what) => {
    for (let i = 0; i < 100; i++) {
      if (await ev(expr)) return;
      await sleep(50);
    }
    throw new Error("timeout waiting for " + what);
  };
  const setSearch = async (v) => {
    await ev(`(() => { const s = document.getElementById('search'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('input', {bubbles: true})); })()`);
  };
  let cleared = 0; // netherLog length at the last localStorage.clear()
  const names = () => ev(`[...document.querySelectorAll('#list .recipe')].map(e => e.textContent)`);
  const groups = () => ev(`[...document.querySelectorAll('#list h2.group')].map(e => e.textContent)`);
  const selectedTabs = () => ev(`[...document.querySelectorAll('.tab[aria-pressed=true]')].map(e => e.textContent)`);
  const center = (sel, nth = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; e.scrollIntoView({block: 'center'}); const b = e.getBoundingClientRect(); return {x: b.left + b.width / 2, y: b.top + b.height / 2}; })()`);
  const mouse = (type, x, y, extra = {}) => S("Input.dispatchMouseEvent", { type, x, y, ...extra });
  const click = async (sel, nth = 0) => {
    const { x, y } = await center(sel, nth);
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y, { button: "left", clickCount: 1 });
    await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
  };
  const clickTab = (name) => ev(`[...document.querySelectorAll('.tab')].findIndex(e => e.textContent === ${JSON.stringify(name)})`).then((i) => click(".tab", i));
  const rowIndex = (name) => ev(`[...document.querySelectorAll('#list .recipe')].findIndex(e => e.textContent === ${JSON.stringify(name)})`);
  const selectRow = async (name) => click("#list .recipe", await rowIndex(name));
  const selectedRows = () => ev(`[...document.querySelectorAll('#list .recipe[aria-selected=true]')].map(e => e.textContent)`);
  const detailName = () => ev(`document.querySelector('#detail .dname')?.textContent`);
  const detailText = () => ev(`document.getElementById('detail').innerText`);
  const profline = () => ev(`document.getElementById('proftext').textContent`);
  const key = async (k, code, vk, text) => {
    await S("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
    await S("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
  };
  // Waits until no nether request is in flight for a short while.
  const idle = async () => {
    let quiet = 0;
    for (let i = 0; i < 200 && quiet < 4; i++) {
      await sleep(50);
      quiet = netherPending === 0 ? quiet + 1 : 0;
    }
  };
  const knownRows = () => ev(`[...document.querySelectorAll('#detail .known')].map(e => [e.children[0].textContent, e.children[1].textContent])`);

  // Typing before the data has loaded must not throw, and the site renders after load.
  dataDelayMs = 600;
  await S("Page.navigate", { url: origin + "/index.html" });
  await waitFor(`document.getElementById('listmsg') && document.getElementById('listmsg').textContent === 'Loading...' && !document.getElementById('listmsg').hidden`, "loading line");
  await setSearch("copper");
  await sleep(100);
  eq("no error when typing before load", consoleErrors, []);
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render after delayed load");
  eq("typed search applies once data arrives", [await groups(), await names()], [["Blacksmithing"], ["Copper Bracers", "Copper Mace"]]);
  dataDelayMs = 0;

  await S("Page.navigate", { url: origin + "/index.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "initial render");

  // Tabs
  eq("tabs sorted by name", await ev(`[...document.querySelectorAll('.tab')].map(e => e.textContent)`), ["Blacksmithing", "Enchanting", "Tailoring", "Zy Empty", "Zz" + XSS]);
  eq("first tab selected by default", await selectedTabs(), ["Blacksmithing"]);
  eq("Blacksmithing recipes sorted", await names(), ["Copper Bracers", "Copper Mace", "Dual Thing"]);
  await clickTab("Tailoring");
  eq("Tailoring tab selected", await selectedTabs(), ["Tailoring"]);
  eq("Tailoring recipes: union of members, sorted, qty suffix, missing recipe id", await names(),
    ["Bolt of Linen Cloth x2", "Brown Linen Robe", "Brown Linen Shirt", "Dual Thing", "Plain Thing", "Recipe 9999"]);

  // Selection and detail pane
  eq("first recipe selected after a tab switch", [await selectedRows(), await detailName()], [["Bolt of Linen Cloth x2"], "Bolt of Linen Cloth"]);
  await selectRow("Brown Linen Shirt");
  eq("clicking a row selects it", [await selectedRows(), await detailName()], [["Brown Linen Shirt"], "Brown Linen Shirt"]);
  eq("tip box shows the output item tip with title and colored detail lines",
    await ev(`[document.querySelector('#detail .tiptitle').textContent,
      [...document.querySelectorAll('#detail .tipbody > div')].map((d) => [d.textContent, d.className])]`),
    ["Brown Linen Shirt", [["Binds when equipped", "tl"], ["Use: Wear it", "tl tl-green"], ['"A fine shirt"', "tl tl-gold"],
      ["Crafting Reagent", "tl tl-blue"], ["", "tl"], ["You haven't collected this appearance", "tl tl-transmog"]]]);
  const shirt = await detailText();
  check("reagent shown as '2x Name'", shirt.includes("2x Bolt of Linen Cloth"), shirt);
  eq("known by lists members sorted with DD/MM HH:MM",
    await ev(`[...document.querySelectorAll('#detail .known')].map(e => [e.children[0].textContent, e.children[1].textContent])`),
    [["Ana", "14/10 17:46"], ["Ana Example", "22/11 21:32"]]);
  check("no incomplete note on complete recipe", !shirt.includes("unknown"), shirt);
  eq("no recipes.json on the page: no Requires line", await ev(`document.querySelectorAll('#detail .requires').length`), 0);
  await selectRow("Brown Linen Robe");
  const robe = await detailText();
  check("two reagents with names", robe.includes("3x Bolt of Linen Cloth") && robe.includes("1x Coarse Thread"), robe);
  check("incomplete note shown", robe.includes("Some reagents are unknown"), robe);
  eq("reagent links use the Wowhead Forever form, open safely and ask the widget for cursor mode",
    await ev(`[...document.querySelectorAll('#detail .reagent a')].map((a) => [a.href, a.dataset.wowhead, a.target, a.rel, a.dataset.tooltipMode])`),
    [2996, 2320].map((i) => ["https://www.wowhead.com/forever/item=" + i, "item=" + i + "&domain=forever", "_blank", "noopener noreferrer", "cursor"]));
  eq("output item tip wins over recipe tip, <b> shown as text",
    [await ev(`document.querySelector('#detail .tipbox').innerText`), await ev(`document.querySelectorAll('#detail b').length`)],
    ["Brown Linen Robe\nA <b>bold</b> robe", 0]);
  await selectRow("Bolt of Linen Cloth x2");
  eq("recipe-only tip is shown", await ev(`document.querySelector('#detail .tipbox').innerText`), "Bolt of Linen Cloth\nCombines cloth");
  await selectRow("Plain Thing");
  eq("no tip means no tip box", await ev(`document.querySelectorAll('#detail .tipbox').length`), 0);
  await selectRow("Recipe 9999");
  eq("missing recipe shown as 'Recipe <id>' with 'No recipe data'", [await detailName(), (await detailText()).includes("No recipe data")], ["Recipe 9999", true]);
  await clickTab("Blacksmithing");
  await selectRow("Copper Bracers");
  const bracers = await detailText();
  check("missing item shown as 'Item <id>'", bracers.includes("6x Item 2840"), bracers);
  eq("member in both professions uses per-profession date",
    await ev(`[...document.querySelectorAll('#detail .known')].map(e => e.children[1].textContent)`),
    ["29/12 09:20", "05/01 12:00"]);

  const WHITE = "rgb(255, 255, 255)";
  const GREEN = "rgb(30, 255, 0)";
  // Wowhead tooltip: rebuilt from text and whitelisted classes, never as html
  await selectRow("Copper Mace");
  await waitFor(`document.querySelector('#detail .tipbox .wrow')`, "Wowhead tooltip box");
  eq("Wowhead tooltip box: lines, two-column row, coin, hostile parts and styles dropped",
    await ev(`(() => {
      const b = document.querySelector('#detail .tipbox');
      const rows = [...b.querySelectorAll('.tiptitle, .tipbody > div')];
      const coin = b.querySelector('.w-moneysilver');
      return {
        lines: rows.map((r) => r.classList.contains('wrow') ? [r.children[0].textContent, r.children[1].textContent] : r.textContent),
        titleColor: getComputedStyle(b.querySelector('.tiptitle span')).color,
        coin: coin.textContent,
        links: [b.querySelectorAll('a').length, b.textContent.includes('link')],
        hostile: b.querySelectorAll('img, script, style, [style], [href], [onerror]').length,
        attrs: [...b.querySelectorAll('*')].every((e) => [...e.attributes].every((a) => a.name === 'class')),
        styledLook: getComputedStyle(rows[4]).color,
        xss: typeof window.__xss,
      };
    })()`),
    { lines: ["Copper Mace", "Item Level 15", "Binds when picked up", ["One-Hand", "Mace"], "link styled", "Sell Price: 15"],
      titleColor: GREEN, coin: "15",
      links: [0, true], hostile: 0, attrs: true, styledLook: WHITE, xss: "undefined" });

  // Item quality colors: tooltip title; the heading is always white
  const qColors = () => ev(`(() => {
    const c = (e, p) => e ? getComputedStyle(e)[p] : null;
    const d = document.querySelector('#detail');
    return [c(d.querySelector('.dname'), 'color'), c(d.querySelector('.tiptitle'), 'color')];
  })()`);
  await clickTab("Tailoring");
  for (const [label, row, want] of [
    ["uncommon output", "Brown Linen Shirt", [WHITE, GREEN]],
    ["no quality: white title", "Brown Linen Robe", [WHITE, WHITE]],
    ["rare output with recipe-only tip (white title)", "Bolt of Linen Cloth x2", [WHITE, WHITE]],
  ]) {
    await selectRow(row);
    eq("quality colors: " + label, await qColors(), want);
  }

  // Icons and name colors come from Wowhead: rows, heading, reagents, placeholders
  const ICON = (size, n) => "https://wow.zamimg.com/images/wow/icons/" + size + "/" + n + ".jpg";
  const frameInfo = `(f) => { const i = f.querySelector('.icon'), b = f.querySelector('.iconborder'); return {tag: i.tagName, src: i.src || null, ph: i.classList.contains('icon-ph'), size: f.className.match(/f-(small|medium|large)/)?.[1], border: !!b && b.getAttribute('aria-hidden') === 'true'}; }`;
  const rowOf = (name) => `[...document.querySelectorAll('#list .recipe')].find(e => e.textContent === ${JSON.stringify(name)})`;
  const rowIcon = (name) => ev(`(${frameInfo})(${rowOf(name)}.querySelector('.iconframe'))`);
  const rowColor = (name) => ev(`getComputedStyle(${rowOf(name)}.querySelector('.rname')).color`);
  const headIcon = () => ev(`(${frameInfo})(document.querySelector('#detail .itemrow .iconframe'))`);
  const reagentIcons = () => ev(`[...document.querySelectorAll('#detail .reagent .iconframe')].map(${frameInfo})`);
  await clickTab("Blacksmithing");
  await selectRow("Copper Mace");
  await idle();
  const maceRow = await rowIcon("Copper Mace");
  const head = await headIcon();
  eq("icons: list row small, detail large, each with the Wowhead icon URL of its size class and a border overlay",
    [[maceRow.tag, maceRow.src, maceRow.size, maceRow.border], [head.tag, head.src, head.size, head.border]],
    [["IMG", ICON("small", "inv_mace_01"), "small", true], ["IMG", ICON("large", "inv_mace_01"), "large", true]]);
  eq("row name takes the Wowhead quality color, a row without Wowhead data keeps the default", [await rowColor("Copper Mace"), await rowColor("Dual Thing")], [GREEN, WHITE]);
  await selectRow("Copper Bracers");
  await idle();
  const ingot = await reagentIcons();
  eq("reagent: medium frame with the Wowhead icon", ingot.map((r) => [r.tag, r.src, r.size, r.border]),
    [["IMG", ICON("medium", "inv_ingot_copper"), "medium", true]]);
  await waitFor(`${rowOf("Copper Bracers")}.querySelector('.icon-ph') !== null`, "failed icon swapped to placeholder");
  const failedRow = await rowIcon("Copper Bracers");
  check("image that fails to load is swapped for a placeholder in the same frame", failedRow.ph && failedRow.tag === "SPAN" && failedRow.size === "small" && failedRow.border, failedRow);
  // A recipe with no output item (an enchant) takes icon and tip from the spell of its id
  await clickTab("Enchanting");
  await selectRow("Enchant 2H Weapon - Greater Impact");
  await waitFor(`document.querySelector('#detail .tipbox .tipbody')?.textContent.includes('+7 damage')`, "spell tooltip box");
  await idle();
  const encRow = await rowIcon("Enchant 2H Weapon - Greater Impact");
  const encHead = await headIcon();
  eq("no output item: row and detail icon and the tip box come from the spell",
    [[encRow.src, encRow.size], [encHead.src, encHead.size],
      await ev(`[document.querySelector('#detail .tipbox .tiptitle').textContent, [...document.querySelectorAll('#detail .tipbox .tipbody > div')].map((d) => d.textContent)]`),
      spellLog.includes(13937), netherLog.includes(13937)],
    [[ICON("small", "spell_holy_greaterheal"), "small"], [ICON("large", "spell_holy_greaterheal"), "large"],
      ["Enchant 2H Weapon - Greater Impact", ["5 sec cast", "Reagents:", "Large Radiant Shard (2), Dream Dust", "Permanently enchant a two-handed melee weapon to do +7 damage."]], true, false]);
  // The indent of a block applies to its line only, not again to each text span in it
  eq("indent block: the line is indented, its spans are not",
    await ev(`[...document.querySelectorAll('#detail .tipbox .w-indent')].map((e) => e.tagName)`), ["DIV"]);
  await clickTab("Tailoring");
  await selectRow("Brown Linen Robe");
  await idle();
  const robeRs = await reagentIcons();
  const shirtRow = await rowIcon("Brown Linen Shirt");
  const plainRow = await rowIcon("Plain Thing");
  check("404 (Bolt) and an invalid Wowhead icon name (Coarse Thread): placeholders of the medium frame",
    robeRs.length === 2 && robeRs.every((r) => r.ph && r.tag === "SPAN" && r.size === "medium" && r.border), robeRs);
  eq("placeholders (error body, no output item) keep the row frame",
    [[shirtRow.tag, shirtRow.ph, shirtRow.size], [plainRow.tag, plainRow.ph, plainRow.size]],
    [["SPAN", true, "small"], ["SPAN", true, "small"]]);
  await clickTab("Blacksmithing");

  // Keyboard
  await ev(`document.querySelector('#list .recipe').focus()`);
  await key("ArrowUp", "ArrowUp", 38);
  eq("ArrowUp at the first row stays", await selectedRows(), ["Copper Bracers"]);
  await key("ArrowDown", "ArrowDown", 40);
  eq("ArrowDown moves the selection", [await selectedRows(), await detailName()], [["Copper Mace"], "Copper Mace"]);
  await key("End", "End", 35);
  eq("End goes to the last row", await selectedRows(), ["Dual Thing"]);
  eq("roving tabindex: only the selected row is a tab stop",
    await ev(`[...document.querySelectorAll('#list .recipe[tabindex="0"]')].map(e => e.getAttribute('aria-selected') + ':' + e.textContent)`), ["true:Dual Thing"]);
  await key("ArrowDown", "ArrowDown", 40);
  eq("ArrowDown at the last row stays", await selectedRows(), ["Dual Thing"]);
  await key("Home", "Home", 36);
  eq("Home goes back to the first row", await selectedRows(), ["Copper Bracers"]);

  // Keyboard activation of a tab keeps focus on that tab's button
  await ev(`[...document.querySelectorAll('.tab')].find(e => e.textContent === 'Tailoring').focus()`);
  await key("Enter", "Enter", 13, "\r");
  eq("Enter on a tab selects it and keeps focus on it", [await selectedTabs(), await ev(`document.activeElement.className + ':' + document.activeElement.textContent`)], [["Tailoring"], "tab:Tailoring"]);
  await clickTab("Blacksmithing");

  // Profession updated line
  eq("profession updated line, Blacksmithing (newest is Ana Example's 05/01/2026)", await profline(), "Blacksmithing updated 05/01/2026 12:00");
  await clickTab("Tailoring");
  eq("profession updated line changes on tab switch", await profline(), "Tailoring updated 22/11/2026 21:32");
  eq("malformed members (null, no recipes, bad savedAt): no error, ? date, updated lines unchanged",
    [consoleErrors, (await selectRow("Plain Thing"), await knownRows()), await profline()],
    [[], [["Ana", "14/10 17:46"], ["BadDate", "?"]], "Tailoring updated 22/11/2026 21:32"]);
  await clickTab("Zy Empty");
  eq("empty profession: 0 recipes status, no updated date", [await ev(`document.getElementById('status').textContent`), await profline()], ["0 recipes", "Zy Empty"]);

  // Markup in names renders as literal text
  await clickTab("Zz" + XSS);
  eq("recipe name with markup shown literally", await names(), ["Evil " + XSS]);
  const evil = await detailText();
  check("heading, member and reagent names with markup shown literally",
    (await detailName()) === "Evil " + XSS && evil.includes("Eve" + XSS) && evil.includes("1x " + XSS), evil);
  await setSearch("evil");
  eq("profession name with markup shown literally in search groups", await groups(), ["Zz" + XSS]);
  await setSearch("");
  eq("no injected element and no script ran",
    await ev(`[document.querySelectorAll('#tabs img, #list img, #detail img, img').length, typeof window.__xss]`), [0, "undefined"]);
  await sleep(200); // an injected img would fire onerror soon after insertion
  eq("onerror never fired", await ev(`typeof window.__xss`), "undefined");

  // Layout
  const geo = () => ev(`(() => { const r = (id) => document.getElementById(id).getBoundingClientRect(); const l = r('list'), d = r('detail'), s = r('search'), h = r('share'), sl = r('share-line'), lb2 = document.querySelector('label.searchall').getBoundingClientRect(), tb = r('tabs'); return {st: s.top, slt: sl.top, lab2: lb2.bottom, lab1: lb2.top, tabt: tb.top, sr: s.right, sb: s.bottom, hl: h.left, ht: h.top, sh: document.documentElement.scrollHeight, ih: innerHeight, lr: l.right, lb: l.bottom, dl: d.left, dt: d.top, lw: l.width}; })()`);
  const wide = await geo();
  check("1280x800: no page scroll, panes side by side", wide.sh <= wide.ih && wide.lr <= wide.dl && wide.lw > 0, wide);
  check("1280x800: search left of share box, same row", wide.sr <= wide.hl && wide.ht < wide.sb, wide);
  check("1280x800: search field top lines up with the share line, checkbox above it, tabs below", Math.abs(wide.st - wide.slt) <= 2 && wide.lab2 <= wide.st && wide.sb <= wide.tabt, wide);
  const footerText = () => ev(`document.getElementById('footer').innerText`);
  eq("footer (no recipes.json on the page): the data.json build, then the site version", await footerText(), "WoW Forever 1.60.1.71139 · 1.12.8");
  const foot = await ev(`(() => { const p = document.getElementById('panes').getBoundingClientRect(), f = document.getElementById('footer').getBoundingClientRect(); return {above: f.top - p.bottom, below: innerHeight - f.bottom}; })()`);
  check("1280x800: footer under the panes, the same space below it as above it", foot.above > 0 && Math.abs(foot.above - foot.below) <= 1, foot);
  const metrics =(width, height, mobile) => S("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await metrics(600, 800, false);
  const narrow = await geo();
  const vis = (id) => ev(`getComputedStyle(document.getElementById(${JSON.stringify(id)})).display !== 'none'`);
  check("600px: share box stacks below search, checkbox above search, no overlap with tabs", narrow.ht >= narrow.sb && narrow.lab2 <= narrow.st && narrow.sb <= narrow.tabt, narrow);
  eq("600px: splitter hidden, list shown and detail hidden (one pane at a time)", [await vis("splitter"), await vis("list"), await vis("detail")], [false, true, false]);

  // Phone layout: list, then detail page
  await clickTab("Blacksmithing");
  await metrics(375, 740, true);
  await sleep(100);
  const view = () => ev(`[getComputedStyle(document.getElementById('list')).display !== 'none', getComputedStyle(document.getElementById('detail')).display !== 'none']`);
  const backShown = () => ev(`getComputedStyle(document.querySelector('#detail .backbtn')).display !== 'none'`);
  const histDetail = () => ev(`!!(history.state && history.state.detail)`);
  eq("375x740: initial view is the list, detail hidden", await view(), [true, false]);
  const pane = await ev(`(() => { const l = document.getElementById('list').getBoundingClientRect(), f = document.getElementById('footer').getBoundingClientRect(); return {lb: l.bottom, ft: f.top, fb: f.bottom, ih: innerHeight, sh: document.documentElement.scrollHeight}; })()`);
  check("375x740: no page scroll, the list pane reaches the footer, the footer is inside the viewport", pane.sh <= pane.ih && pane.lb >= pane.ft - 13 && pane.fb <= pane.ih && pane.fb > pane.ft, pane);
  const ph = await ev(`(() => { const t = [...document.querySelectorAll('.tab')].map((e) => e.getBoundingClientRect()); const n = document.getElementById('tabs'); const r = document.querySelector('#list .recipe').getBoundingClientRect(); return {tops: new Set(t.map((b) => Math.round(b.top))).size, th: Math.min(...t.map((b) => b.height)), rh: r.height, scrolls: n.scrollWidth > n.clientWidth, font: getComputedStyle(document.getElementById('search')).fontSize, font2: getComputedStyle(document.getElementById('share-line')).fontSize, sw: document.documentElement.scrollWidth, iw: innerWidth}; })()`);
  check("375x740: tabs on one row, scrolling sideways, tabs and rows at least 40px tall", ph.tops === 1 && ph.scrolls && ph.th >= 40 && ph.rh >= 40, ph);
  check("375x740: inputs are 16px (no iOS zoom), no horizontal overflow", ph.font === "16px" && ph.font2 === "16px" && ph.sw <= ph.iw, ph);
  const fold = () => ev(`(() => { const s = document.getElementById('share'); return {open: document.getElementById('sharetoggle').getAttribute('aria-expanded') === 'true', line: document.getElementById('share-line').checkVisibility(), sum: document.getElementById('sharetoggle').getBoundingClientRect().height}; })()`);
  const folded = await fold();
  check("375x740: share folded: command row hidden, toggle shown", !folded.open && !folded.line && folded.sum >= 40, folded);
  await click("#sharetoggle");
  const unfolded = await fold();
  check("375x740: a tap on the toggle opens the instructions and the command row", unfolded.open && unfolded.line, unfolded);
  await click("#sharetoggle");
  await ev(`document.querySelector('#list .recipe').focus()`);
  await key("ArrowDown", "ArrowDown", 40);
  eq("375x740: arrow key selection keeps the list view", [await view(), await histDetail()], [[true, false], false]);
  await ev(`(() => { const l = document.getElementById('list'); l.style.flex = 'none'; l.style.maxHeight = '90px'; l.scrollTop = 0; })()`);
  await ev(`document.getElementById('list').scrollTop = 30`);
  await click("#list .recipe", 1);
  const top0 = await ev(`listTop`);
  check("375x740: the list was scrolled when the detail opened", top0 > 0, top0);
  eq("375x740: a tap on a recipe shows the detail, hides the list, shows Back, adds a history entry", [await view(), await backShown(), await histDetail()], [[false, true], true, true]);
  const bb = await ev(`(() => { const b = document.querySelector('#detail .backbtn').getBoundingClientRect(), d = document.getElementById('detail').getBoundingClientRect(); return {bt: b.top, dt: d.top, bh: b.height, st: document.getElementById('detail').scrollTop}; })()`);
  check("375x740: Back button at the top of the detail, detail scrolled to 0", bb.bt - bb.dt < 20 && bb.bh >= 40 && bb.st === 0, bb);
  await click("#detail .backbtn");
  await waitFor(`getComputedStyle(document.getElementById('list')).display !== 'none'`, "list after Back");
  eq("375x740: Back shows the list again, list scroll kept, focus on the selected row",
    [await view(), await ev(`document.getElementById('list').scrollTop`), await ev(`document.activeElement.getAttribute('aria-selected') + ':' + document.activeElement.className`)], [[true, false], top0, "true:recipe"]);
  await click("#list .recipe", 1);
  const hlen = await ev(`history.length`);
  await ev(`document.querySelectorAll("#list .recipe")[1].click()`);
  eq("375x740: opening the detail again does not push a second history entry", await ev(`history.length`), hlen);
  await ev(`history.back()`);
  await waitFor(`getComputedStyle(document.getElementById('list')).display !== 'none'`, "list after history.back");
  eq("375x740: the phone back button (history.back) returns to the list", [await view(), await histDetail()], [[true, false], false]);
  await click("#list .recipe", 1);
  const here = await ev(`location.href`);
  await ev(`(() => { const b = document.querySelector('#detail .backbtn'); b.click(); b.click(); })()`);
  await sleep(300);
  eq("375x740: a double tap on Back goes back one entry only, the page stays", [await ev(`location.href`), await view(), await histDetail()], [here, [true, false], false]);
  await ev(`document.querySelector('#list .recipe').focus()`);
  await key("Enter", "Enter", 13, "\r");
  eq("375x740: Enter on a focused row shows the detail", await view(), [false, true]);
  await clickTab("Tailoring");
  await waitFor(`getComputedStyle(document.getElementById('list')).display !== 'none'`, "list after tab change");
  await sleep(100);
  eq("375x740: changing the tab in the detail view returns to the list, history in step", [await view(), await histDetail()], [[true, false], false]);
  const sel = await ev(`document.querySelector('.tab[aria-pressed=true]').getBoundingClientRect().right <= innerWidth + 1 && document.querySelector('.tab[aria-pressed=true]').getBoundingClientRect().left >= -1`);
  check("375x740: the selected tab is scrolled into view", sel);
  await ev(`document.getElementById('list').style.cssText = ''`);
  // Search input in the detail view returns to the list, history in step
  await click("#list .recipe", 1);
  eq("375x740: detail open before the search check", [await view(), await histDetail()], [[false, true], true]);
  await setSearch("a");
  await waitFor(`getComputedStyle(document.getElementById('list')).display !== 'none'`, "list after search input");
  await sleep(100);
  eq("375x740: a search input change in the detail view returns to the list, history in step", [await view(), await histDetail()], [[true, false], false]);
  await setSearch("");
  // Race: a row tap right after leaving the detail (history.back is still pending) must open the detail
  await click("#list .recipe", 1);
  await ev(`(() => { document.querySelector('.tab[aria-pressed=false]').click(); document.querySelector('#list .recipe').click(); })()`);
  await sleep(300);
  eq("375x740: a row tap right after a tab change in the detail view shows the detail, history state is the detail", [await view(), await histDetail()], [[false, true], true]);
  await ev(`history.back()`);
  await waitFor(`getComputedStyle(document.getElementById('list')).display !== 'none'`, "list after race check");
  await sleep(100);

  await metrics(740, 375, true);
  await sleep(100);
  const land = await ev(`(() => { const l = document.getElementById('list').getBoundingClientRect(), d = document.getElementById('detail'); return {lh: l.height, dd: getComputedStyle(d).display, sw: document.documentElement.scrollWidth, iw: innerWidth}; })()`);
  check("740x375: phone layout, one pane (list) with height over 180, no overflow", land.dd === "none" && land.lh > 180 && land.sw <= land.iw, land);

  await click("#list .recipe", 1);
  eq("740x375: detail open before resizing to desktop", await histDetail(), true);
  await metrics(1280, 800, false);
  await waitFor(`!(history.state && history.state.detail)`, "no detail history state after the resize");
  await sleep(100);
  const deskAfter = await ev(`(() => { const l = document.getElementById('list').getBoundingClientRect(), d = document.getElementById('detail').getBoundingClientRect(); return {lr: l.right, dl: d.left, dw: d.width, bb: getComputedStyle(document.querySelector('#detail .backbtn')).display, sum: getComputedStyle(document.getElementById('sharetoggle')).display, line: document.getElementById('share-line').checkVisibility(), p: document.querySelector('#share > p').checkVisibility(), sline: document.getElementById('share-line').getBoundingClientRect().height}; })()`);
  check("1280x800 after the phone checks: both panes, no Back button, share fully shown, no toggle", deskAfter.lr <= deskAfter.dl && deskAfter.dw > 0 && deskAfter.bb === "none" && deskAfter.line && deskAfter.p && deskAfter.sum === "none" && deskAfter.sline > 0, deskAfter);
  await metrics(1280, 800, false);

  // Splitter
  const listW = () => ev(`document.getElementById('list').getBoundingClientRect().width`);
  const barBox = () => center("#splitter");
  const drag = async (dx) => {
    const { x, y } = await barBox();
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse("mouseMoved", x + dx / 2, y, { button: "left", buttons: 1 });
    await mouse("mouseMoved", x + dx, y, { button: "left", buttons: 1 });
    await mouse("mouseReleased", x + dx, y, { button: "left", buttons: 0, clickCount: 1 });
  };
  const resizing = () => ev(`document.body.classList.contains('resizing')`);
  const setViewport = (width) => S("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false });
  const w0 = await listW();
  await drag(200);
  const w1 = await listW();
  check("splitter: dragging right 200px grows the list by about 200px", Math.abs(w1 - w0 - 200) <= 4, { w0, w1 });
  eq("splitter: resizing class removed after the drag ends", await resizing(), false);
  {
    const { x, y } = await barBox();
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
    const during = await resizing();
    await ev(`document.getElementById('splitter').dispatchEvent(new Event('lostpointercapture'))`);
    eq("splitter: resizing class set during a drag, removed when pointer capture is lost", [during, await resizing()], [true, false]);
    await mouse("mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1 });
  }
  await drag(-3000);
  check("splitter: dragging far left stops at the 200px list minimum", Math.abs((await listW()) - 200) < 0.5, await listW());
  await ev(`document.getElementById('splitter').focus()`);
  await key("End", "End", 35);
  const endGeo = await ev(`(() => { const l = document.getElementById('list').getBoundingClientRect(), d = document.getElementById('detail').getBoundingClientRect(); return {lw: l.width, dw: d.width}; })()`);
  await key("Home", "Home", 36);
  const homeW = await listW();
  await key("ArrowRight", "ArrowRight", 39);
  const w2 = await listW();
  check("splitter keys: End leaves the detail pane at least 300px, Home gives the 200px minimum, ArrowRight grows the list",
    endGeo.dw >= 300 - 0.5 && endGeo.dw < 300 + 8 && Math.abs(homeW - 200) < 0.5 && w2 > 200 + 10, { endGeo, homeW, w2 });
  const stored = Number(await ev(`localStorage.getItem('menagerie.listWidth')`));
  await S("Page.navigate", { url: origin + "/index.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render after reload");
  check("splitter: width stored as a percentage and restored after reload", stored > 0 && stored < 100 && Math.abs((await listW()) - w2) < 1, { stored, w2, now: await listW() });
  await ev(`document.getElementById('splitter').focus()`);
  await key("End", "End", 35);
  const wide2 = await listW();
  await setViewport(800);
  await sleep(100);
  const shrunk = await listW();
  await setViewport(1280);
  await sleep(100);
  const back = await listW();
  check("splitter: shrinking the window clamps the list, widening returns it to the wanted width", shrunk < wide2 - 50 && Math.abs(back - wide2) <= 2, { wide2, shrunk, back });
  await ev(`localStorage.clear()`);
  cleared = netherLog.length;
  await S("Page.navigate", { url: origin + "/index.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render after storage clear");
  // Rows ask Wowhead only when the observer sees them: wait for the answers that the cache check below reads, so a quick tab switch cannot skip them.
  const waitStored = (id) => waitFor(`localStorage.getItem('mng.wh.v1.${id}') !== null`, "stored answer for " + id);
  await waitStored(7000);

  // Search
  await clickTab("Tailoring");
  await setSearch("LINEN");
  await waitStored(6238);
  eq("name search (case-insensitive) switches to All view", await groups(), ["Tailoring"]);
  eq("name search results", await names(), ["Bolt of Linen Cloth x2", "Brown Linen Robe", "Brown Linen Shirt"]);
  eq("no tab selected in All view", await selectedTabs(), []);
  eq("All view line reads Search results", await profline(), "Search results");
  eq("first match selected on search change", await selectedRows(), ["Bolt of Linen Cloth x2"]);
  await setSearch("copper");
  eq("name search hits other profession, empty groups hidden", [await groups(), await names()], [["Blacksmithing"], ["Copper Bracers", "Copper Mace"]]);
  // No recipes.json on this page: no search text, so # terms find nothing.
  await setSearch("#two words");
  eq("# term does not search the addon tip", await names(), []);
  await setSearch("#item level");
  eq("# term does not search the Wowhead tooltip text that the browser fetched", await names(), []);
  eq("No matches line and empty detail", [await ev(`document.querySelector('.nomatch')?.textContent`), await detailText()], ["No matches", "No recipe selected"]);
  await setSearch("#.*");
  eq("regex characters are not special", await names(), []);
  await setSearch("  # ");
  eq("only empty terms matches everything", await names(), [
    "Copper Bracers", "Copper Mace", "Dual Thing",
    "Enchant 2H Weapon - Greater Impact",
    "Bolt of Linen Cloth x2", "Brown Linen Robe", "Brown Linen Shirt", "Dual Thing", "Plain Thing", "Recipe 9999",
    "Evil " + XSS]);
  await setSearch("dual");
  eq("same recipe in two professions appears in both groups", [await groups(), await names()], [["Blacksmithing", "Tailoring"], ["Dual Thing", "Dual Thing"]]);
  await click("#list .recipe", 1);
  eq("second occurrence shows the members and date of its own profession", await knownRows(), [["Ana", "14/10 17:46"], ["Ana Example", "22/11 21:32"]]);
  await setSearch("copper");
  await setSearch("");
  eq("clearing search returns to previous tab", [await selectedTabs(), await names()],
    [["Tailoring"], ["Bolt of Linen Cloth x2", "Brown Linen Robe", "Brown Linen Shirt", "Dual Thing", "Plain Thing", "Recipe 9999"]]);
  await setSearch("copper");
  await clickTab("Tailoring");
  eq("clicking a tab clears the search", [await ev(`document.getElementById('search').value`), await selectedTabs()], ["", ["Tailoring"]]);

  // Copy button (real clipboard: read back in the page after a real click)
  eq("share line field holds the exact line", await ev(`document.getElementById('share-line').value`), SHARE_LINE);
  const shareLen = await ev(`document.getElementById('share-line').value.length`);
  check("share line fits the 255 character chat limit", shareLen <= 255, shareLen);
  await click("#copy");
  await waitFor(`document.getElementById('copy').textContent === 'Copied'`, "Copied label");
  eq("clipboard holds the exact share line", await ev(`navigator.clipboard.readText()`), SHARE_LINE);

  // Lazy loading: a row far down the list asks Wowhead only after it scrolls into view
  await S("Page.navigate", { url: origin + "/long.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length === 80`, "long list");
  await idle();
  const longIds = netherLog.slice(netherLog.lastIndexOf(9000 - 1) + 1).filter((i) => i >= 9000);
  const lastRow = `document.querySelectorAll('#list .recipe')[79]`;
  const hasImg = (row) => ev(`!!${row}.querySelector('.iconframe img')`);
  check("rows in view got their icon and color, a row far down has no request and no icon yet",
    longIds.includes(9000) && !longIds.includes(9079) && longIds.length < 80 && await hasImg(`document.querySelectorAll('#list .recipe')[0]`) && !(await hasImg(lastRow)), longIds);
  eq("first row has the Wowhead quality color, the last row the default",
    await ev(`[0, 79].map((i) => getComputedStyle(document.querySelectorAll('#list .recipe')[i].querySelector('.rname')).color)`), ["rgb(163, 53, 238)", WHITE]);
  await ev(`document.getElementById('list').scrollTop = 1e6`);
  await waitFor(`!!${lastRow}.querySelector('.iconframe img')`, "last row icon after scroll");
  await idle();
  const longAll = netherLog.filter((i) => i >= 9000);
  check("scrolling asks for the last row once, every item once, at most 6 requests at a time",
    longAll.includes(9079) && new Set(longAll).size === longAll.length && netherMax <= 6 && netherMax > 1, { netherMax, n: longAll.length });

  // localStorage cache: after a reload, items that were already answered are not asked again
  const seen = new Set(netherLog.slice(cleared));
  check("answers are stored: a hit and a 404 marker, no entry for the 500", await ev(`(() => {
    const g = (i) => localStorage.getItem('mng.wh.v1.' + i);
    return JSON.parse(g(7000)).v.icon === 'inv_mace_01' && JSON.parse(g(6238)).v === null && g(2589) === null;
  })()`));
  const afterReload = netherLog.length;
  await S("Page.navigate", { url: origin + "/index.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render after reload");
  await clickTab("Tailoring");
  await selectRow("Bolt of Linen Cloth x2");
  await idle();
  const again = netherLog.slice(afterReload);
  check("reload: no request for cached items, the 500 item is asked again",
    seen.size > 0 && again.includes(2589) && again.every((i) => i === 2589 || !seen.has(i)), { again, seen: [...seen] });
  eq("cached Wowhead data is used right after the reload (icon of a Blacksmithing row)",
    await (async () => { await clickTab("Blacksmithing"); await idle(); return rowIcon("Copper Mace").then((r) => r.src); })(), ICON("small", "inv_mace_01"));

  // Cache: seeded localStorage values and the request log. First tab is
  // Blacksmithing: the page asks for 2851 (row, detail), 2840 (reagent) and 7000 (row).
  const DAY = 24 * 3600 * 1000;
  const HIT = { icon: "inv_mace_01", quality: 2, tooltip: '<b class="q2">Copper Mace</b>' };
  const entry = (age, v) => JSON.stringify({ t: Date.now() - age, v });
  const loadSeeded = async (page, seed) => {
    await S("Page.navigate", { url: origin + page });
    await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render before seeding");
    await idle();
    await ev(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem('mng.wh.v1.' + k, v); })()`);
    const mark = netherLog.length;
    await S("Page.navigate", { url: origin + page });
    await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render after seeding");
    await idle();
    return netherLog.slice(mark).sort();
  };
  const fresh = { 2851: entry(1000, HIT), 2840: entry(1000, HIT), 7000: entry(1000, HIT) };
  eq("cache: fresh hits are not requested", await loadSeeded("/index.html", fresh), []);
  eq("cache: a hit older than 7 days is asked again, a 6 day old hit is not",
    await loadSeeded("/index.html", { ...fresh, 7000: entry(8 * DAY, HIT), 2851: entry(6 * DAY, HIT) }), [7000]);
  eq("cache: a missing marker older than 1 day is asked again, a fresh one is not",
    await loadSeeded("/index.html", { ...fresh, 2840: entry(2 * DAY, null), 2851: entry(DAY / 4, null) }), [2840]);
  eq("cache: invalid JSON, an array and a hostile field are ignored and asked again",
    await loadSeeded("/index.html", { 2851: "not json{", 7000: "[1,2]", 2840: entry(1000, { icon: "../x", quality: 2, tooltip: "t" }) }), [2840, 2851, 7000]);
  eq("cache: wrong-typed fields are corrupt, the entry is replaced by the answer",
    [await loadSeeded("/index.html", { ...fresh, 7000: entry(1000, { icon: "inv_mace_01", quality: "2", tooltip: {} }) }),
      await ev(`JSON.parse(localStorage.getItem('mng.wh.v1.7000')).v.quality`)], [[7000], 2]);

  // A late answer for an earlier selection does not touch the current detail pane.
  await loadSeeded("/index.html", {});
  await ev(`localStorage.clear()`);
  netherDelay[7000] = 700;
  await S("Page.navigate", { url: origin + "/index.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render with slow mace");
  await selectRow("Copper Mace");
  await selectRow("Copper Bracers");
  await idle();
  const lateDetail = await ev(`[document.querySelector('#detail .dname').textContent, document.querySelector('#detail .tiptitle')?.textContent, document.querySelectorAll('#detail .wrow').length]`);
  eq("late answer for a previous selection does not overwrite the detail pane", lateDetail, ["Copper Bracers", "Copper Bracers", 0]);
  delete netherDelay[7000];

  // Urgent jumps the queue: a row that waits behind 6 running requests is asked next once it is selected.
  await loadSeeded("/long.html", {});
  await ev(`localStorage.clear()`);
  for (let i = 9000; i < 9080; i++) netherDelay[i] = 500;
  const markLong = netherLog.length;
  await S("Page.navigate", { url: origin + "/long.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length === 80`, "long list");
  for (let i = 0; i < 100 && netherLog.length - markLong < 6; i++) await sleep(20);
  await sleep(60);
  const queuedRow = 12;
  const runningNow = netherLog.slice(markLong);
  await ev(`document.querySelectorAll('#list .recipe')[${queuedRow}].click()`);
  await idle();
  const order = netherLog.slice(markLong);
  check("urgent: a selected row that still waits in the queue is requested right after the running ones",
    !runningNow.includes(9000 + queuedRow) && order.length > 6 && order[6] === 9000 + queuedRow, { runningNow, order: order.slice(0, 10) });
  for (let i = 9000; i < 9080; i++) delete netherDelay[i];

  // A 500 is not asked again within 60 s, also across re-renders.
  await loadSeeded("/index.html", {});
  const markFirst = netherLog.length;
  await clickTab("Tailoring");
  await selectRow("Bolt of Linen Cloth x2");
  await idle();
  const markFail = netherLog.length;
  await selectRow("Brown Linen Shirt");
  await selectRow("Bolt of Linen Cloth x2");
  await clickTab("Blacksmithing");
  await clickTab("Tailoring");
  await setSearch("linen");
  await setSearch("");
  await idle();
  eq("a 500 answer is asked once, not again on re-render", [netherLog.slice(markFirst).filter((i) => i === 2589).length, netherLog.slice(markFail).includes(2589)], [1, false]);

  // Spell-backed recipes: the spell tip replaces the addon tip, ids stay separate, a 404 keeps the addon tip, hostile ids ask for nothing.
  await S("Page.navigate", { url: origin + "/spell.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "spell page render");
  await ev(`localStorage.clear()`);
  const markItem = netherLog.length;
  const markSpell = spellLog.length;
  const errsBefore = consoleErrors.length;
  await S("Page.navigate", { url: origin + "/spell.html" });
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "spell page reload");
  await selectRow("Ench A");
  await waitFor(`document.querySelector('#detail .tipbox .tipbody')?.textContent.includes('+7 damage')`, "spell tip over the addon tip");
  await idle();
  eq("spell tip box replaces the addon tip, cache keys keep spell and item ids apart",
    [await ev(`document.querySelector('#detail .tipbox').textContent.includes('Addon fallback')`),
      await ev(`[localStorage.getItem('mng.wh.v1.s13937') !== null, localStorage.getItem('mng.wh.v1.13937') !== null]`)], [false, [true, false]]);
  await selectRow("Ench B");
  await idle();
  const encB = await rowIcon("Ench B");
  eq("spell 404: placeholder icon and the addon tip stay",
    [encB.ph, await ev(`document.querySelector('#detail .tipbox').innerText`), spellLog.includes(14000)], [true, "Ench B\nKept addon line", true]);
  await selectRow("Hostile");
  await idle();
  eq("string id s5 as output and reagent: no spell request, no item request, no error",
    [spellLog.slice(markSpell).includes(5), netherLog.slice(markItem).includes(5), consoleErrors.slice(errsBefore)], [false, false, []]);
  // Wowhead page icon right of the detail title: opens the item page, or the spell page for a
  // recipe with no output item, in a new tab; none for an output that is not a valid item id.
  // A button, not a wowhead.com link, so the Wowhead widget gives it no item tooltip.
  const whPage = () => ev(`(() => {
    const b = document.querySelector('#detail h2.dname .whpage');
    if (!b) return null;
    const open = window.open;
    let got = null;
    window.open = (...a) => { got = a; return null; };
    b.click();
    window.open = open;
    return [b.tagName, got, b.title, b.getAttribute('aria-label'), document.querySelectorAll('#detail h2.dname a').length, document.querySelector('#detail h2.dname').textContent];
  })()`);
  const hostilePage = await whPage();
  await selectRow("Ench A");
  eq("Wowhead page icon: spell page for a recipe with no output, none for the string output s5",
    [await whPage(), hostilePage],
    [["BUTTON", ["https://www.wowhead.com/forever/spell=13937", "_blank", "noopener,noreferrer"], "Open on Wowhead", "Open on Wowhead", 0, "Ench A"], null]);

  // Categories and not learned recipes (recipes.json, the cat pages). Fixture: Blacksmithing has
  // Weapons (known Mace; not learned Sword, Axe), a SEASON OF DISCOVERY category and Armor
  // (known Bracers; not learned Buckle); Tailoring has Cloth, Bags (not learned Silk Bag) and
  // guild recipes that recipes.json lacks ("Other").
  const headInfo = (sel) => ev(`[...document.querySelectorAll(${JSON.stringify("#list " + sel)})].map(e => [e.querySelector('.catname').textContent, e.querySelector('.catcount').textContent, e.getAttribute('aria-expanded')])`);
  const heads = () => headInfo(".cathead:not(.sechead):not(.sub)"); // categories of the known recipes
  const subHeads = () => headInfo(".cathead.sub"); // categories inside "Not learned"
  const secHead = () => headInfo(".cathead.sechead");
  const loadCat = async (page = "/cat.html") => {
    await S("Page.navigate", { url: origin + page });
    await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "render of " + page);
  };
  await loadCat();
  await ev(`localStorage.clear()`);
  await loadCat();
  eq("categories: known headers in recipes.json order with known counts only, SEASON OF DISCOVERY renamed, rows in file order (not sorted)",
    [await heads(), (await names()).slice(0, 3)],
    [[["Weapons", "1", "true"], ["Season of Discovery", "1", "true"], ["Armor", "1", "true"]], ["Copper Mace", "Dual Thing", "Copper Bracers"]]);
  eq("Not learned: one section at the bottom, open, with the count of all its rows; inner headers in game order with counts, indented; rows in file order",
    [await secHead(), await subHeads(), await names(),
      await ev(`(() => { const l = document.getElementById('listbox').lastElementChild; return [l.querySelector('.catline').classList.contains('linesec'), l.querySelectorAll('.secrows .cathead.sub').length, l.querySelectorAll('.secrows .catrows.sub .recipe').length]; })()`)],
    [[["Not learned", "3", "true"]], [["Weapons", "2", "true"], ["Armor", "1", "true"]],
      ["Copper Mace", "Dual Thing", "Copper Bracers", "Copper Sword", "Bronze Axe", "Iron Buckle"], [true, 2, 3]]);
  eq("categories: tabs are the guild professions plus each recipes.json profession that has recipes (Poisons; not No Recipes), sorted by name, secondary professions (Poisons) after a divider",
    await ev(`[...document.getElementById('tabs').children].map(e => e.classList.contains('tabsep') ? '|' : e.textContent)`), ["Blacksmithing", "Enchanting", "Tailoring", "Zy Empty", "Zz" + XSS, "|", "Poisons"]);
  await clickTab("Poisons");
  eq("profession no member has: no known headers, all its recipes in Not learned, profession line without a date",
    [await heads(), await secHead(), await subHeads(), await names(), await ev(`document.getElementById('proftext').textContent`)],
    [[], [["Not learned", "1", "true"]], [["Poisons", "1", "true"]], ["Deadly Poison"], "Poisons"]);
  await clickTab("Blacksmithing");
  await selectRow("Copper Sword");
  await waitFor(`document.getElementById('detail').innerText.includes('1x L')`, "reagent names from Wowhead");
  const sword = await detailText();
  // Requires: station and tool names, then the tool items: 2840 named by Wowhead, 2320 by data.json, 5956 unknown (404).
  await waitFor(`document.querySelector('#detail .requires')?.textContent.includes('Copper Ingot')`, "requires item name from Wowhead");
  eq("not learned recipe: Requires line with names, then item names (data.json, Wowhead, 'Item <id>'), just above Reagents",
    await ev(`(() => { const r = document.querySelector('#detail .requires'); return [document.querySelectorAll('#detail .requires').length, r.textContent, r.nextElementSibling.textContent]; })()`),
    [1, "Requires: Anvil, Blacksmith Hammer, Copper Ingot, Coarse Thread, Item 5956", "Reagents:"]);
  const reqLinks = () => ev(`[...document.querySelectorAll('#detail .requires a')].map(a => [a.textContent, a.href, a.dataset.wowhead, a.target, a.rel, a.className])`);
  const reqLink = (name, type, id) => [name, "https://www.wowhead.com/forever/" + type + "=" + id, type + "=" + id + "&domain=forever", "_blank", "noopener noreferrer", "reqlink"];
  eq("Requires line: names with a requiresLinks entry (object; item before object) and the items are Wowhead links (tooltip on hover), opened safely",
    await reqLinks(),
    [reqLink("Anvil", "object", 1685), reqLink("Blacksmith Hammer", "item", 5956), reqLink("Copper Ingot", "item", 2840), reqLink("Coarse Thread", "item", 2320), reqLink("Item 5956", "item", 5956)]);
  // A not learned name keeps its quality color, dimmed (filter and opacity), with the site's own
  // quality class and under the live Wowhead stylesheet (universal.css, ".q3 { color: #0070dd !important }").
  const rareNotLearned = await ev(`(() => {
    const n = document.querySelector('#list .recipe.unknown .rname');
    const look = () => { const s = getComputedStyle(n); return [s.color, s.filter !== 'none', Number(s.opacity) < 1]; };
    const was = n.className;
    n.className = 'rname q3';
    const own = look();
    const st = document.createElement('style');
    st.textContent = '.q3 { color: #0070dd !important; }';
    document.head.appendChild(st);
    const wh = look();
    n.className = was;
    st.remove();
    return [own, wh];
  })()`);
  eq("not learned recipe: dimmed row that keeps its quality color (also under the Wowhead quality colours), \"Nobody\" in the Known by list (not in the heading), reagents named by Wowhead when data.json has no name",
    [rareNotLearned,
      await ev(`[...document.querySelectorAll('#detail h3.section')].map(e => e.textContent).filter(t => t.startsWith('Known by'))`),
      await ev(`[...document.querySelectorAll('#detail .known')].map(e => e.textContent)`), sword.includes("4x Copper Ingot")],
    [[["rgb(0, 112, 221)", true, true], ["rgb(0, 112, 221)", true, true]], ["Known by:"], ["Nobody"], true]);
  eq("Wowhead page icon: item page of the output item, also for a not learned recipe",
    await whPage(), ["BUTTON", ["https://www.wowhead.com/forever/item=9501", "_blank", "noopener,noreferrer"], "Open on Wowhead", "Open on Wowhead", 0, "Copper Sword"]);
  await clickTab("Tailoring");
  eq("Other is the last known category and holds guild recipes recipes.json lacks; Not learned comes after it", [await heads(), await secHead(), await subHeads(), await names()],
    [[["Cloth", "3", "true"], ["Other", "3", "true"]], [["Not learned", "1", "true"]], [["Bags", "1", "true"]],
      ["Bolt of Linen Cloth x2", "Brown Linen Shirt", "Brown Linen Robe", "Dual Thing", "Plain Thing", "Recipe 9999", "Silk Bag"]]);
  await selectRow("Silk Bag");
  check("unknown recipe reagent name from data.json wins over Wowhead", (await detailText()).includes("3x Bolt of Linen Cloth"), await detailText());
  await selectRow("Brown Linen Shirt");
  eq("known recipe still shows members from data.json", await knownRows(), [["Ana", "14/10 17:46"], ["Ana Example", "22/11 21:32"]]);
  const reqOf = () => ev(`[...document.querySelectorAll('#detail .requires')].map(e => [e.textContent, e.querySelectorAll('b').length])`);
  eq("known recipe: Requires line from recipes.json, markup shown literally, bad entries (5, null, \"\", \"x\", 0) left out of the good ones", await reqOf(), [["Requires: <b>Needle</b>, Coarse Thread", 0]]);
  eq("Requires line: a name with a hostile requiresLinks entry (markup in the item id, a negative object id) stays plain text, nothing injected",
    [await reqLinks(), await ev(`window.__xss`)], [[reqLink("Coarse Thread", "item", 2320)], undefined]);
  eq("Requires line: label in the line color, names in the game UI red",
    await ev(`(() => { const r = document.querySelector('#detail .requires'); return [getComputedStyle(r).color, getComputedStyle(r.querySelector('.reqnames')).color]; })()`),
    ["rgb(191, 191, 191)", "rgb(255, 32, 32)"]);
  await selectRow("Brown Linen Robe");
  eq("recipe without requires keys: no Requires line", await reqOf(), []);
  await selectRow("Bolt of Linen Cloth x2");
  eq("requires keys with only bad values (a string, a string id, 0, a negative id): no Requires line", await reqOf(), []);

  // Folds: remembered per profession. The known "Weapons" and the "Weapons" inside Not learned fold independently.
  await clickTab("Blacksmithing");
  const store = (id) => ev(`localStorage.getItem('mng.collapsed.${id}')`);
  await click('.cathead[data-cat="1"]');
  eq("fold known Weapons: its rows go, the Weapons inside Not learned stay open, stored for the profession only",
    [await heads(), await subHeads(), await names(), await store(164), await store(197)],
    [[["Weapons", "1", "false"], ["Season of Discovery", "1", "true"], ["Armor", "1", "true"]], [["Weapons", "2", "true"], ["Armor", "1", "true"]],
      ["Dual Thing", "Copper Bracers", "Copper Sword", "Bronze Axe", "Iron Buckle"], '["1"]', null]);
  await click('.cathead[data-cat="u:1"]');
  eq("fold Weapons inside Not learned: known Weapons stays folded, stored with the u: prefix",
    [await heads(), await subHeads(), await names(), await store(164)],
    [[["Weapons", "1", "false"], ["Season of Discovery", "1", "true"], ["Armor", "1", "true"]], [["Weapons", "2", "false"], ["Armor", "1", "true"]],
      ["Dual Thing", "Copper Bracers", "Iron Buckle"], '["1","u:1"]']);
  await selectRow("Copper Bracers");
  await key("ArrowDown", "ArrowDown", 40);
  eq("ArrowDown skips the folded inner category", await selectedRows(), ["Iron Buckle"]);
  await loadCat();
  await clickTab("Blacksmithing");
  eq("both folds are remembered after a reload", [await heads(), await subHeads()],
    [[["Weapons", "1", "false"], ["Season of Discovery", "1", "true"], ["Armor", "1", "true"]], [["Weapons", "2", "false"], ["Armor", "1", "true"]]]);
  await click('.cathead[data-cat="1"]');
  await click('.cathead[data-cat="u:1"]');
  eq("fold: both open again", [await heads(), await subHeads(), await store(164)],
    [[["Weapons", "1", "true"], ["Season of Discovery", "1", "true"], ["Armor", "1", "true"]], [["Weapons", "2", "true"], ["Armor", "1", "true"]], "[]"]);
  await click(".cathead.sechead");
  eq("fold Not learned: section header closed, no inner headers or not learned rows, stored",
    [await secHead(), await subHeads(), await names(), await store(164)],
    [[["Not learned", "3", "false"]], [], ["Copper Mace", "Dual Thing", "Copper Bracers"], '["notlearned"]']);
  await selectRow("Copper Bracers");
  await key("ArrowDown", "ArrowDown", 40);
  eq("ArrowDown skips the folded section: stays on the last known row", await selectedRows(), ["Copper Bracers"]);
  await loadCat();
  await clickTab("Blacksmithing");
  eq("section fold is remembered after a reload", [await secHead(), await names()], [[["Not learned", "3", "false"]], ["Copper Mace", "Dual Thing", "Copper Bracers"]]);
  await click(".cathead.sechead");
  eq("section opens again with its inner folds as they were", [await secHead(), await subHeads()],
    [[["Not learned", "3", "true"]], [["Weapons", "2", "true"], ["Armor", "1", "true"]]]);
  await ev(`localStorage.clear()`);

  // Search: grouped by profession only; known matches first, then not learned (grey), each by name; no headers
  await setSearch("e");
  eq("search: known matches first then not learned ones (grey) in the Blacksmithing group, no headers",
    [await groups(), await ev(`[...document.querySelectorAll('#list .rgroup')].find(g => g.querySelector('h2').textContent === 'Blacksmithing') && [...[...document.querySelectorAll('#list .rgroup')].find(g => g.querySelector('h2').textContent === 'Blacksmithing').querySelectorAll('.recipe')].map(e => [e.textContent, e.classList.contains('unknown')])`),
      await ev(`document.querySelectorAll('#list .cathead').length`)],
    [["Blacksmithing", "Enchanting", "Poisons", "Tailoring", "Zz" + XSS],
      [["Copper Bracers", false], ["Copper Mace", false], ["Bronze Axe", true], ["Copper Sword", true], ["Iron Buckle", true]], 0]);
  await setSearch("#e");
  eq("# term: known and not learned recipes without a matching description stay out", await names(), ["Copper Bracers", "Brown Linen Robe", "Brown Linen Shirt"]);
  await setSearch("#agi");
  eq("# term matches the recipes.json description of known and not learned recipes", [await names(), await ev(`document.querySelectorAll('#list .recipe.unknown').length`)], [["Bronze Axe", "Brown Linen Shirt"], 1]);
  await setSearch("#two words");
  eq("# term does not search the addon tip of a known recipe that has a description", await names(), []);
  await setSearch("#binds #use:");
  eq("multiple # terms all must match", await names(), ["Brown Linen Shirt"]);
  await setSearch("#binds #two words");
  eq("multiple # terms, one fails", await names(), []);
  await setSearch("copper #binds");
  eq("name part plus # term", await names(), ["Copper Bracers"]);
  await setSearch("copper #agi");
  eq("name part and description term must both match", await names(), []);
  await setSearch("#<b>");
  eq("# term is a plain substring, not regex/markup", await names(), ["Brown Linen Robe"]);
  await setSearch("");

  // Search scope checkbox: off = the query filters the selected tab (its categories and Not learned section)
  const box = () => ev(`document.getElementById('searchall').checked`);
  const toggleScope = () => click("#searchall");
  const searchVal = () => ev(`document.getElementById('search').value`);
  await loadCat();
  eq("search scope checkbox: label on by default, nothing stored", [await box(), await ev(`document.querySelector('label.searchall').textContent.trim()`), await ev(`localStorage.getItem('mng.searchAll')`)],
    [true, "Search across all professions", null]);
  await clickTab("Blacksmithing");
  await toggleScope();
  await setSearch("e");
  eq("scope off: tab stays selected, no profession groups, only matching rows under their headers with match counts, empty categories hidden",
    [await selectedTabs(), await groups(), await heads(), await secHead(), await subHeads(), await names(), await profline() .then((t) => t.startsWith("Blacksmithing updated "))],
    [["Blacksmithing"], [], [["Weapons", "1", "true"], ["Armor", "1", "true"]], [["Not learned", "3", "true"]], [["Weapons", "2", "true"], ["Armor", "1", "true"]],
      ["Copper Mace", "Copper Bracers", "Copper Sword", "Bronze Axe", "Iron Buckle"], true]);
  await setSearch("copper");
  eq("scope off: Not learned shows only its matching inner category", [await heads(), await secHead(), await subHeads(), await names()],
    [[["Weapons", "1", "true"], ["Armor", "1", "true"]], [["Not learned", "1", "true"]], [["Weapons", "1", "true"]], ["Copper Mace", "Copper Bracers", "Copper Sword"]]);
  await setSearch("#e");
  eq("scope off: # term matches known rows only, Not learned section gone", [await heads(), await secHead(), await names()], [[["Armor", "1", "true"]], [], ["Copper Bracers"]]);
  await setSearch("copper");
  await click('.cathead[data-cat="1"]');
  eq("scope off: a fold still applies to the filtered view", [await heads(), await names()], [[["Weapons", "1", "false"], ["Armor", "1", "true"]], ["Copper Bracers", "Copper Sword"]]);
  await click('.cathead[data-cat="1"]');
  await key("ArrowDown", "ArrowDown", 40);
  eq("scope off: arrow keys move through the filtered rows", await selectedRows(), ["Copper Sword"]);
  const noMsg = () => ev(`[document.getElementById('listmsg').hidden, document.getElementById('status').textContent]`);
  await setSearch("mace");
  await click('.cathead[data-cat="1"]');
  eq("scope off: all matches in a folded category: no 'No matches', header with count shown", [(await noMsg())[0], (await noMsg())[1].includes("No matches"), await heads(), await names()], [true, false, [["Weapons", "1", "false"]], []]);
  await click('.cathead[data-cat="1"]');
  await setSearch("axe");
  await click('.cathead[data-cat="notlearned"]');
  eq("scope off: all matches in a folded Not learned section: no 'No matches', header with count shown", [(await noMsg())[0], (await noMsg())[1].includes("No matches"), await secHead(), await names()], [true, false, [["Not learned", "1", "false"]], []]);
  await click('.cathead[data-cat="notlearned"]');
  await setSearch("zzqq");
  eq("scope off: no match shows the message", [await names(), await ev(`document.getElementById('listmsg').hidden`), await ev(`document.getElementById('listmsg').textContent`)], [[], false, "No matches"]);
  await setSearch("silk");
  await clickTab("Tailoring");
  eq("scope off: clicking another tab keeps the query and filters that tab", [await searchVal(), await selectedTabs(), await names()], ["silk", ["Tailoring"], ["Silk Bag"]]);
  await setSearch("e");
  await toggleScope();
  eq("switching scope on with a query: All view, no tab selected", [await box(), await selectedTabs(), (await groups()).length > 1, await searchVal()], [true, [], true, "e"]);
  await toggleScope();
  eq("switching scope off again: back on the previous tab, filtered", [await box(), await selectedTabs(), (await groups()).length, (await names()).length > 0], [false, ["Tailoring"], 0, true]);
  await loadCat();
  eq("scope choice is remembered after a reload", [await box(), await ev(`localStorage.getItem('mng.searchAll')`)], [false, "false"]);
  await loadCat("/catnoprof.html");
  await clickTab("E");
  await setSearch("ench a");
  eq("scope off, profession without recipes.json entry (flat list): filtered by the query", [await names(), await ev(`document.querySelectorAll('#list .cathead').length`)], [["Ench A"], 0]);
  await setSearch("");
  await toggleScope();
  await setSearch("copper");
  const allView = (await groups()).length > 0;
  await clickTab("E");
  eq("scope on: query shows the All view; a tab click clears the search", [await box(), allView, await searchVal(), await selectedTabs()], [true, true, "", ["E"]]);
  await ev(`localStorage.setItem('mng.searchAll', "garbage")`);
  await loadCat();
  eq("corrupt stored scope means on", await box(), true);

  eq("each search checkbox is vertically centered on its text (within 1px)",
    await ev(`[...document.querySelectorAll('label.searchopt')].map((l) => { const b = l.querySelector('input').getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(l.lastChild); const t = r.getBoundingClientRect(); return Math.abs((b.top + b.bottom) / 2 - (t.top + t.bottom) / 2) <= 1; })`),
    [true, true]);

  // Not learned checkbox: off = a query skips the not learned recipes
  const ubox = () => ev(`document.getElementById('searchunlearned').checked`);
  const unknownRows = () => ev(`document.querySelectorAll('#list .recipe.unknown').length`);
  eq("not learned checkbox: label on by default, nothing stored", [await ubox(), await ev(`document.querySelector('label.searchunlearned').textContent.trim()`), await ev(`localStorage.getItem('mng.searchUnlearned')`)],
    [true, "Search not learned recipes", null]);
  await setSearch("copper");
  eq("not learned on: All view finds not learned recipes", (await names()).includes("Copper Sword"), true);
  await click("#searchunlearned");
  eq("not learned off: All view shows known matches only", [await ubox(), await unknownRows(), (await names()).includes("Copper Mace")], [false, 0, true]);
  await setSearch("#agi");
  eq("not learned off: a description term finds known recipes only", await names(), ["Brown Linen Shirt"]);
  await setSearch("");
  await clickTab("Blacksmithing");
  await toggleScope();
  await setSearch("copper");
  eq("not learned off, scope off: no Not learned section in the tab results", [await secHead(), await names()], [[], ["Copper Mace", "Copper Bracers"]]);
  await setSearch("");
  eq("not learned off: the tab without a query still shows the Not learned section", (await secHead()).length, 1);
  await loadCat();
  eq("not learned choice is remembered after a reload", [await ubox(), await ev(`localStorage.getItem('mng.searchUnlearned')`)], [false, "false"]);
  await ev(`localStorage.setItem('mng.searchUnlearned', "garbage")`);
  await loadCat();
  eq("corrupt stored not learned choice means on", await ubox(), true);

  // Recipe ID: the detail line, the copy button and the $id search term
  const idText = () => ev(`document.querySelector('#detail .idline').firstChild.textContent`);
  await setSearch("$3319");
  eq("$id finds exactly that recipe, detail shows its ID", [await names(), await detailName(), await idText()], [["Copper Mace"], "Copper Mace", "ID 3319"]);
  await setSearch("$331");
  eq("$id is not a prefix match", await names(), []);
  await setSearch("copper $3319");
  eq("$id plus name part", await names(), ["Copper Mace"]);
  await setSearch("zzz $3319");
  eq("$id plus a name that does not match finds nothing", await names(), []);
  await setSearch("$3319 $2663");
  eq("two different $id terms find nothing", await names(), []);
  await setSearch("$ copper $3319 #");
  eq("a $ without digits is ignored", await names(), ["Copper Mace"]);
  await setSearch("$3320");
  eq("not learned recipe found by $id with the checkbox on, detail shows its ID", [await names(), await idText()], [["Copper Sword"], "ID 3320"]);
  await ev(`window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (v) => { window.__copied.push(v); return Promise.resolve(); } } })`);
  await click("#detail .idcopy");
  await waitFor(`document.querySelector('#detail .idcopy').textContent === 'Copied'`, "ID Copied label");
  eq("copy button writes the digits of the ID", await ev(`window.__copied`), ["3320"]);
  await ev(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } })`);
  await click("#detail .idcopy");
  await waitFor(`document.querySelector('#detail .idcopy').textContent === 'Copy failed'`, "ID Copy failed label");
  await waitFor(`document.querySelector('#detail .idcopy').textContent === 'Copy'`, "ID button label restored");
  await click("#searchunlearned");
  eq("not learned off: $id of a not learned recipe finds nothing", await names(), []);
  await click("#searchunlearned");

  // Ticks: the box in the detail ID line ticks the shown recipe; while something is ticked
  // the list shows boxes (rows, category headers, "All") and the detail shows Copy N IDs
  await setSearch("");
  await clickTab("Blacksmithing");
  await selectRow("Copper Mace");
  const selBox = (name) => rowIndex(name).then((i) => click("#list .recipe .rsel", i));
  const boxesShown = () => ev(`[...document.querySelectorAll('#list .rsel, #list .cattick')].some(e => getComputedStyle(e).display !== 'none')`);
  const ticked = () => ev(`[...document.querySelectorAll('#list .recipe')].filter(e => e.getAttribute('aria-checked') === 'true').map(e => e.textContent)`);
  const checkedAttrs = () => ev(`document.querySelectorAll('#list .recipe[aria-checked]').length`);
  const detBox = () => ev(`document.querySelector('#detail .idsel').checked`);
  // The label of the Copy button, null when hidden or absent
  const ctl = () => ev(`(() => { const c = document.querySelector('#detail .selcopy'); return !!c && !c.hidden && getComputedStyle(c).display !== 'none' ? c.textContent : null; })()`);
  // "All" box: null when hidden, else "checked", "mixed" or "unchecked"
  const allState = () => ev(`(() => { const l = document.getElementById('listall'), b = document.getElementById('listallbox'); if (l.hidden || getComputedStyle(l).display === 'none') return null; return b.indeterminate ? 'mixed' : b.checked ? 'checked' : 'unchecked'; })()`);
  const catBoxSel = (cat) => `.cattick[data-cat="${cat}"]`;
  const catState = (cat) => ev(`(() => { const b = document.querySelector('${catBoxSel(cat)}'); return getComputedStyle(b).display === 'none' ? null : b.getAttribute('aria-checked'); })()`);
  const catBoxClick = (cat) => click(catBoxSel(cat));
  const expanded = (cat) => ev(`document.querySelector('.cathead[data-cat="${cat}"]').getAttribute('aria-expanded')`);
  const fakeClipboard = () => ev(`window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (v) => { window.__copied.push(v); return Promise.resolve(); } } })`);
  const idOf = (name) => rowIndex(name).then((i) => ev(`document.querySelectorAll('#list .recipe .rsel')[${i}].dataset.id`));
  const idMace = await idOf("Copper Mace");
  const idSword = await idOf("Copper Sword");
  const idBracers = await idOf("Copper Bracers");
  const idAxe = await idOf("Bronze Axe");
  eq("nothing ticked: no list boxes, no All, no aria-checked, detail box unchecked, no Copy",
    [await boxesShown(), await allState(), await catState("1"), await checkedAttrs(), await detBox(), await ctl()], [false, null, null, 0, false, null]);
  // Space with no list boxes keeps its old behavior: it selects the focused row
  await ev(`[...document.querySelectorAll('#list .recipe')].find(e => e.textContent === 'Copper Bracers').focus()`);
  await key(" ", "Space", 32, " ");
  eq("space with nothing ticked selects the row as before", [await selectedRows(), await ticked()], [["Copper Bracers"], []]);
  await selectRow("Copper Mace");
  await click("#detail .idsel");
  eq("ticking the detail box shows the list boxes (hidden from the accessibility tree), All and Copy 1 ID, and ticks the shown row",
    [await boxesShown(), await ev(`(() => { const b = document.querySelector('#list .rsel'); return [b.getAttribute('aria-hidden'), b.hasAttribute('role')]; })()`), await allState(), await ctl(), await ticked(), await detBox()],
    [true, ["true", false], "mixed", "Copy 1 ID", ["Copper Mace"], true]);
  const focusBefore = await ev(`document.activeElement.tagName + document.activeElement.textContent`);
  await selBox("Copper Sword");
  eq("a box click does not move the focus", await ev(`document.activeElement.tagName + document.activeElement.textContent`), focusBefore);
  eq("a row box tick: Copy 2 IDs, selected recipe and detail unchanged",
    [await ticked(), await selectedRows(), await detailName(), await ctl()], [["Copper Mace", "Copper Sword"], ["Copper Mace"], "Copper Mace", "Copy 2 IDs"]);
  await selectRow("Copper Sword");
  eq("selecting a ticked recipe shows its detail box checked", await detBox(), true);
  await selectRow("Copper Bracers");
  eq("selecting an unticked recipe shows its detail box unchecked", await detBox(), false);
  await click("#detail .idsel");
  eq("ticking the detail box ticks that row and updates the count", [await ticked(), await ctl()], [["Copper Mace", "Copper Bracers", "Copper Sword"], "Copy 3 IDs"]);
  await click("#detail .idsel");
  eq("unticking the detail box of a ticked recipe unticks its row, the other ticks stay", [await ticked(), await detBox(), await ctl()], [["Copper Mace", "Copper Sword"], false, "Copy 2 IDs"]);
  await selectRow("Copper Mace");
  await click("#detail .idsel");
  await click("#detail .idsel");
  // Tick order is now Sword, Mace
  await fakeClipboard();
  await click("#detail .selcopy");
  await waitFor(`document.querySelector('#detail .selcopy').textContent === 'Copied'`, "select copy Copied label");
  eq("copy writes the IDs separated by spaces in tick order (Sword first, then Mace)", await ev(`window.__copied`), [idSword + " " + idMace]);
  await waitFor(`document.querySelector('#detail .selcopy').textContent === 'Copy 2 IDs'`, "select copy label restored");
  await clickTab("Tailoring");
  await clickTab("Blacksmithing");
  eq("ticks stay after a tab change and back", [await ticked(), await ctl()], [["Copper Mace", "Copper Sword"], "Copy 2 IDs"]);
  await setSearch("bracers");
  eq("a ticked recipe hidden by a search still counts, the shown row is unticked", [await names(), await ticked(), await ctl()], [["Copper Bracers"], [], "Copy 2 IDs"]);
  await setSearch("");
  // Space ticks a focused row while the list boxes show (it does not select or open it), Enter still selects
  await ev(`[...document.querySelectorAll('#list .recipe')].find(e => e.textContent === 'Copper Bracers').focus()`);
  await key(" ", "Space", 32, " ");
  eq("space on a focused row ticks it: selected recipe and detail unchanged, count follows",
    [await ticked(), await selectedRows(), await detailName(), await ctl()], [["Copper Mace", "Copper Bracers", "Copper Sword"], ["Copper Mace"], "Copper Mace", "Copy 3 IDs"]);
  await key(" ", "Space", 32, " ");
  eq("space again unticks it", [await ticked(), await selectedRows(), await ctl()], [["Copper Mace", "Copper Sword"], ["Copper Mace"], "Copy 2 IDs"]);
  await key("Enter", "Enter", 13, "\r");
  eq("enter on the focused row still selects it", [await selectedRows(), await ticked()], [["Copper Bracers"], ["Copper Mace", "Copper Sword"]]);
  await selectRow("Copper Mace");
  // Phone: a tap on a row box ticks, it does not open the detail
  await metrics(375, 740, true);
  await sleep(100);
  await selBox("Copper Bracers");
  eq("375x740: a tap on a row box ticks it and keeps the list view", [await view(), await ticked()], [[true, false], ["Copper Mace", "Copper Bracers", "Copper Sword"]]);
  const hit = await ev(`(() => { const r = document.querySelector('#list .rsel').getBoundingClientRect(); const y = r.top + r.height / 2; return [r.left - 4, r.right + 4].map((x) => document.elementFromPoint(x, y)?.classList.contains('rsel')); })()`);
  eq("375x740: a tap 4px outside the row box edge still hits the box", hit, [true, true]);
  await S("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  // No recipe selected: Copy stays above the empty message while ticks exist
  await setSearch("zzz");
  eq("a search with no match: Copy 3 IDs shows, no detail box, no All", [await names(), await ctl(), await ev(`!!document.querySelector('#detail .idsel')`), await allState()], [[], "Copy 3 IDs", false, null]);
  await fakeClipboard();
  await click("#detail .selcopy");
  await waitFor(`document.querySelector('#detail .selcopy').textContent === 'Copied'`, "select copy Copied label with no recipe");
  eq("copy with no recipe selected writes all ticked IDs in tick order", await ev(`window.__copied`), [[idSword, idMace, idBracers].join(" ")]);
  // Add to list: the ticked IDs go in localStorage with 1 craft, ticks stay, the button turns into a link to the list page
  const addBtn = () => ev(`(() => { const b = document.querySelector('#detail .seladd button'); return !!b && !b.closest('.seladd').hidden && !b.hidden && getComputedStyle(b).display !== 'none' ? b.textContent : null; })()`);
  const addedLink = () => ev(`(() => { const a = document.querySelector('#detail .seladd a'); return !!a && !a.hidden && getComputedStyle(a).display !== 'none' ? [a.textContent, a.getAttribute('href')] : null; })()`);
  const storedList = () => ev(`JSON.parse(localStorage.getItem('mng.list.v1'))`);
  const listLink = () => ev(`(() => { const a = document.getElementById('listlink'); return getComputedStyle(a).display === 'none' ? null : [a.textContent, a.getAttribute('href')]; })()`);
  await click("#detail .seladd button");
  eq("Add works in the empty-detail line (no recipe selected)", [await storedList(), await addedLink()], [{ [idSword]: 1, [idMace]: 1, [idBracers]: 1 }, ["Added", "list.html"]]);
  await waitFor(`!document.querySelector('#detail .seladd button').hidden`, "Add button back after Added", 4000);
  await setSearch("");
  await ev(`localStorage.removeItem('mng.list.v1'); window.dispatchEvent(new StorageEvent('storage', { key: 'mng.list.v1' }))`);
  eq("3 ticked, list empty: Add button reads Add selected 3 to list, no Added link, the list link shows (0)", [await addBtn(), await addedLink(), await listLink()], ["Add selected 3 to list", null, ["My craftable consume list (0)", "list.html"]]);
  await click("#detail .seladd button");
  eq("Add stores the 3 IDs with 1 craft, shows the Added link to list.html, the ticks stay, the top bar shows My craftable consume list (3)",
    [await storedList(), await addedLink(), await addBtn(), (await ticked()).length, await listLink()],
    [{ [idSword]: 1, [idMace]: 1, [idBracers]: 1 }, ["Added", "list.html"], null, 3, ["My craftable consume list (3)", "list.html"]]);
  eq("after Add the focus is on the Added link", await ev(`document.activeElement === document.querySelector('#detail .seladd a')`), true);
  await waitFor(`!document.querySelector('#detail .seladd button').hidden`, "Add button back after Added", 4000);
  eq("after the Added time the Add button is back and has the focus", [await addBtn(), await addedLink(), await ev(`document.activeElement === document.querySelector('#detail .seladd button')`)], ["Add selected 3 to list", null, true]);
  await ev(`localStorage.setItem('mng.list.v1', JSON.stringify({ [${JSON.stringify(idMace)}]: 5 }))`);
  await click("#detail .seladd button");
  eq("Add again: no duplicates, an ID in the list keeps its crafts",
    await storedList(), { [idMace]: 5, [idSword]: 1, [idBracers]: 1 });
  await waitFor(`!document.querySelector('#detail .seladd button').hidden`, "Add button back after Added", 4000);
  await ev(`localStorage.setItem('mng.list.v1', '{bad')`);
  await click("#detail .seladd button");
  eq("a malformed stored list reads as empty: Add replaces it", await storedList(), { [idSword]: 1, [idMace]: 1, [idBracers]: 1 });
  await ev(`localStorage.removeItem('mng.list.v1'); window.dispatchEvent(new StorageEvent('storage', { key: 'mng.list.v1' }))`);
  eq("a storage event with an empty list keeps the list link with (0)", await listLink(), ["My craftable consume list (0)", "list.html"]);
  await ev(`localStorage.setItem('mng.list.v1', JSON.stringify({ '5': 2, '6': 1 })); window.dispatchEvent(new StorageEvent('storage', { key: 'mng.list.v1' }))`);
  eq("a storage event with 2 IDs shows My craftable consume list (2)", await listLink(), ["My craftable consume list (2)", "list.html"]);
  await ev(`window.dispatchEvent(new StorageEvent('storage', { key: null }))`);
  eq("a storage event with key null re-reads the list (cleared by another tab): My craftable consume list (2) stays while 2 IDs exist", await listLink(), ["My craftable consume list (2)", "list.html"]);
  await ev(`localStorage.clear(); window.dispatchEvent(new StorageEvent('storage', { key: null }))`);
  eq("a storage event with key null after localStorage.clear shows the list link with (0)", await listLink(), ["My craftable consume list (0)", "list.html"]);
  // Phones: the header with the longest link text (123 entries) has no overflow
  await ev(`localStorage.setItem('mng.list.v1', JSON.stringify(Object.fromEntries(Array.from({ length: 123 }, (_, i) => [i + 1, 1])))); window.dispatchEvent(new StorageEvent('storage', { key: 'mng.list.v1' }))`);
  for (const [w, h] of [[375, 740], [320, 640]]) {
    await metrics(w, h, true);
    await waitFor(`innerWidth === ${w}`, "phone size " + w);
    const g = await ev(`(() => { const hd = document.querySelector('header'), hr = hd.getBoundingClientRect(), a = document.getElementById('listlink').getBoundingClientRect(), t = hd.querySelector('h1').getBoundingClientRect(); return { sw: document.documentElement.scrollWidth, iw: innerWidth, fit: hd.scrollWidth <= hd.clientWidth && [...hd.children].every((c) => c.hidden || c.getBoundingClientRect().right <= hr.right + 0.5), apart: a.top >= t.bottom - 0.5 || a.left >= t.right - 0.5, text: document.getElementById('listlink').textContent }; })()`);
    check(`${w}x${h}: main page header with "My craftable consume list (123)" fits, the link does not overlap the title, no horizontal scroll`,
      g.fit && g.apart && g.sw <= g.iw && g.text === "My craftable consume list (123)", g);
  }
  await S("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await waitFor(`innerWidth === 1280`, "desktop size");
  await ev(`localStorage.clear(); window.dispatchEvent(new StorageEvent('storage', { key: null }))`);
  // A failed write: the button says Add failed for 2 s and shows no Added link
  await waitFor(`!document.querySelector('#detail .seladd button').hidden`, "Add button back after Added", 4000);
  await ev(`window.__setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('quota'); }`);
  await click("#detail .seladd button");
  eq("a failed write shows Add failed on the button and no Added link", [await addBtn(), await addedLink(), await listLink()], ["Add failed", null, ["My craftable consume list (0)", "list.html"]]);
  await ev(`Storage.prototype.setItem = window.__setItem`);
  await waitFor(`document.querySelector('#detail .seladd button').textContent === 'Add selected 3 to list'`, "Add label back after Add failed", 4000);
  // Stored values that are not a valid list read as dropped entries
  const readList = async (raw) => ev(`(() => { localStorage.setItem('mng.list.v1', ${JSON.stringify(raw)}); return listRead(); })()`);
  for (const [raw, want] of [
    ['{"1":0}', {}], ['{"1":-2}', {}], ['{"1":1.5}', {}], ['{"1":"x"}', {}], ['[1,2]', {}], ['null', {}],
    ['{"abc":2,"01":2,"-3":2,"1.5":2,"":2}', {}], ['{"1":1000,"2":999,"3":5}', { 1: 999, 2: 999, 3: 5 }],
    ['{"1":0,"2":3,"3":"x","abc":1,"4":2.5}', { 2: 3 }],
  ]) eq("listRead of " + raw, await readList(raw), want);
  await ev(`localStorage.removeItem('mng.list.v1')`);
  // IDs from the data that are names of Object properties find no recipe or item
  eq("data lookups: constructor and __proto__ are not recipes or items",
    await ev(`["constructor", "__proto__", "toString"].map((id) => [recipeInfo(id).name, !!recipeInfo(id).noData, hasItemName(id), itemName(id)])`),
    ["constructor", "__proto__", "toString"].map((id) => ["Recipe " + id, true, false, "Item " + id]));
  // Untick one by one: the boxes go away with the last tick, the detail box stays
  await selBox("Copper Bracers");
  await selBox("Copper Mace");
  eq("unticking two of three keeps the boxes", [await boxesShown(), await ticked(), await ctl()], [true, ["Copper Sword"], "Copy 1 ID"]);
  await selBox("Copper Sword");
  eq("unticking the last tick hides the boxes, All, aria-checked and Copy; the detail box stays",
    [await boxesShown(), await allState(), await checkedAttrs(), await ctl(), await detBox(), await ev(`getComputedStyle(document.querySelector('#detail .idsel')).display !== 'none'`)], [false, null, 0, null, false, true]);
  eq("nothing ticked: the Add button is hidden", await addBtn(), null);

  // Space on a row that unticks the last tick: the keyup must not click the row (select it, open the phone detail)
  await selectRow("Copper Bracers");
  await click("#detail .idsel");
  await selectRow("Copper Mace");
  await metrics(375, 740, true);
  await sleep(100);
  await ev(`[...document.querySelectorAll('#list .recipe')].find(e => e.textContent === 'Copper Bracers').focus()`);
  await key(" ", "Space", 32, " ");
  eq("375x740: space on a row that unticks the last tick does not select it or open the detail",
    [await ticked(), await selectedRows(), await view()], [[], ["Copper Mace"], [true, false]]);
  await S("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(100);

  // "All": the rows the list shows (folded categories too), other tabs are not touched
  await click("#detail .idsel");
  await click('.cathead[data-cat="3"]');
  eq("Armor folded, Mace ticked: All is mixed", [await expanded("3"), await allState()], ["false", "mixed"]);
  await click("#listallbox");
  const allTicked = [await allState(), await ctl()];
  await click('.cathead[data-cat="3"]');
  eq("All ticks every shown row, the folded ones too (Copy 6 IDs), and is checked",
    [allTicked, await ticked()], [["checked", "Copy 6 IDs"], ["Copper Mace", "Dual Thing", "Copper Bracers", "Copper Sword", "Bronze Axe", "Iron Buckle"]]);
  await selBox("Dual Thing");
  const oneOff = [await allState(), await ctl()];
  await clickTab("Tailoring");
  eq("unticking one row makes All mixed; on another tab All shows unchecked, the ticks of the first tab count",
    [oneOff, await allState(), await ctl()], [["mixed", "Copy 5 IDs"], "unchecked", "Copy 5 IDs"]);
  await click("#listallbox");
  const tailoring = (await names()).length;
  eq("All on the Tailoring tab ticks its rows", [await allState(), await ctl()], ["checked", "Copy " + (5 + tailoring) + " IDs"]);
  await click("#listallbox");
  eq("unticking All unticks only the shown rows", [await allState(), await ctl()], ["unchecked", "Copy 5 IDs"]);
  await clickTab("Blacksmithing");
  eq("the other tab kept its ticks", [await allState(), await ticked()], ["mixed", ["Copper Mace", "Copper Bracers", "Copper Sword", "Bronze Axe", "Iron Buckle"]]);
  await click("#listallbox");
  await click("#listallbox");
  eq("unticking All with some ticked: all shown rows ticked first, then all unticked: the selection is empty and the boxes go away",
    [await boxesShown(), await allState(), await ctl()], [false, null, null]);

  // Category boxes: the rows under the header, a click does not fold
  await click("#detail .idsel");
  eq("category boxes show the state of their rows", [await catState("1"), await catState("2"), await catState("3"), await catState("u:1"), await catState("notlearned")], ["true", "false", "false", "false", "false"]);
  await catBoxClick("u:1");
  eq("a category box ticks its rows only and does not fold it", [await ticked(), await expanded("u:1"), await catState("u:1"), await catState("notlearned"), await ctl()],
    [["Copper Mace", "Copper Sword", "Bronze Axe"], "true", "true", "mixed", "Copy 3 IDs"]);
  await fakeClipboard();
  await click("#detail .selcopy");
  await waitFor(`document.querySelector('#detail .selcopy').textContent === 'Copied'`, "category copy Copied label");
  eq("a category adds its rows in list order after the earlier ticks", await ev(`window.__copied`), [[idMace, idSword, idAxe].join(" ")]);
  await catBoxClick("notlearned");
  eq("the Not learned box covers its inner categories", [await ticked(), await catState("u:3"), await catState("notlearned"), await ctl(), await expanded("notlearned")],
    [["Copper Mace", "Copper Sword", "Bronze Axe", "Iron Buckle"], "true", "true", "Copy 4 IDs", "true"]);
  await catBoxClick("notlearned");
  eq("unticking the Not learned box unticks all its rows only", [await ticked(), await catState("u:1"), await catState("notlearned"), await ctl()], [["Copper Mace"], "false", "false", "Copy 1 ID"]);
  await ev(`document.querySelector('${catBoxSel("3")}').focus()`);
  await key(" ", "Space", 32, " ");
  eq("space on a focused category box ticks its rows and does not fold it", [await catState("3"), await expanded("3"), await ctl()], ["true", "true", "Copy 2 IDs"]);
  await key("Enter", "Enter", 13, "\r");
  const enterOff = [await catState("3"), await expanded("3"), await ctl()];
  await key("Enter", "Enter", 13, "\r");
  eq("enter on a focused category box toggles its rows and does not fold it", [enterOff, await catState("3"), await expanded("3"), await ctl()],
    [["false", "true", "Copy 1 ID"], "true", "true", "Copy 2 IDs"]);
  await key("ArrowDown", "ArrowDown", 40);
  await key("Home", "Home", 36);
  await ev(`document.getElementById('listallbox').focus()`);
  await key("End", "End", 35);
  await key("ArrowUp", "ArrowUp", 38);
  eq("arrow keys, Home and End on a category box or the All box do not move the selection", [await selectedRows(), await ctl()], [["Copper Mace"], "Copy 2 IDs"]);
  await catBoxClick("3");
  await catBoxClick("1");
  eq("unticking the last tick through a category box hides all boxes", [await boxesShown(), await allState(), await ctl(), await detBox()], [false, null, null, false]);
  await click('.cathead[data-cat="1"]');
  eq("a click on the header itself still folds it", await expanded("1"), "false");
  await click('.cathead[data-cat="1"]');
  // Search across all professions: All covers the rows of every profession group
  if (!(await box())) await toggleScope();
  await click("#detail .idsel");
  await setSearch("e");
  const allGroups = await groups();
  await click("#listallbox");
  const everyRow = await names();
  eq("search across all professions: All ticks the rows of every group",
    [allGroups.length > 1, await allState(), (await ticked()).sort(), await ctl()], [true, "checked", [...everyRow].sort(), "Copy " + everyRow.length + " IDs"]);
  await click("#listallbox");
  eq("unticking All in that search unticks the rows of every group", [await boxesShown(), await allState(), await ctl()], [false, null, null]);
  await setSearch("");
  await ev(`localStorage.clear()`);
  await loadCat("/order.html");
  eq("known by: oldest save first, equal times by name, missing savedAt last (against name order)",
    await ev(`[...document.querySelectorAll('#detail .known')].map(e => e.children[0].textContent)`), ["Zed", "Amy", "Cy", "Bob"]);

  // Hand-added recipes: "Name*" lines, scan lines unchanged, bad added maps tolerated.
  await loadCat("/added.html");
  const addedKnown = () => ev(`[...document.querySelectorAll('#list .recipe:not(.unknown)')].map(e => e.textContent)`);
  await clickTab("Tailoring");
  eq("hand-added: recipes of a bad added map (string, bad values) and of the old format are listed, the page renders",
    await addedKnown(), ["Brown Linen Shirt", "Brown Linen Robe", "Fifty Cloak", "Sixty Cloak", "Sixty One Cloak", "Ten Cloak", "Recipe 9999"]);
  await selectRow("Brown Linen Shirt");
  eq("hand-added: scan and hand-added lines of one member, oldest first, star only on the hand-added line, old format has no star",
    await knownRows(), [["Old Timer", "21/09 14:13"], ["Ana Example", "22/11 21:32"], ["Ana Example*", "03/12 21:07"]]);
  await selectRow("Fifty Cloak");
  eq("hand-added: time 0 shows ? and goes last", await knownRows(), [["Old Timer", "21/09 14:13"], ["Ana Example*", "?"]]);
  await selectRow("Sixty Cloak");
  eq("hand-added: a bad time value shows ?, a bad key is skipped", await knownRows(), [["Ana Example*", "03/12 21:07"], ["Bad Value*", "?"]]);
  await selectRow("Brown Linen Robe");
  eq("hand-added: a member with a non-object added map keeps its scan line", await knownRows(), [["Bad Text", "18/11 11:06"], ["Ana Example", "22/11 21:32"]]);
  await clickTab("Alchemy");
  eq("hand-added: a manual-only member (no savedAt) makes the recipe known; the others stay in Not learned",
    [await addedKnown(), await ev(`[...document.querySelectorAll('#list .recipe.unknown')].map(e => e.textContent)`)], [["Hand Elixir", "Late Elixir", "Ten Cloak"], ["Nobody Elixir"]]);
  await selectRow("Hand Elixir");
  eq("hand-added: manual-only member shows with a star and its date", await knownRows(), [["Bo Sample*", "03/12 21:08"]]);

  await loadCat("/dbonly.html");
  const dbKnown = () => ev(`[...document.querySelectorAll('#list .recipe:not(.unknown)')].map(e => e.textContent)`);
  const dbUnknown = () => ev(`[...document.querySelectorAll('#list .recipe.unknown')].map(e => e.textContent)`);
  eq("recipe known by a member but only in recipes.json: known with its recipes.json name, not in Not learned",
    [await dbKnown(), (await dbUnknown()).includes("Copper Sword"), (await dbUnknown()).includes("Bronze Axe")], [["Copper Sword", "Bronze Axe"], false, false]);
  await selectRow("Copper Sword");
  await waitFor(`document.getElementById('detail').innerText.includes('4x Copper Ingot')`, "reagent names from Wowhead");
  eq("recipes.json only recipe: detail has reagents and the member, no 'No recipe data'",
    [await detailName(), (await detailText()).includes("No recipe data"), (await detailText()).includes("4x Copper Ingot"), (await knownRows()).map((k) => k[0])], ["Copper Sword", false, true, ["Ng"]]);
  await setSearch("sword");
  eq("search by name finds the recipes.json only recipe", await dbKnown(), ["Copper Sword"]);
  await setSearch("#agi");
  eq("# term matches the recipes.json description of a known recipe that has no addon tip", await dbKnown(), ["Bronze Axe"]);
  await setSearch("");

  await loadCat("/dbwins.html");
  await clickTab("Blacksmithing");
  await selectRow("Copper Bracers x2");
  eq("scanned recipe that recipes.json has: reagents and outputQty from recipes.json, name from the scan",
    [await detailName(), (await detailText()).includes("4x Item 2840"), (await detailText()).includes("6x Item 2840")], ["Copper Bracers", true, false]);
  await clickTab("Tailoring");
  await selectRow("Brown Linen Robe");
  const robeDb = await detailText();
  check("scanned recipe that recipes.json has: reagents shown, no incomplete note from the scan",
    robeDb.includes("3x Bolt of Linen Cloth") && !robeDb.includes("Some reagents are unknown"), robeDb);

  // Gaps: a profession with no recipes.json entry, a spell recipe in cat mode, corrupt stored values
  await loadCat("/catnoprof.html");
  await clickTab("E");
  eq("profession missing in recipes.json: flat list, no headers, no unknown rows",
    [await names(), await ev(`document.querySelectorAll('#list .cathead, #list .recipe.unknown').length`)], [["Ench A", "Ench B", "Hostile"], 0]);
  await loadCat();
  await clickTab("Enchanting");
  await selectRow("Enchant 2H Weapon - Greater Impact");
  eq("spell recipe (no output) in cat mode: header and detail; no Not learned section when the guild knows every recipe",
    [await heads(), await detailName(), await knownRows(), await secHead()], [[["Enchant Weapon", "1", "true"]], "Enchant 2H Weapon - Greater Impact", [["Ana", "14/10 17:46"]], []]);
  for (const bad of ["not json{", '{"a":1}', '"x"', "[null]"]) {
    await ev(`(() => { localStorage.setItem('mng.collapsed.197', ${JSON.stringify(bad)}); })()`);
    await loadCat();
    await clickTab("Tailoring");
    eq("corrupt stored fold values (" + bad + "): defaults apply, Not learned open", [await heads(), await secHead(), await subHeads(), await ev(`document.getElementById('error').hidden`)],
      [[["Cloth", "3", "true"], ["Other", "3", "true"]], [["Not learned", "1", "true"]], [["Bags", "1", "true"]], true]);
  }
  await ev(`localStorage.clear()`);

  // requiresLinks missing or not a map: the page works, station and tool names are plain text, the items stay links.
  for (const page of ["/reqnolinks.html", "/reqbadlinks.html"]) {
    await loadCat(page);
    await clickTab("Blacksmithing");
    await selectRow("Copper Sword");
    await waitFor(`document.querySelector('#detail .requires')?.textContent.includes('Copper Ingot')`, "requires line on " + page);
    eq("requiresLinks " + (page === "/reqnolinks.html" ? "missing" : "not a map") + ": names plain text, items links, no error box",
      [(await reqOf())[0][0], (await reqLinks()).map((l) => l[0]), await ev(`document.getElementById('error').hidden`)],
      ["Requires: Anvil, Blacksmith Hammer, Copper Ingot, Coarse Thread, Item 5956", ["Copper Ingot", "Coarse Thread", "Item 5956"], true]);
  }
  await ev(`localStorage.clear()`);

  // Search filters: >N / <N required level (desc), >rarity / <rarity (recipes.json quality, else data.json item quality)
  await loadCat("/filt.html");
  const filt = async (q) => { await setSearch(q); return names(); };
  eq("level filter includes the value: >50 leaves only the level 50 recipe", await filt("boots >50"), ["Plate Boots"]);
  eq("level filter includes the value: <30 leaves only the level 30 recipe", await filt("boots <30"), ["Cloth Boots"]);
  eq("rarity filter includes the value: >rare needs rare or better, the item quality is the fallback, an invalid recipes.json quality (99) uses it too",
    await filt("boots >rare"), ["Cloth Boots", "Iron Boots", "Leather Boots", "Odd Boots"]);
  eq("rarity filter includes the value: <uncommon", await filt("boots <uncommon"), ["Plate Boots"]);
  eq("name, level range and rarity combine (all must hold)", await filt("boots >40 <50 >uncommon"), ["Iron Boots", "Leather Boots", "Odd Boots", "Plate Boots"]);
  eq("filter tokens work after a # term", await filt("boots #requires >50"), ["Plate Boots"]);
  eq("unknown rarity word and a bare > are ignored", await filt("boots >foo >"), ["Cloth Boots", "Iron Boots", "Leather Boots", "Odd Boots", "Plain Boots", "Plate Boots", "Str Boots"]);
  eq("level filter hides a recipe without Requires Level", await filt("boots >0"), ["Cloth Boots", "Iron Boots", "Leather Boots", "Odd Boots", "Plate Boots", "Str Boots"]);
  eq("rarity filter hides a recipe with no quality and one with an invalid quality (\"3\") and no item quality", await filt(">poor"), ["Cloth Boots", "Iron Boots", "Leather Boots", "Odd Boots", "Plate Boots"]);
  await setSearch("");
  await ev(`localStorage.clear()`);

  // recipes.json missing, hanging or unusable: the flat list, no error box
  const errsCat = consoleErrors.length;
  const flatState = async () => [await names(), await ev(`document.querySelectorAll('#list .cathead').length`), await ev(`document.getElementById('error').hidden`), await ev(`document.getElementById('status').textContent`)];
  for (const page of ["/catfail.html", "/catbad.html", "/catbad2.html", "/catbad3.html", "/catbad4.html"]) {
    await loadCat(page);
    eq("recipes.json fails (" + page + "): flat list, no headers, no error box, status line says so",
      await flatState(), [["Copper Bracers", "Copper Mace", "Dual Thing"], 0, true, "3 recipes (recipe list not loaded)"]);
  }
  // A recipes.json that never answers: typing meanwhile shows nothing, then the flat list comes within the timeout (RECIPES_TIMEOUT_MS in common.js).
  const tHang = Date.now();
  await S("Page.navigate", { url: origin + "/cathang.html" });
  await waitFor(`document.getElementById('listmsg') && document.getElementById('listmsg').textContent === 'Loading...' && !document.getElementById('listmsg').hidden`, "loading line");
  await setSearch("copper");
  await sleep(300);
  const midWait = await names();
  await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "flat list after the recipes timeout");
  const hangMs = Date.now() - tHang;
  eq("recipes.json hangs: nothing shown while waiting, then the flat list with the typed search, no error box",
    [midWait, await flatState(), hangMs < 8000], [[], [["Copper Bracers", "Copper Mace"], 0, true, "2 recipes (recipe list not loaded)"], true]);
  // Only the 404 of the missing file is expected: nothing else may have been logged.
  const expected404 = (e) => /status of 404/.test(e) && e.includes("/missing.json");
  const newErrs = consoleErrors.splice(errsCat).filter((e) => !expected404(e));
  eq("no other console errors from the failing recipes.json pages", newErrs, []);

  // Footer builds: each part only when it is a dotted number, no markup injected
  const footerOf = async (page) => {
    await S("Page.navigate", { url: origin + page });
    await waitFor(`document.querySelectorAll('#list .recipe').length > 0`, "list on " + page);
    return [await footerText(), await ev(`[document.querySelectorAll('#footer *').length, typeof window.__xss]`)];
  };
  eq("footer: both builds when both files have one", await footerOf("/cat.html"), ["WoW Forever 1.60.1.71139 · Recipes 1.60.1.71139 · 1.12.8", [2, "undefined"]]);
  await metrics(375, 740, true);
  await sleep(100);
  const wrap = await ev(`(() => { const f = document.getElementById('footer').getBoundingClientRect(); return {fb: f.bottom, ih: innerHeight, sh: document.documentElement.scrollHeight, sw: document.documentElement.scrollWidth, iw: innerWidth}; })()`);
  check("375x740: footer with both builds: no page scroll, no horizontal overflow, inside the viewport", wrap.sh <= wrap.ih && wrap.sw <= wrap.iw && wrap.fb <= wrap.ih, wrap);
  await metrics(1280, 800, false);
  await sleep(100);
  eq("footer: data.json without a build leaves out that part", await footerOf("/footnodata.html"), ["Recipes 1.60.1.71140 · 1.12.8", [2, "undefined"]]);
  eq("footer: odd builds (markup, a number) are left out, nothing injected", await footerOf("/footodd.html"), ["1.12.8", [2, "undefined"]]);
  const errsFoot = consoleErrors.length;
  eq("footer: recipes.json failed leaves out the Recipes part", await footerOf("/catfail.html"), ["WoW Forever 1.60.1.71139 · 1.12.8", [2, "undefined"]]);
  eq("no other console errors from the footer pages", consoleErrors.splice(errsFoot).filter((e) => !expected404(e)), []);

  // The list page: rows for the stored IDs, detail, remove, Clear, phone
  {
    const LK = "mng.list.v1";
    const lrows = () => ev(`[...document.querySelectorAll('#listbox .lrow')].map(r => [r.querySelector('.rname').textContent, r.closest('.rgroup').querySelector('.catname').textContent])`);
    const stored = () => ev(`localStorage.getItem('${LK}')`);
    const listPage = async (list) => {
      await S("Page.navigate", { url: origin + "/index.html" });
      await ev(`localStorage.setItem('${LK}', ${JSON.stringify(JSON.stringify(list))})`);
      await S("Page.navigate", { url: origin + "/list.html" });
      await waitFor(`document.getElementById('status').textContent !== ''`, "list page");
    };
    await listPage({ 3319: 1, 2663: 2, 2385: 1, 424242: 1 });
    eq("list page: a row per known ID (name order, profession), the unknown ID is skipped", await lrows(),
      [["Copper Bracers", "Blacksmithing"], ["Copper Mace", "Blacksmithing"], ["Brown Linen Shirt", "Tailoring"]]);
    await click("#listbox .recipe", 0);
    const lpDetail = await detailText();
    check("list page: selecting a row shows its title, an ID line without tick or Add, reagents and known by",
      (await detailName()) === "Copper Bracers" && lpDetail.includes("ID 2663") && lpDetail.includes("12x Item 2840") && lpDetail.includes("Known by:")
        && (await ev(`document.querySelectorAll('#detail .idsel, #detail .seladd').length`)) === 0, lpDetail);
    await click('#listbox .rremove[aria-label="Remove Copper Bracers"]');
    eq("list page: [x] removes the row and the stored ID", [await lrows(), JSON.parse(await stored())],
      [[["Copper Mace", "Blacksmithing"], ["Brown Linen Shirt", "Tailoring"]], { 3319: 1, 2385: 1, 424242: 1 }]);
    await S("Page.navigate", { url: origin + "/list.html" });
    await waitFor(`document.querySelector('#listbox .lrow')`, "list page after reload");
    eq("list page: a reload keeps the list", (await lrows()).length, 2);
    await click("#clear");
    eq("list page: Clear empties the list, shows the empty message with the steps to make a list and a link home, hides Clear; both home links go to the site folder, not index.html",
      [await lrows(), JSON.parse(await stored()), await ev(`[...document.getElementById('listmsg').children].map((e) => e.tagName === 'OL' ? [...e.children].map((li) => li.textContent) : e.textContent)`), await ev(`[document.querySelector('#listmsg a').href, document.querySelector('header .listlink').href]`), await ev(`document.getElementById('listtools').hidden`)],
      [[], {}, ["Your list is empty.", "To make a list:",
        ["On the recipes page, click a recipe.", "In the recipe details, tick the box after its ID.", "Tick more recipes in the list.", "Click \"Add selected # to list\"."],
        "On this page, you can set the number of crafts for each recipe. \"Total reagents\" shows all the reagents that you need. \"Copy link\" gives a link to share your list.",
        "Back to the recipes"], [origin + "/", origin + "/"], true]);
    const textOffset = (pane, sel) => `(() => { const p = document.getElementById('${pane}').getBoundingClientRect(), e = document.querySelector('${sel}'), t = e.getBoundingClientRect(), s = getComputedStyle(e); return [Math.round(t.left + parseFloat(s.paddingLeft) - p.left), Math.round(t.top + parseFloat(s.paddingTop) - p.top)]; })()`;
    eq("list page: the empty list text starts at the same place in its pane as \"No recipe selected\" in the detail pane",
      await ev(textOffset("list", "#listmsg .emptyhead")), await ev(textOffset("detail", "#detail .empty")));
    await S("Page.navigate", { url: origin + "/index.html" });
    await waitFor(`document.getElementById('listlink').textContent.endsWith('(0)')`, "index page after Clear");
    eq("index page: the list link shows (0) after Clear", await ev(`getComputedStyle(document.getElementById('listlink')).display !== 'none'`), true);
    // Storage event from another tab: the rows follow, the detail of a kept selection stays
    await listPage({ 3319: 1, 2663: 1, 2385: 1 });
    await click("#listbox .recipe", 0);
    await ev(`window.__dname = document.querySelector('#detail .dname')`);
    const fromOtherTab = (list) => ev(`localStorage.setItem('${LK}', ${JSON.stringify(JSON.stringify(list))}); window.dispatchEvent(new StorageEvent('storage', { key: '${LK}' }))`);
    const sameDetail = () => ev(`window.__dname === document.querySelector('#detail .dname')`);
    const names2 = async () => (await lrows()).map((r) => r[0]);
    await fromOtherTab({ 2663: 1, 3319: 1 });
    eq("list page: a storage event re-renders the rows and keeps the detail of the unchanged selection",
      [await names2(), await detailName(), await sameDetail(), await ev(`document.getElementById('status').textContent`)], [["Copper Bracers", "Copper Mace"], "Copper Bracers", true, "2 recipes"]);
    await fromOtherTab({ 2663: 1 });
    eq("list page: status says 1 recipe", await ev(`document.getElementById('status').textContent`), "1 recipe");
    await fromOtherTab({ 3319: 1 });
    eq("list page: a storage event that drops the selected recipe moves the selection and the detail",
      [await names2(), await detailName(), await sameDetail()], [["Copper Mace"], "Copper Mace", false]);
    // Keyboard: arrows, Home and End move the selection, Delete removes the selected row
    await listPage({ 3319: 1, 2663: 1, 2385: 1 });
    await ev(`document.querySelector('#listbox .recipe[tabindex="0"]').focus()`);
    const cur = () => ev(`document.querySelector('#listbox .recipe[aria-current="true"]').querySelector('.rname').textContent`);
    const seq = [];
    for (const [k, vk] of [["ArrowDown", 40], ["ArrowDown", 40], ["ArrowDown", 40], ["Home", 36], ["End", 35], ["ArrowUp", 38], ["ArrowUp", 38], ["ArrowUp", 38]]) {
      await key(k, k, vk);
      seq.push(await cur());
    }
    eq("list page: ArrowDown/ArrowUp/Home/End move the selection and stop at the ends", seq,
      ["Copper Mace", "Brown Linen Shirt", "Brown Linen Shirt", "Copper Bracers", "Brown Linen Shirt", "Copper Mace", "Copper Bracers", "Copper Bracers"]);
    eq("list page: the Tab stops are the selected row, its crafts input and its [x]",
      await ev(`[...document.querySelectorAll('#listbox [tabindex="0"]')].map(e => e.className)`), ["recipe", "crafts", "rremove"]);
    await key("Delete", "Delete", 46);
    eq("list page: Delete on the focused row removes it, the focus stays on a selected row",
      [await names2(), JSON.parse(await stored()), await ev(`document.activeElement.getAttribute('aria-current')`), await cur()],
      [["Copper Mace", "Brown Linen Shirt"], { 3319: 1, 2385: 1 }, "true", "Copper Mace"]);
    // Groups: professions by name, recipes by name, a count in each header; folding hides the rows
    const FK = "mng.listfolds.v1";
    await listPage({ 3319: 1, 2663: 1, 2385: 1, 7623: 1 });
    const groups = () => ev(`[...document.querySelectorAll('#listbox .rgroup')].map(g => [g.querySelector('.catname').textContent, g.querySelector('.catcount').textContent, g.querySelector('.cathead').getAttribute('aria-expanded'), [...g.querySelectorAll('.rname')].map(n => n.textContent)])`);
    const shownRows = () => ev(`[...document.querySelectorAll('#listbox .recipe')].filter(r => r.getClientRects().length).map(r => r.querySelector('.rname').textContent)`);
    const foldsStored = () => ev(`localStorage.getItem('${FK}')`);
    const bsId = await ev(`document.querySelector('#listbox .rgroup').dataset.prof`);
    eq("list page: groups by profession name, recipes by name inside, a count in each header, all open",
      await groups(), [["Blacksmithing", "2", "true", ["Copper Bracers", "Copper Mace"]], ["Tailoring", "2", "true", ["Brown Linen Robe", "Brown Linen Shirt"]]]);
    await click("#listbox .cathead", 0);
    eq("list page: folding a profession hides its rows, keeps the selection and detail, and stores the fold",
      [await shownRows(), (await groups())[0][2], await detailName(), JSON.parse(await foldsStored())], [["Brown Linen Robe", "Brown Linen Shirt"], "false", "Copper Bracers", [bsId]]);
    await S("Page.navigate", { url: origin + "/list.html" });
    await waitFor(`document.querySelector('#listbox .lrow')`, "list page after reload");
    eq("list page: a reload keeps the fold and selects the first shown row", [await shownRows(), await cur()], [["Brown Linen Robe", "Brown Linen Shirt"], "Brown Linen Robe"]);
    await ev(`localStorage.setItem('${FK}', '{"a":1}')`);
    await S("Page.navigate", { url: origin + "/list.html" });
    await waitFor(`document.querySelector('#listbox .lrow')`, "list page after bad folds");
    eq("list page: bad stored folds leave everything open", (await shownRows()).length, 4);
    // Arrow keys skip the rows of a folded group, also from a selected row inside it
    await click("#listbox .cathead", 0);
    await ev(`document.querySelector('#listbox .cathead').focus()`);
    const arrows = [];
    for (const [k, vk] of [["ArrowDown", 40], ["ArrowUp", 38], ["End", 35], ["Home", 36]]) {
      await key(k, k, vk);
      arrows.push(await cur());
    }
    eq("list page: arrows, Home and End move over shown rows only (the selected row is in the folded group)",
      arrows, ["Brown Linen Robe", "Brown Linen Robe", "Brown Linen Shirt", "Brown Linen Robe"]);
    // Delete on the last shown row before a folded group: the selection stays on a shown row, with focus
    const tailorId = await ev(`document.querySelectorAll('#listbox .rgroup')[1].dataset.prof`);
    await ev(`localStorage.setItem('${FK}', ${JSON.stringify(JSON.stringify([tailorId]))})`);
    await listPage({ 3319: 1, 2663: 1, 2385: 1, 7623: 1 });
    await click("#listbox .recipe", 1);
    await key("Delete", "Delete", 46);
    eq("list page: Delete before a folded group selects the shown row above, focus stays on it",
      [await shownRows(), await cur(), await ev(`document.activeElement.getAttribute('aria-current')`)], [["Copper Bracers"], "Copper Bracers", "true"]);
    // The shared view starts open, whatever is stored, and a fold there writes nothing
    const foldsBefore = await foldsStored();
    await S("Page.navigate", { url: origin + "/list.html?l=0RKWApAFyOo8AYCS9AE" });
    await waitFor(`document.querySelector('#listbox .lrow')`, "shared page");
    const sharedOpen = (await groups()).map((g) => g[2]);
    await click("#listbox .cathead", 0);
    eq("shared view: every profession starts open, a fold hides the rows and writes no fold",
      [sharedOpen, await shownRows(), await foldsStored()], [["true", "true"], ["Brown Linen Shirt"], foldsBefore]);
    await ev(`localStorage.removeItem('${FK}')`);

    // Crafts: Shirt (2 Bolt) x1, Robe (3 Bolt, 1 Thread, incomplete) x2, Bracers (6 Item 2840) x3
    await listPage({ 2385: 1, 7623: 2, 2663: 3 });
    const typeCrafts = (sel, nth, v) => ev(`(() => { const i = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const rowCrafts = () => ev(`[...document.querySelectorAll('#listbox input.crafts')].map(i => i.value)`);
    const detailCrafts = () => ev(`document.querySelector('#detail input.crafts').value`);
    const totalsLines = () => ev(`[...document.querySelectorAll('#totals .reagent')].map(e => e.textContent)`);
    const reagentLines = () => ev(`[...document.querySelectorAll('#detail .reagent')].map(e => e.textContent)`);
    eq("list page: totals sum a shared reagent across recipes times crafts, highest amount first, with the incomplete note",
      [await totalsLines(), await ev(`document.getElementById('totals').innerText.includes('Some reagents are unknown')`), await rowCrafts()],
      [["18x Item 2840", "8x Bolt of Linen Cloth", "2x Coarse Thread"], true, ["3", "2", "1"]]);
    // The order button turns the totals around, keeps the focus, and the order is kept over a reload
    const TOK = "mng.totalsorder.v1";
    const sortBtn = () => ev(`(() => { const b = document.querySelector('#totals .sortbtn'); return [b.textContent, b.getAttribute('aria-label'), document.activeElement === b]; })()`);
    await click("#totals .sortbtn");
    eq("list page: the order button shows the lowest amount first, stores it, keeps the focus",
      [await totalsLines(), await sortBtn(), await ev(`localStorage.getItem('${TOK}')`)],
      [["2x Coarse Thread", "8x Bolt of Linen Cloth", "18x Item 2840"], ["▴", "Lowest amount first. Click for highest first.", true], "asc"]);
    await S("Page.navigate", { url: origin + "/list.html" });
    await waitFor(`document.querySelector('#totals .reagent')`, "list page after reload");
    eq("list page: a reload keeps the lowest amount first", (await totalsLines())[0], "2x Coarse Thread");
    await S("Page.navigate", { url: origin + "/list.html?l=0RKWApAF" });
    await waitFor(`document.querySelector('#totals .reagent')`, "shared page");
    const sharedFirst = (await totalsLines())[0];
    await click("#totals .sortbtn");
    eq("shared view: uses the stored order, a click turns it around but stores nothing",
      [sharedFirst, (await sortBtn())[0], await ev(`localStorage.getItem('${TOK}')`)], ["2x Bolt of Linen Cloth", "▾", "asc"]);
    await ev(`localStorage.removeItem('${TOK}')`);
    await listPage({ 2385: 1, 7623: 2, 2663: 3 });
    await click("#listbox .recipe", 1);
    eq("list page: the detail shows the crafts and the per-craft counts times crafts", [await detailCrafts(), await reagentLines()], ["2", ["6x Bolt of Linen Cloth", "2x Coarse Thread"]]);
    await typeCrafts("#listbox input.crafts", 1, "5");
    eq("list page: a crafts change in the row updates the detail, the totals and the stored list",
      [await detailCrafts(), await reagentLines(), await totalsLines(), JSON.parse(await stored())],
      ["5", ["15x Bolt of Linen Cloth", "5x Coarse Thread"], ["18x Item 2840", "17x Bolt of Linen Cloth", "5x Coarse Thread"],{ 2385: 1, 7623: 5, 2663: 3 }]);
    await typeCrafts("#detail input.crafts", 0, "4");
    eq("list page: a crafts change in the detail updates the row, the detail counts, the totals and the stored list",
      [await rowCrafts(), await reagentLines(), await totalsLines(), JSON.parse(await stored())],
      [["3", "4", "1"], ["12x Bolt of Linen Cloth", "4x Coarse Thread"], ["18x Item 2840", "14x Bolt of Linen Cloth", "4x Coarse Thread"],{ 2385: 1, 7623: 4, 2663: 3 }]);
    await ev(`(() => { const d = document.querySelector('#detail'); window.__back = d.querySelector('.backbtn'); window.__copy = d.querySelector('.idcopy'); window.__copy.focus(); })()`);
    await typeCrafts("#detail input.crafts", 0, "6");
    eq("list page: a crafts change in the detail keeps the Back and Copy buttons and the focus (a tap on them is not lost)",
      await ev(`[window.__back === document.querySelector('#detail .backbtn'), window.__copy === document.querySelector('#detail .idcopy'), document.activeElement === window.__copy]`), [true, true, true]);
    const invalid = [];
    const badValues = ["", "0", "1000", "2.5", "-3", "1e2"];
    for (const bad of badValues) {
      await typeCrafts("#listbox input.crafts", 1, bad);
      invalid.push([bad, await rowCrafts(), await detailCrafts(), JSON.parse(await stored())[7623]]);
    }
    eq("list page: invalid crafts go back to the last valid value ([value, rows, detail, stored])",
      invalid, badValues.map((bad) => [bad, ["3", "6", "1"], "6", 6]));
    await typeCrafts("#listbox input.crafts", 1, "999");
    eq("list page: 999 is the largest accepted crafts value", JSON.parse(await stored())[7623], 999);
    await ev(`document.querySelectorAll('#listbox input.crafts')[1].focus()`);
    await key("Delete", "Delete", 46);
    await key("Backspace", "Backspace", 8);
    await key("ArrowDown", "ArrowDown", 40);
    eq("list page: Delete, Backspace and arrows inside a crafts input do not remove a row or move the selection",
      [(await lrows()).length, await ev(`document.querySelector('#listbox .recipe[aria-current="true"] .rname').textContent`)], [3, "Brown Linen Robe"]);
    await ev(`document.querySelector('#totals a').focus()`);
    await key("ArrowDown", "ArrowDown", 40);
    await key("End", "End", 35);
    eq("list page: arrow keys on a totals link do not move the selection or the focus",
      await ev(`[document.activeElement.matches('#totals a'), document.querySelector('#listbox .recipe[aria-current="true"] .rname').textContent]`), [true, "Brown Linen Robe"]);
    await fromOtherTab({ 2385: 1, 7623: 7, 2663: 3 });
    eq("list page: a crafts change from another tab updates the detail counts and the row",
      [await detailCrafts(), await reagentLines(), await rowCrafts()], ["7", ["21x Bolt of Linen Cloth", "7x Coarse Thread"], ["3", "7", "1"]]);
    await ev(`window.__setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('quota'); }`);
    await typeCrafts("#listbox input.crafts", 1, "8");
    await ev(`Storage.prototype.setItem = window.__setItem`);
    eq("list page: a refused write puts the old crafts back and shows the error",
      [await rowCrafts(), await detailCrafts(), await ev(`document.getElementById('error').textContent`), JSON.parse(await stored())[7623]],
      [["3", "7", "1"], "7", "Could not save the list", 7]);

    // Stored data that is not a list of known IDs: no row, nothing injected
    await listPage({ abc: 1, "<img src=x onerror=window.__xss=1>": 1, 2663: "<script>window.__xss=1</script>" });
    eq("list page: hostile stored data shows no row and injects nothing",
      [await lrows(), await ev(`document.querySelectorAll('#listbox *').length`), await ev(`typeof window.__xss`), await ev(`document.getElementById('listmsg').textContent.startsWith('Your list is empty')`)], [[], 0, "undefined", true]);
    await listPage({ 2385: 5000, 7623: 0, 2663: 2 });
    eq("list page: stored crafts over the maximum show 999, 0 drops the entry",
      [await lrows(), await rowCrafts()], [[["Copper Bracers", "Blacksmithing"], ["Brown Linen Shirt", "Tailoring"]], ["2", "999"]]);
    // Share link: encode/decode, Copy link, the shared view, Save and Add
    eq("share code v2: a 0 byte, sorted IDs as deltas with the crafts when over 1, varints in URL-safe base64; IDs past 2^31 round trip",
      [await ev(`encodeList([[3319, 7], [2385, 1], [2663, 999]])`), await ev(`decodeList(encodeList([[2385, 2], [3000000000, 1], [4503599627370495, 3]]))`)],
      ["AKIlrQTnB6EKBw", { items: [[2385, 2], [3000000000, 1], [4503599627370495, 3]], bad: 0 }]);
    const decoded = [];
    for (const code of ["gAE", "0RKWApAF", "", "zz!", "0RKWAh", "0RIAlgI", "0ZIABQ", "0RKW", "0RL__________38", "0RKWApAF."]) decoded.push(await ev(`decodeList(${JSON.stringify(code)})`));
    const ones = (ids) => ids.map((id) => [id, 1]);
    eq("share code v1 (the old links, crafts 1; ID 128 starts with byte 0x80, not the v2 mark 0): bad input (empty, not base64, nonzero spare bits, zero delta, extra zero byte, cut varint, past the safe maximum) is skipped, not thrown; a dot at the end is not bad",
      decoded, [{ items: ones([128]), bad: 0 }, { items: ones([2385, 2663, 3319]), bad: 0 }, { items: [], bad: 1 }, { items: [], bad: 1 }, { items: [], bad: 1 }, { items: ones([2385, 2663]), bad: 1 }, { items: ones([5]), bad: 1 }, { items: ones([2385]), bad: 1 }, { items: ones([2385]), bad: 1 }, { items: ones([2385, 2663, 3319]), bad: 0 }]);
    const decoded2 = [];
    for (const code of ["AKMlAQ", "AKMlAA", "AKMl", "AKMl6Ac", "AKIlACwE", "AA"]) decoded2.push(await ev(`decodeList(${JSON.stringify(code)})`));
    eq("share code v2: crafts 1 or 0 after the flag and cut crafts are bad, crafts over 999 read as 999, a zero delta is bad, a 0 byte alone is an empty list",
      decoded2, [{ items: [], bad: 1 }, { items: [], bad: 1 }, { items: [], bad: 1 }, { items: [[2385, 999]], bad: 0 }, { items: [[2385, 1], [2407, 1], [2409, 1]], bad: 1 }, { items: [], bad: 0 }]);
    const sharedPage = async (own, code) => {
      await S("Page.navigate", { url: origin + "/index.html" });
      await ev(`localStorage.setItem('${LK}', ${JSON.stringify(JSON.stringify(own))})`);
      await S("Page.navigate", { url: origin + "/list.html" + (code === null ? "" : "?l=" + code) });
      await waitFor(`document.getElementById('status').textContent !== ''`, "shared page");
    };
    const shown = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const vis = (id) => ev(`getComputedStyle(document.getElementById('${id}')).display !== 'none'`);
    await listPage({ 2385: 1, 3319: 2, 2663: 1 });
    await ev(`window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (v) => { window.__copied.push(v); return Promise.resolve(); } } })`);
    await click("#copylink");
    await waitFor(`document.getElementById('copylink').textContent === 'Copied'`, "Copy link Copied label");
    const copiedUrl = (await ev(`window.__copied`))[0];
    eq("Copy link copies a list.html URL whose code decodes to the list with its crafts",
      [copiedUrl.startsWith(origin + "/list.html?l="), await ev(`decodeList(${JSON.stringify(new URL(copiedUrl).searchParams.get("l"))})`)], [true, { items: [[2385, 1], [2663, 1], [3319, 2]], bad: 0 }]);
    await click("#clear");
    eq("Copy link is hidden while the list is empty", await vis("listtools"), false);
    // The shared view: unknown IDs and bad parts are skipped with a note
    const own = { 7623: 3, 2663: 5 };
    const ownText = JSON.stringify(own);
    await sharedPage(own, "0RKWApAFyOo8AYCS9AE");
    eq("shared view: only the shared known recipes, no [x], no Clear, no Copy link, Save and Add shown, the note counts the skipped",
      [await lrows(), await shown("#listbox .rremove"), await vis("listtools"), await vis("saveshared"), await vis("addshared"), await ev(`document.getElementById('sharemsg').textContent`)],
      [[["Copper Bracers", "Blacksmithing"], ["Copper Mace", "Blacksmithing"], ["Brown Linen Shirt", "Tailoring"]], 0, false, true, true,
        "Crafts you change here are not saved. 3 recipes in the link were not found."]);
    await click("#listbox .recipe", 0);
    await typeCrafts("#listbox input.crafts", 2, "4");
    await key("Delete", "Delete", 46);
    eq("shared view: crafts start at 1, a crafts edit shows in row, detail and totals, Delete removes nothing, the own list is untouched",
      [await rowCrafts(), await detailCrafts(), await totalsLines(), await shown("#listbox .lrow"), await stored()],
      [["1", "1", "4"], "1", ["8x Bolt of Linen Cloth", "6x Item 2840"], 3, ownText]);
    await ev(`document.querySelectorAll('#listbox input.crafts')[1].focus()`);
    await typeCrafts("#detail input.crafts", 0, "2");
    eq("shared view: a crafts edit in the detail updates the row and still leaves the own list untouched", [await rowCrafts(), await stored()], [["1", "2", "4"], ownText]);
    // A v2 link: the rows start with the crafts of the link (Copper Bracers 2663, Copper Mace 3319, Brown Linen Shirt 2385)
    await sharedPage(own, "AKIlrQTnB6EKBw");
    eq("shared view of a v2 link: the rows show the crafts of the link, the note has no not-found part, the note and its buttons have the font size of Copy link and Clear, Overwrite and Add shown, the own list is untouched",
      [await rowCrafts(), await ev(`document.getElementById('sharemsg').textContent`),
        await ev(`['sharemsg', 'saveshared', 'addshared', 'copylink', 'clear'].map((id) => getComputedStyle(document.getElementById(id)).fontSize)`),
        await ev(`[document.getElementById('saveshared').textContent, document.getElementById('addshared').textContent]`), await stored()],
      [["999", "7", "1"], "Crafts you change here are not saved.", ["15px", "15px", "15px", "15px", "15px"], ["Overwrite my list", "Add to my list"], ownText]);
    await click("#saveshared");
    eq("Overwrite my list of a v2 link stores the crafts of the link", JSON.parse(await stored()), { 2385: 1, 2663: 999, 3319: 7 });
    await sharedPage(own, "AKIlrQTnB6EKBw");
    await click("#addshared");
    eq("Add to my list of a v2 link keeps the own crafts of a recipe in both lists, adds the others with the crafts of the link",
      JSON.parse(await stored()), { 2385: 1, 2663: 5, 3319: 7, 7623: 3 });
    await sharedPage(own, "0RKWApAF");
    await typeCrafts("#listbox input.crafts", 2, "4");
    let addFailed, saveFailed;
    await ev(`window.__setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('quota'); }`);
    try {
      await click("#addshared");
      addFailed = [await ev(`document.getElementById('addshared').textContent`), await ev(`location.search`), await shown("#listbox .rremove")];
      await click("#saveshared");
      saveFailed = await ev(`document.getElementById('saveshared').textContent`);
    } finally {
      await ev(`Storage.prototype.setItem = window.__setItem`);
    }
    eq("shared view: a refused write shows Add failed or Overwrite failed and stays in the shared view", [addFailed, saveFailed, await stored()], [["Add failed", "?l=0RKWApAF", 0], "Overwrite failed", ownText]);
    await click("#addshared");
    eq("Add to my list: adds the shared IDs with their shown crafts, keeps the own entries and their crafts, drops ?l=, switches to the own view",
      [JSON.parse(await stored()), await ev(`location.search`), await shown("#listbox .rremove"), await vis("sharebar"), await vis("listtools")],
      [{ 2385: 4, 2663: 5, 3319: 1, 7623: 3 }, "", 4, false, true]);
    await sharedPage(own, "0RKWApAF");
    await typeCrafts("#listbox input.crafts", 1, "7");
    await click("#saveshared");
    eq("Overwrite my list: replaces the own list with the shared IDs and the shown crafts, drops ?l=, switches to the own view",
      [JSON.parse(await stored()), await ev(`location.search`), (await lrows()).length, await shown("#listbox .rremove")], [{ 2385: 1, 2663: 1, 3319: 7 }, "", 3, 3]);
    await sharedPage({ 2385: 2 }, "zz!");
    eq("shared view with only a bad code: no rows, the note, no Save or Add, the short empty message (not the steps), the own list untouched",
      [await lrows(), await vis("saveshared"), await vis("addshared"), await ev(`document.getElementById('sharemsg').textContent`), await ev(`document.getElementById('listmsg').textContent`), await stored()],
      [[], false, false, "Crafts you change here are not saved. 1 recipe in the link was not found.", "No recipes in this link. Back to the recipes", '{"2385":2}']);
    // Phone: a tap opens the detail, Back returns to the list
    await listPage({ 3319: 1, 2663: 1 });
    await metrics(375, 740, true);
    await waitFor(`innerWidth === 375`, "phone size");
    const lpView = () => ev(`[getComputedStyle(document.getElementById('list')).display !== 'none', getComputedStyle(document.getElementById('detail')).display !== 'none']`);
    eq("375x740: list page shows the list only", await lpView(), [true, false]);
    await click("#listbox .recipe", 1);
    eq("375x740: a tap on a row opens the detail (with a history entry)", [await lpView(), await ev(`!!(history.state && history.state.detail)`), await detailName()], [[false, true], true, "Copper Mace"]);
    await click("#detail .backbtn");
    await waitFor(`getComputedStyle(document.getElementById('list')).display !== 'none'`, "list after Back");
    eq("375x740: Back returns to the list", [await lpView(), await ev(`!!(history.state && history.state.detail)`)], [[true, false], false]);
    const rowGeo = () => ev(`(() => { const r = document.querySelector('#listbox .lrow'), x = r.querySelector('.rremove').getBoundingClientRect(), n = r.querySelector('.rname').getBoundingClientRect(); const h = document.querySelector('header'), hr = h.getBoundingClientRect(); return {sw: document.documentElement.scrollWidth, iw: innerWidth, xw: x.width, xh: x.height, nameW: n.width, cw: r.querySelector('.crafts').getBoundingClientRect().width, nameRight: n.right, xLeft: x.left, headFit: h.scrollWidth <= h.clientWidth && [...h.children].every((c) => c.hidden || (c.getBoundingClientRect().right <= hr.right + 0.5)) }; })()`);
    for (const [w, h] of [[375, 740], [320, 640]]) {
      await metrics(w, h, true);
      await waitFor(`innerWidth === ${w}`, "phone size " + w);
      const g = await rowGeo();
      check(`${w}x${h}: list page has no horizontal overflow, the [x] tap target is at least 40px, the name does not reach the [x], the header fits, the name keeps 100px, the crafts input stays narrow`,
        g.sw <= g.iw && g.xw >= 40 && g.xh >= 40 && g.nameRight <= g.xLeft + 0.5 && g.headFit && g.nameW >= 100 && g.cw <= 60, g);
      // The order button: the heading is no taller than its text, the tap area (the ::before: the padding box of the
      // button, 14px up and 10px down, as far as the totals pane shows it) stays above the first reagent line and is
      // at least 36px tall and 40px wide
      const t = await ev(`(() => { const hd = document.querySelector('#totals .totalshead'), btn = hd.querySelector('.sortbtn'), b = btn.getBoundingClientRect(), bw = parseFloat(getComputedStyle(btn).borderTopWidth), p = document.getElementById('totals').getBoundingClientRect(), r = document.querySelector('#totals .reagent').getBoundingClientRect(); const pb = getComputedStyle(btn, '::before'), top = Math.max(b.top + bw + parseFloat(pb.top), p.top + bw), bottom = Math.min(b.bottom - bw - parseFloat(pb.bottom), p.bottom); return { headH: hd.getBoundingClientRect().height - parseFloat(getComputedStyle(hd).paddingBottom) - parseFloat(getComputedStyle(hd).borderBottomWidth), textH: hd.querySelector('h3').getBoundingClientRect().height, tapBottom: bottom, firstTop: r.top, tapH: bottom - top, tapW: b.width - 2 * bw }; })()`);
      check(`${w}x${h}: Total reagents order button does not make the heading taller, its tap area stays off the first reagent line, 36x40px or more`,
        t.headH <= t.textH + 0.5 && t.tapBottom <= t.firstTop + 0.5 && t.tapH >= 36 && t.tapW >= 40, t);
    }
    await metrics(375, 740, true);
    await waitFor(`innerWidth === 375`, "phone size");
    await listPage({ 3319: 1, 2663: 1, 2385: 1 });
    await click("#listbox .recipe", 0);
    await click("#detail .backbtn");
    await waitFor(`getComputedStyle(document.getElementById('list')).display !== 'none'`, "list after Back");
    await click('#listbox .rremove[aria-label="Remove Copper Bracers"]');
    eq("375x740: [x] on the selected row keeps the list view, selects the next row, adds no history entry",
      [await lpView(), await ev(`!!(history.state && history.state.detail)`), await names2(), await detailName()], [[true, false], false, ["Copper Mace", "Brown Linen Shirt"], "Copper Mace"]);
    // Phone: Copy link and Clear are in the row under the header, as on a desktop
    const toolsGeo = () => ev(`(() => { const t = document.getElementById('listtools').getBoundingClientRect(), h = document.querySelector('header').getBoundingClientRect(), l = document.getElementById('list').getBoundingClientRect(); return [getComputedStyle(document.getElementById('listtools')).display !== 'none', t.top >= h.bottom - 0.5, t.bottom <= l.top + 0.5, t.right <= innerWidth + 0.5]; })()`);
    eq("375x740: Copy link and Clear are shown in a row under the header, above the list", await toolsGeo(), [true, true, true, true]);
    await click("#clear");
    await waitFor(`!document.getElementById('listmsg').hidden`, "empty list after phone Clear");
    eq("375x740: Clear empties the list and stays in the list view", [await ev(`localStorage.getItem('${LK}')`), await lpView()], ["{}", [true, false]]);
    await S("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await waitFor(`innerWidth === 1280`, "desktop size");
    await listPage({ 3319: 1, 2663: 1 });
    eq("desktop: Copy link and Clear are shown in a row under the header, above the list", await toolsGeo(), [true, true, true, true]);
    await ev(`document.getElementById('panes').style.setProperty('--list-w', '200px')`);
    const g200 = await rowGeo();
    check("desktop, list pane at 200px: the recipe name keeps at least 60px, the crafts input stays narrow, the name does not reach the [x]",
      g200.nameW >= 60 && g200.cw <= 60 && g200.nameRight <= g200.xLeft + 0.5, g200);
    await ev(`localStorage.removeItem('${LK}')`);
  }

  // Malformed data.json: the error line shows, not a blank page
  await S("Page.navigate", { url: origin + "/bad.html" });
  await waitFor(`!document.getElementById('error').hidden`, "error line for malformed data");
  eq("malformed data.json shows the error line", await ev(`document.getElementById('error').textContent.startsWith('Could not load bad.json: bad data')`), true);

  eq("no console errors", consoleErrors, []);
  const zamimgSeen = requestUrls.filter((u) => u.includes("wow.zamimg.com"));
  for (let i = 0; i < 40 && zamimgPaused.length < zamimgSeen.length; i++) await sleep(50);
  check("icon requests: only valid names asked for, all intercepted, none reached the network",
    zamimgSeen.length > 0 && zamimgSeen.every((u) => zamimgPaused.includes(u)) && zamimgPaused.every((u) => u.endsWith("/js/tooltips.js") || /^https:\/\/wow\.zamimg\.com\/images\/(wow\/icons\/(small|medium|large)\/[a-z0-9_-]+\.jpg|Icon\/(small|medium|large)\/border\/default\.png|wow\/tooltip\.png|icons\/money-(gold|silver|copper)\.gif)$/.test(u)),
    { zamimgSeen, zamimgPaused });
  eq("every nether request is on the /forever/ path", [netherBad, netherLog.length > 0], [[], true]);
  check("tooltips.js was requested (and answered with an empty script): the site works without it", zamimgSeen.some((u) => u.endsWith("/js/tooltips.js")), zamimgSeen);

  // Fetch failure
  fs.unlinkSync(path.join(siteDir, "data.json"));
  consoleErrors.length = 0;
  await S("Page.navigate", { url: origin + "/index.html" });
  await waitFor(`!document.getElementById('error').hidden`, "error line");
  check("fetch failure shows an error line naming the URL", (await ev(`document.getElementById('error').textContent`)).startsWith("Could not load data.json: "));
  consoleErrors.length = 0; // the 404 itself is logged as an error
  await setSearch("copper");
  await sleep(100);
  eq("no error when typing after a load failure", consoleErrors, []);
}

try {
  await main();
} catch (e) {
  console.log("FAIL test crashed: " + (e && e.stack || e));
  failed++;
} finally {
  await cleanup();
}
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);

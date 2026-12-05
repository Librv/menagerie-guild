"use strict";

// Config of Wowhead's tooltip widget (tooltips.js). It must be set before that
// script loads, so site.js loads first (a script in the page would need an
// inline CSP exception).
window.whTooltips = { colorLinks: false, iconizeLinks: false, renameLinks: false };

// The in-game paste line. Its length must stay <= 255 (chat line limit). Now 248.
const SHARE_LINE = '/run local n,m=0,"" for _,i in ipairs(C_TradeSkillUI.GetAllRecipeIDs()) do if C_TradeSkillUI.GetRecipeInfo(i).learned then n=n+1 m=m..i.."," end end m=n..":"..m for i=1,#m,250 do C_ChatInfo.SendAddonMessage("MngH1Ash40B",m:sub(i,i+249),"GUILD") end';

const $ = (id) => document.getElementById(id);

// Phone layout (the same query is in site.css): one pane at a time, list then detail.
const PHONE_QUERY = "(max-width: 700px), (max-height: 500px)";
const phone = window.matchMedia(PHONE_QUERY);

let data = null;
let recipesDb = null; // recipes.json (all recipes by profession and category), null when it did not load
let scrolledTab = null; // the tab last scrolled into view (the tab row scrolls sideways on phones)
let currentTab = null; // profession ID string
let query = "";
let searchAll = true; // search all professions (All view) or only the selected tab
let searchUnlearned = true; // a query also matches not learned recipes
let visible = []; // [{prof, rec}] in list order
let selected = -1; // index into visible
// Stored folds of a profession (mng.collapsed.<profId>): a list of ids. A known
// category is its plain id ("10", "other"), the "Not learned" section is
// NOT_LEARNED, a category inside it is UNLEARNED_CAT + id ("u:10").
const COLLAPSED_PREFIX = "mng.collapsed.";
const SEARCH_ALL_KEY = "mng.searchAll";
const SEARCH_UNLEARNED_KEY = "mng.searchUnlearned";
const NOT_LEARNED = "notlearned";
const UNLEARNED_CAT = "u:";
let recipesFailed = false; // recipes.json was asked for and did not load
const RECIPES_TIMEOUT_MS = 4000; // wait for recipes.json this long

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// In-game tooltip line colors. The saved tips are plain text, so the color
// comes from the line text.
function tipLineClass(line) {
  if (/^(Use|Equip|Chance on hit):/.test(line)) return "tl tl-green";
  if (/^".*"$/.test(line.trim())) return "tl tl-gold";
  if (line === "Crafting Reagent") return "tl tl-blue";
  if (/^You haven't collected this appearance/.test(line)) return "tl tl-transmog";
  return "tl";
}

// Wowhead tooltip (html from nether.wowhead.com, see the Wowhead data module
// below). The html is never put into the page: DOMParser makes an inert document (no script runs, no image
// loads), and the walk below builds NEW elements from it. Only text is copied
// (as text nodes), and only the whitelisted classes are kept.
const WCLASS = /^(?:q|q(?:10|[0-9])|moneygold|moneysilver|moneycopper|indent)$/;
const WCOLOR = /^q(?:10|[0-9])?$/;
const WSKIP = new Set(["SCRIPT", "STYLE", "IMG", "SVG", "IFRAME", "OBJECT", "EMBED", "VIDEO", "AUDIO", "CANVAS", "TEMPLATE", "NOSCRIPT", "LINK", "META", "TITLE", "HEAD"]);
const WBLOCK = new Set(["TABLE", "TBODY", "THEAD", "TFOOT", "TR", "TD", "TH", "DIV", "P", "UL", "OL", "LI", "H1", "H2", "H3", "H4", "H5", "H6"]);
const wtipCache = new Map(); // ref (item id or spell ref) -> {lines}, or null when it has no usable tooltip

// Active whitelisted classes of an element on top of the inherited ones. A
// quality color class replaces the inherited one. "indent" is a line class
// (blockCls in parseWowhead): on each span too, it pads every piece of text.
function wClasses(e, inherited) {
  let out = inherited;
  for (const c of e.classList || []) {
    if (!WCLASS.test(c) || c === "indent" || out.includes(c)) continue;
    out = WCOLOR.test(c) ? out.filter((x) => !WCOLOR.test(x)).concat(c) : out.concat(c);
  }
  return out;
}

// Parse the html into lines: {segs: [{t, c}], right: [{t, c}] | null, cls}.
// `right` is the second column of a two-column row.
function parseWowhead(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  let lines = [];
  let cur = [];
  let blockCls = "";
  const trim = (segs) => {
    if (segs.length) segs[0].t = segs[0].t.trimStart();
    if (segs.length) segs[segs.length - 1].t = segs[segs.length - 1].t.trimEnd();
    for (let i = segs.length - 1; i > 0; i--) {
      if (segs[i - 1].t.endsWith(" ") && segs[i].t.startsWith(" ")) segs[i].t = segs[i].t.slice(1);
    }
    return segs.filter((s) => s.t !== "");
  };
  // Ends the current line. An empty line is kept only for a <br> (force).
  const push = (force) => {
    const segs = trim(cur);
    cur = [];
    if (segs.length || force) lines.push({ segs, right: null, cls: blockCls });
  };
  const cellSegs = (cell, cls) => {
    const savedLines = lines;
    const savedCur = cur;
    lines = [];
    cur = [];
    walk(cell, wClasses(cell, cls));
    push(false);
    const segs = [];
    for (const l of lines) {
      if (segs.length) segs.push({ t: " ", c: "" });
      segs.push(...l.segs);
    }
    lines = savedLines;
    cur = savedCur;
    return segs;
  };
  function walk(node, cls) {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) {
        const t = n.nodeValue.replace(/\s+/g, " ");
        if (t) cur.push({ t, c: cls.join(" ") });
        continue;
      }
      if (n.nodeType !== 1 || WSKIP.has(n.tagName)) continue;
      if (n.tagName === "BR") {
        push(true);
      } else if (n.tagName === "TR" && n.children.length === 2 &&
          [...n.children].map((c) => c.tagName).sort().join() === "TD,TH") {
        push(false);
        const [a, b] = n.children;
        lines.push({ segs: cellSegs(a, cls), right: cellSegs(b, cls), cls: blockCls });
      } else if (WBLOCK.has(n.tagName)) {
        push(false);
        const saved = blockCls;
        blockCls = [...n.classList].filter((c) => WCLASS.test(c) && !WCOLOR.test(c)).join(" ");
        walk(n, wClasses(n, cls));
        push(false);
        blockCls = saved;
      } else {
        walk(n, wClasses(n, cls));
      }
    }
  }
  walk(doc.body, []);
  push(false);
  const empty = (l) => !l.segs.length && !l.right;
  while (lines.length && empty(lines[0])) lines.shift();
  while (lines.length && empty(lines[lines.length - 1])) lines.pop();
  return { lines };
}

// Parsed Wowhead tooltip of an item or spell (see whRefOfRecipe for refs),
// cached after the first parse. Null when it is not in the memory cache (not
// fetched yet, or Wowhead has no data for it) or has no tooltip.
function wtipOf(ref) {
  const it = ref !== undefined ? whMem.get(ref) : null;
  if (!it || !it.tooltip) return null;
  if (!wtipCache.has(ref)) {
    const m = parseWowhead(it.tooltip);
    wtipCache.set(ref, m.lines.length ? m : null);
  }
  return wtipCache.get(ref);
}

const wClassNames = (c) => c.split(" ").filter((x) => x).map((x) => "w-" + x).join(" ");

function appendSegs(parent, segs) {
  for (const s of segs) {
    parent.appendChild(s.c ? el("span", wClassNames(s.c), s.t) : document.createTextNode(s.t));
  }
}

function wowheadTipBox(m) {
  const tb = el("div", "tipbox");
  const body = el("div", "tipbody");
  m.lines.forEach((l, i) => {
    const line = el("div", "tl " + wClassNames(l.cls));
    if (l.right) {
      line.classList.add("wrow");
      const left = el("span", "wl");
      const right = el("span", "wr");
      appendSegs(left, l.segs);
      appendSegs(right, l.right);
      line.append(left, right);
    } else {
      appendSegs(line, l.segs);
    }
    if (i === 0 && !l.right) {
      line.className = "tiptitle";
      tb.appendChild(line);
    } else {
      body.appendChild(line);
    }
  });
  if (body.children.length) tb.appendChild(body);
  return tb;
}

// Wowhead data module. Each visitor's browser fetches the Forever (WoW Forever)
// tooltip data of an item or a spell from nether.wowhead.com, the same host
// Wowhead's own widget uses. There is no fetch at publish time. An entry is
// {icon, quality, tooltip}; null means Wowhead has no data for it.
// A ref names what to fetch: an item is its number (the id), a spell is the
// string "s<id>". The refs are also the keys of the caches and of the storage
// (after WH_PREFIX), so the keys of items stay as they were before spells.
const WH_URL = "https://nether.wowhead.com/forever/tooltip/";
const WH_PREFIX = "mng.wh.v1.";
const WH_TTL = 7 * 24 * 3600 * 1000;
const WH_MISSING_TTL = 24 * 3600 * 1000;
const WH_MAX_TIP = 20000; // bytes
const WH_CONCURRENCY = 6;
const whMem = new Map(); // ref -> entry or null (known missing)
const whInflight = new Map(); // ref -> promise
const whQueue = []; // jobs not started yet
const whQueued = new Map(); // ref -> its job in whQueue
const whFailed = new Map(); // ref -> time of the last network/5xx failure
const WH_RETRY_MS = 60 * 1000; // no new request for a failed ref before this
let whActive = 0;

const ICON_NAME = /^[a-z0-9_-]+$/;
const validId = (id) => Number.isInteger(id) && id > 0 && id < 1e9;
const SPELL_REF = /^s[1-9][0-9]{0,8}$/;
const validRef = (ref) => validId(ref) || (typeof ref === "string" && SPELL_REF.test(ref));
const spellRef = (id) => (/^[1-9][0-9]{0,8}$/.test(String(id)) ? "s" + id : undefined);
// Ref of what a recipe shows: its output item, or for a recipe with no output
// (an enchant) the spell of its own id. An output that is not a valid item id
// gives no ref (the data is untrusted: a string such as "s5" must not fetch a spell).
const whRefOfRecipe = (rec) => {
  if (rec.r.output === undefined) return spellRef(rec.id);
  return validId(rec.r.output) ? rec.r.output : undefined;
};
// A ref from a dataset value (a string) back to a ref.
const refFromText = (t) => (SPELL_REF.test(t) ? t : Number(t));
const whUrl = (ref) => WH_URL + (typeof ref === "string" ? "spell/" + ref.slice(1) : "item/" + ref);
// Wowhead quality classes go up to 10 (the addon's own range is 0..8, see qualityClass).
const validQuality = (q) => Number.isInteger(q) && q >= 0 && q <= 10;

// Checks outside data (a response or a stored value). Null for an error or a
// value that is not an object; an invalid field is dropped, not trusted.
function whSanitize(j) {
  if (!isObj(j) || j.error) return null;
  return {
    icon: typeof j.icon === "string" && ICON_NAME.test(j.icon) ? j.icon : "",
    quality: validQuality(j.quality) ? j.quality : null,
    tooltip: typeof j.tooltip === "string" && new TextEncoder().encode(j.tooltip).length <= WH_MAX_TIP ? j.tooltip : "",
  };
}

// A stored value must have exactly the shape whSanitize makes: any wrong-typed
// field means the entry is corrupt.
function whStored(v) {
  return isObj(v) &&
    typeof v.icon === "string" && (v.icon === "" || ICON_NAME.test(v.icon)) &&
    (v.quality === null || validQuality(v.quality)) &&
    typeof v.tooltip === "string" && new TextEncoder().encode(v.tooltip).length <= WH_MAX_TIP;
}

// Stored entry: undefined when absent, expired or corrupt (a corrupt or expired
// entry is removed).
function whRead(id) {
  try {
    const key = WH_PREFIX + id;
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    let o = null;
    try { o = JSON.parse(raw); } catch (e) { /* corrupt: dropped below */ }
    const ok = isObj(o) && Number.isFinite(o.t) && (o.v === null || whStored(o.v));
    if (ok && Date.now() - o.t >= 0 && Date.now() - o.t < (o.v === null ? WH_MISSING_TTL : WH_TTL)) {
      return o.v;
    }
    localStorage.removeItem(key);
  } catch (e) { /* storage blocked */ }
  return undefined;
}

// On a quota error, drop the older half of the stored entries.
function whPrune() {
  const found = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith(WH_PREFIX)) continue;
    let t = 0;
    try { t = Number(JSON.parse(localStorage.getItem(k)).t) || 0; } catch (e) { /* corrupt: oldest */ }
    found.push({ k, t });
  }
  found.sort((a, b) => a.t - b.t);
  for (const f of found.slice(0, Math.max(1, Math.ceil(found.length / 2)))) localStorage.removeItem(f.k);
}

function whWrite(id, entry) {
  const value = JSON.stringify({ t: Date.now(), v: entry });
  try {
    try {
      localStorage.setItem(WH_PREFIX + id, value);
    } catch (e) {
      whPrune();
      localStorage.setItem(WH_PREFIX + id, value);
    }
  } catch (e) { /* storage blocked or full: the entry is just not kept */ }
}

// Entry from memory or storage; undefined when unknown.
function whLookup(id) {
  if (whMem.has(id)) return whMem.get(id);
  const stored = whRead(id);
  if (stored !== undefined) whMem.set(id, stored);
  return stored;
}

function whPump() {
  while (whActive < WH_CONCURRENCY && whQueue.length) {
    whActive++;
    whQueue.shift()();
  }
}

// Runs task with at most WH_CONCURRENCY at a time. A failed task gives
// undefined. The job of a waiting id is kept in whQueued, so whPromote can move it.
function whSchedule(id, task, urgent) {
  return new Promise((resolve) => {
    const run = () => {
      whQueued.delete(id);
      task().then(resolve, () => resolve(undefined)).finally(() => { whActive--; whPump(); });
    };
    whQueued.set(id, run);
    if (urgent) whQueue.unshift(run); else whQueue.push(run);
    whPump();
  });
}

// Moves an id that still waits in the queue to the front.
function whPromote(id) {
  const run = whQueued.get(id);
  const i = run ? whQueue.indexOf(run) : -1;
  if (i > 0) {
    whQueue.splice(i, 1);
    whQueue.unshift(run);
  }
}

async function whRequest(id) {
  const res = await fetch(whUrl(id), { credentials: "omit", referrerPolicy: "no-referrer" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("HTTP " + res.status);
  return whSanitize(await res.json());
}

// Resolves to the entry, or null when Wowhead has no data or the request
// failed. Only an answer is cached: a network or 5xx error is not, so a later
// call may try again, but not within WH_RETRY_MS (kept in memory only, so a
// re-render does not fire the same failing request again). `urgent` jumps the
// queue, also for an id that already waits in it.
function getItem(id, urgent) {
  if (!validRef(id)) return Promise.resolve(null);
  const known = whLookup(id);
  if (known !== undefined) return Promise.resolve(known);
  if (whInflight.has(id)) {
    if (urgent) whPromote(id);
    return whInflight.get(id);
  }
  if (whFailed.has(id)) {
    if (Date.now() - whFailed.get(id) < WH_RETRY_MS) return Promise.resolve(null);
    whFailed.delete(id);
  }
  const p = whSchedule(id, () => whRequest(id), urgent).then((entry) => {
    whInflight.delete(id);
    if (entry === undefined) {
      whFailed.set(id, Date.now());
      return null;
    }
    whMem.set(id, entry);
    whWrite(id, entry);
    return entry;
  });
  whInflight.set(id, p);
  return p;
}

// Calls cb(entry) with the entry of an item or spell (null: no data). Synchronous when
// it is already known. `alive` is checked before a late call.
function withItem(id, urgent, alive, cb) {
  if (!validRef(id)) return;
  const known = whLookup(id);
  if (known !== undefined) { cb(known); return; }
  getItem(id, urgent).then((e) => { if (alive()) cb(e); });
}

const whClass = (e) => (e && validQuality(e.quality) ? "q" + e.quality : "");

const byName = (a, b) => a.name.localeCompare(b.name);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const pad = (n) => String(n).padStart(2, "0");

// recipes.json entry of a recipe, or null.
function dbRecipe(id) {
  return recipesDb && Object.hasOwn(recipesDb.recipes, id) ? recipesDb.recipes[id] : null;
}

// The recipe fields of data.json (r), from a recipes.json entry.
function recipeFromDb(d) {
  const r = { outputQty: d.outputQty, reagents: d.reagents || [] };
  if (d.output !== undefined) r.output = d.output;
  return r;
}

const descOf = (d) => (typeof d.desc === "string" ? d.desc : "");

// data.json has the recipe unless no member scanned it (added by hand in the
// addon): then recipes.json supplies name, reagents, output and description.
// noData is set when neither source has the recipe.
function recipeInfo(id) {
  const r = data.recipes[id];
  const d = dbRecipe(id);
  if (r) return { id, name: r.name || (d && d.name) || "Recipe " + id, r, desc: d ? descOf(d) : "" };
  if (d) return { id, name: d.name, r: recipeFromDb(d), desc: descOf(d), fromDb: true };
  return { id, name: "Recipe " + id, r: {}, noData: true };
}

function hasItemName(id) {
  const it = data.items[id];
  return Boolean(it && it.name);
}

function itemName(id) {
  return hasItemName(id) ? data.items[id].name : "Item " + id;
}

// Item name from the loaded Wowhead tooltip (its first line), or null.
function whName(id) {
  const t = wtipOf(id);
  return t && t.lines[0] && t.lines[0].segs.length ? t.lines[0].segs.map((x) => x.t).join("") : null;
}

// Link to the Wowhead Forever page of an item or an object (type "item" or
// "object", a valid id). Wowhead's widget (tooltips.js) shows its floating tooltip for it.
function whLink(type, id, cls) {
  const a = el("a", cls);
  a.href = "https://www.wowhead.com/forever/" + type + "=" + id;
  a.dataset.wowhead = type + "=" + id + "&domain=forever";
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

const whItemLink = (iid, cls) => whLink("item", iid, cls);

// Wowhead link of a station or tool name from the requiresLinks map of
// recipes.json ({"item": id} or {"object": id}; the item wins), or null. The
// file is untrusted: a bad map or entry gives no link.
function requiresNameLink(name) {
  const m = recipesDb && recipesDb.requiresLinks;
  if (!isObj(m) || !Object.hasOwn(m, name) || !isObj(m[name])) return null;
  const e = m[name];
  if (validId(e.item)) return whLink("item", e.item, "reqlink");
  if (validId(e.object)) return whLink("object", e.object, "reqlink");
  return null;
}

// The "Requires: A, B" line of the detail pane, from recipes.json: the station
// and tool names (requires), then the exact tool items (requiresItems). A name
// with a requiresLinks entry and each item are Wowhead links (tooltip on hover).
// An item that data.json does not name gets its Wowhead name when the tooltip loads.
// Null when the recipe has none. The file is untrusted: bad entries are left out.
function requiresLine(id, alive) {
  const d = dbRecipe(id);
  if (!d) return null;
  const names = (Array.isArray(d.requires) ? d.requires : []).filter((s) => typeof s === "string" && s);
  const items = (Array.isArray(d.requiresItems) ? d.requiresItems : []).filter(validId);
  if (!names.length && !items.length) return null;
  const line = el("div", "requires", "Requires: ");
  const list = el("span", "reqnames");
  line.appendChild(list);
  const sep = () => { if (list.childNodes.length) list.append(", "); };
  for (const n of names) {
    sep();
    const a = requiresNameLink(n);
    if (!a) {
      list.append(n);
      continue;
    }
    a.textContent = n;
    list.appendChild(a);
  }
  for (const iid of items) {
    sep();
    const a = whItemLink(iid, "reqlink");
    a.textContent = itemName(iid);
    list.appendChild(a);
    if (hasItemName(iid)) continue;
    // Not urgent: the reagents of the pane come first.
    withItem(iid, false, alive, () => {
      const wn = whName(iid);
      if (wn) a.textContent = wn;
    });
  }
  return line;
}

// Quality (0 Poor .. 8 as the addon exports it) of the addon item as a class
// q0..q8 that sets --q in the CSS. Wowhead's own classes go up to 10. Only the fallback tip box (no Wowhead data) uses it. A missing or
// invalid value gives no class, so the neutral colors apply.
function qualityClass(itemId) {
  const it = itemId !== undefined ? data.items[itemId] : null;
  const q = it ? it.quality : undefined;
  return Number.isInteger(q) && q >= 0 && q <= 8 ? "q" + q : "";
}

// Wowhead icon sizes: the image is drawn at its native size inside a frame
// that adds the border image around it (see .iconframe in the CSS).
const ICON_SIZES = ["small", "medium", "large"];

// Icon in a Wowhead style frame. `size` is small, medium or large. An empty or
// invalid name, or an image that fails to load, gives a placeholder of the
// same size inside the same frame.
function iconFrame(name, size) {
  if (!ICON_SIZES.includes(size)) throw new Error("bad icon size " + size);
  const frame = el("span", "iconframe f-" + size);
  const border = el("span", "iconborder");
  border.setAttribute("aria-hidden", "true");
  const ph = () => el("span", "icon icon-ph");
  if (!ICON_NAME.test(name)) {
    frame.append(ph(), border);
    return frame;
  }
  const img = document.createElement("img");
  img.className = "icon";
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.addEventListener("error", () => img.replaceWith(ph()), { once: true });
  img.src = "https://wow.zamimg.com/images/wow/icons/" + size + "/" + name + ".jpg";
  frame.append(img, border);
  return frame;
}

// Swaps a placeholder frame for the icon of an entry.
function showIcon(frame, entry, size) {
  if (entry && entry.icon) frame.replaceWith(iconFrame(entry.icon, size));
}

function tipOf(r) {
  const out = r.output !== undefined ? data.items[r.output] : null;
  if (out && out.tip) return out.tip;
  return r.tip || "";
}

function professionList() {
  return Object.keys(data.professions)
    .map((id) => ({ id, name: data.professions[id] }))
    .sort(byName);
}

// Recipes known by anyone in a profession, with who knows each.
function recipesOf(profId) {
  const map = new Map();
  for (const member of Object.keys(data.members)) {
    const m = data.members[member];
    const p = isObj(m) ? m[profId] : null;
    if (!isObj(p)) continue;
    for (const rid of Array.isArray(p.recipes) ? p.recipes : []) {
      if (!map.has(rid)) map.set(rid, []);
      map.get(rid).push({ name: member, savedAt: p.savedAt, manual: false });
    }
    // Hand-added recipes: {"<spellID>": <epoch seconds>}, 0 = time unknown.
    // Keys that are not numeric are skipped; a bad time shows as "?".
    if (isObj(p.added)) {
      for (const [key, t] of Object.entries(p.added)) {
        if (!/^\d+$/.test(key)) continue;
        const rid = Number(key);
        if (!map.has(rid)) map.set(rid, []);
        map.get(rid).push({ name: member, savedAt: Number.isFinite(t) && t > 0 ? t : NaN, manual: true });
      }
    }
  }
  return [...map.entries()]
    .map(([rid, knownBy]) => {
      const info = recipeInfo(rid);
      // Oldest first; a missing or invalid date goes last; ties by name, then the scan line before the hand-added one.
      const ts = (k) => (Number.isFinite(k.savedAt) ? k.savedAt : Infinity);
      knownBy.sort((a, b) => (ts(a) === ts(b) ? 0 : ts(a) > ts(b) ? 1 : -1) || byName(a, b) || a.manual - b.manual);
      return { ...info, knownBy };
    })
    .sort(byName);
}

// Recipe of recipes.json that no member knows. Same fields as a data.json recipe.
function unknownRecipe(id) {
  const d = dbRecipe(id);
  if (!d) return null;
  return { id, name: d.name, r: recipeFromDb(d), knownBy: [], unknown: true, desc: descOf(d) };
}

const catName = (n) => (n === "SEASON OF DISCOVERY" ? "Season of Discovery" : n);

// A profession as categories in the order of recipes.json:
// { known: [{id, name, recs}], notLearned: [{id, name, recs}] }. Only
// categories with rows are listed. The last known one, "Other", holds guild
// recipes that recipes.json does not list for it. Null when recipes.json has
// no entry for the profession.
function recipeSections(profId) {
  const rp = recipesDb && Object.hasOwn(recipesDb.professions, profId) ? recipesDb.professions[profId] : null;
  if (!rp) return null;
  const byId = new Map(recipesOf(profId).map((r) => [Number(r.id), r]));
  const placed = new Set();
  const known = [];
  const notLearned = [];
  for (const c of rp.categories) {
    const recs = [];
    for (const sid of c.recipes) {
      if (placed.has(sid)) continue;
      const rec = byId.get(sid) || unknownRecipe(sid);
      if (!rec) continue;
      placed.add(sid);
      recs.push(rec);
    }
    const id = String(c.id);
    const name = catName(c.name);
    const k = recs.filter((r) => !r.unknown);
    const u = recs.filter((r) => r.unknown);
    if (k.length) known.push({ id, name, recs: k });
    if (u.length) notLearned.push({ id: UNLEARNED_CAT + id, name, recs: u });
  }
  const other = [...byId.values()].filter((r) => !placed.has(Number(r.id))).sort(byName);
  if (other.length) known.push({ id: "other", name: "Other", recs: other });
  return { known, notLearned };
}

// Recipes of a profession for the search: no categories. Known ones first,
// then the not learned ones, each by name.
function allRecipes(profId) {
  const sections = recipeSections(profId);
  if (!sections) return recipesOf(profId);
  const recs = [...sections.known, ...sections.notLearned].flatMap((s) => s.recs);
  return [...recs.filter((r) => !r.unknown).sort(byName), ...recs.filter((r) => r.unknown).sort(byName)];
}

function loadCollapsed(profId) {
  try {
    const a = JSON.parse(localStorage.getItem(COLLAPSED_PREFIX + profId));
    return new Set(Array.isArray(a) ? a.map(String) : []);
  } catch (e) { return new Set(); }
}

function saveCollapsed(profId, set) {
  try { localStorage.setItem(COLLAPSED_PREFIX + profId, JSON.stringify([...set])); } catch (e) { /* storage blocked: not kept */ }
}

// Rarity names of the ">word" and "<word" search filters, as quality 0..7.
const RARITIES = ["poor", "common", "uncommon", "rare", "epic", "legendary", "artifact", "heirloom"];

// Same rules as the addon search: "name part #term #term", plus "$id" terms:
// a recipe ID, matched exactly (not as a prefix). A "$" without digits is ignored.
// ">N" and "<N" filter by required level, ">word" and "<word" by rarity, both
// including the value (">40" means 40 or more), anywhere in the query as a word of its own (so "#<b>" stays a plain
// term). A ">" or "<" word without digits or a rarity name is ignored.
function parseQuery(q) {
  q = q.toLowerCase();
  const ids = [];
  q = q.replace(/\$(\d*)/g, (m, d) => {
    if (d) ids.push(Number(d));
    return " ";
  });
  const levels = [];
  const rarities = [];
  q = q.replace(/(?<=^|\s)([<>])(\d+|[a-z]*)(?=\s|$)/g, (m, op, v) => {
    if (/^\d/.test(v)) levels.push({ gt: op === ">", n: Number(v) });
    else if (RARITIES.includes(v)) rarities.push({ gt: op === ">", n: RARITIES.indexOf(v) });
    return " ";
  });
  const parts = q.split("#");
  return {
    name: parts[0].trim(),
    terms: parts.slice(1).map((t) => t.trim()).filter((t) => t),
    ids,
    levels,
    rarities,
  };
}

// Required level of a recipe ("Requires Level N" in the Wowhead tooltip text
// of recipes.json), or null.
function recipeLevel(rec) {
  const m = /requires level (\d+)/i.exec(rec.desc || "");
  return m ? Number(m[1]) : null;
}

// Rarity of the output item of a recipe: `quality` in recipes.json, else the
// quality of the item in data.json; null when neither has a valid value. Both
// files are untrusted.
function recipeRarity(rec) {
  const d = dbRecipe(rec.id);
  if (d && validQuality(d.quality)) return d.quality;
  const it = rec.r && rec.r.output !== undefined && Object.hasOwn(data.items, rec.r.output) ? data.items[rec.r.output] : null;
  return it && validQuality(it.quality) ? it.quality : null;
}

// ">" means at least, "<" at most; an active filter hides a recipe without a value.
const passes = (v, conds) => !conds.length || (v !== null && conds.every((c) => (c.gt ? v >= c.n : v <= c.n)));

function matches(rec, pq) {
  if (rec.unknown && !searchUnlearned) return false;
  if (pq.ids.some((n) => n !== Number(rec.id))) return false;
  if (pq.name && !rec.name.toLowerCase().includes(pq.name)) return false;
  if (!passes(pq.levels.length ? recipeLevel(rec) : null, pq.levels)) return false;
  if (!passes(pq.rarities.length ? recipeRarity(rec) : null, pq.rarities)) return false;
  if (!pq.terms.length) return true;
  // # terms match only the Wowhead tooltip text in recipes.json (desc), for
  // known and not learned recipes: not the addon tip, and the same result
  // whether or not the browser has fetched Wowhead data yet.
  const desc = (rec.desc || "").toLowerCase();
  return pq.terms.every((t) => desc.includes(t));
}

const hhmm = (d) => pad(d.getHours()) + ":" + pad(d.getMinutes());

const dd = (ts) => {
  if (!Number.isFinite(ts)) return "?";
  const d = new Date(ts * 1000);
  return pad(d.getDate()) + "/" + pad(d.getMonth() + 1) + " " + hhmm(d);
};

const ddmmyyyy = (ts) => {
  if (!Number.isFinite(ts)) return "?";
  const d = new Date(ts * 1000);
  return pad(d.getDate()) + "/" + pad(d.getMonth() + 1) + "/" + d.getFullYear() + " " + hhmm(d);
};

// Newest savedAt of any member for one profession.
function newestSave(profId) {
  let max = 0;
  for (const m of Object.values(data.members)) {
    if (!isObj(m)) continue;
    for (const [pid, p] of Object.entries(m)) {
      if (!isObj(p)) continue;
      if (pid === profId && Number.isFinite(p.savedAt) && p.savedAt > max) max = p.savedAt;
    }
  }
  return max;
}

// Rows get their icon and name color from Wowhead only when they scroll into
// view (root: the list pane). Until then: placeholder icon, default color.
let rowObserver = null;

function watchRow(row, ref) {
  if (!validRef(ref) || !rowObserver) return;
  row.dataset.item = ref;
  rowObserver.observe(row);
}

function rowSeen(row) {
  const id = refFromText(row.dataset.item);
  getItem(id).then((e) => {
    if (!e || !row.isConnected) return;
    showIcon(row.querySelector(".iconframe"), e, "small");
    const c = whClass(e);
    if (c) row.querySelector(".rname").classList.add(c);
  });
}

function buildRow(item, idx) {
  const row = el("button", item.rec.unknown ? "recipe unknown" : "recipe");
  // A span, not an input: a checkbox inside a button is invalid HTML. It only
  // shows while something is ticked and its click must not select the row or open the detail.
  const id = String(item.rec.id);
  // aria-hidden: the tick state is aria-checked on the row (an option has
  // presentational children, so a role on the box would be ignored).
  const box = el("span", "rsel");
  box.setAttribute("aria-hidden", "true");
  box.dataset.id = id;
  // No focus change on a press: the row must keep the focus, or the arrow keys
  // would continue from a row that is not the selected one.
  box.addEventListener("mousedown", (e) => e.preventDefault());
  box.addEventListener("pointerdown", (e) => e.preventDefault());
  box.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleTick(id);
  });
  row.appendChild(box);
  row.appendChild(iconFrame("", "small"));
  row.appendChild(el("span", "rname", item.rec.name + (item.rec.r.outputQty > 1 ? " x" + item.rec.r.outputQty : "")));
  row.type = "button";
  row.setAttribute("role", "option");
  row.dataset.idx = idx;
  row.setAttribute("aria-selected", "false");
  row.tabIndex = -1;
  row.addEventListener("click", () => {
    select(idx);
    openDetail();
  });
  watchRow(row, whRefOfRecipe(item.rec));
  return row;
}

// Addon tip box (plain text lines), the fallback when Wowhead has no data.
function addonTipBox(rec) {
  const tip = tipOf(rec.r);
  if (!tip) return null;
  const lines = tip.split("\n");
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0) return null;
  const outTip = rec.r.output !== undefined ? data.items[rec.r.output] : null;
  const tb = el("div", "tipbox " + (outTip && outTip.tip ? qualityClass(rec.r.output) : ""));
  tb.appendChild(el("div", "tiptitle", lines[first]));
  if (lines.length > first + 1) {
    const body = el("div", "tipbody");
    for (const l of lines.slice(first + 1)) body.appendChild(el("div", tipLineClass(l), l));
    tb.appendChild(body);
  }
  return tb;
}

let detailToken = 0; // a late Wowhead answer is ignored when the detail changed

// Small "open on Wowhead" icon for a ref (see whRefOfRecipe): opens the Forever
// page of the item, or of the spell for a recipe with no output item, in a new
// tab. A button, not a link: the Wowhead widget (tooltips.js) shows its item
// tooltip on every wowhead.com link, and this icon only says where it goes.
function whPageLink(ref) {
  const a = el("button", "whpage");
  a.type = "button";
  const url = "https://www.wowhead.com/forever/" + (typeof ref === "string" ? "spell=" + ref.slice(1) : "item=" + ref);
  a.addEventListener("click", () => window.open(url, "_blank", "noopener,noreferrer"));
  a.title = "Open on Wowhead";
  a.setAttribute("aria-label", "Open on Wowhead");
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  // Box with an arrow out of its top right corner (the usual "external link" sign).
  path.setAttribute("d", "M9 2h5v5M14 2 7 9M12 9v4.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9a.5.5 0 0 1 .5-.5H7");
  svg.appendChild(path);
  a.appendChild(svg);
  return a;
}

// Ticks: the user ticks recipes (the box in the detail ID line, or the row
// boxes that show while something is ticked) and copies their IDs. The
// selection (recipe IDs in tick order) lives only in memory, it is not saved.
const selection = new Set();
let shownIds = []; // IDs of the rows the list shows, folded categories too

const copyLabel = () => "Copy " + selection.size + (selection.size === 1 ? " ID" : " IDs");

// Writes text to the clipboard and shows "Copied" or "Copy failed" on the button
// for a moment, then its normal label (a function: the label can change meanwhile).
function copyWithFeedback(btn, text, label) {
  let timer = 0;
  btn.addEventListener("click", async () => {
    let msg = "Copied";
    try {
      await navigator.clipboard.writeText(text());
    } catch (e) { msg = "Copy failed"; }
    btn.textContent = msg;
    clearTimeout(timer);
    timer = setTimeout(() => { btn.textContent = label(); }, 1500);
  });
}

function toggleTick(id) {
  if (!selection.delete(id)) selection.add(id);
  updateSelection();
}

// Brings the list boxes, the rows' aria-checked and the detail controls in line
// with the selection. The row boxes show only while something is ticked.
function updateSelection() {
  const any = selection.size > 0;
  $("listbox").classList.toggle("hasticks", any);
  for (const row of $("listbox").querySelectorAll(".recipe")) {
    if (any) row.setAttribute("aria-checked", selection.has(row.querySelector(".rsel").dataset.id) ? "true" : "false");
    else row.removeAttribute("aria-checked");
  }
  const tick = document.querySelector("#detail .idsel");
  if (tick) tick.checked = selection.has(tick.dataset.id);
  const copy = document.querySelector("#detail .selcopy");
  if (copy) {
    copy.hidden = !any;
    copy.textContent = copyLabel();
  }
  // The tri-state boxes: "All" (the rows the list shows) and the category headers.
  const all = $("listallbox");
  const n = shownIds.filter((id) => selection.has(id)).length;
  $("listall").hidden = !any || !shownIds.length;
  all.checked = n > 0 && n === shownIds.length;
  all.indeterminate = n > 0 && n < shownIds.length;
  for (const b of $("listbox").querySelectorAll(".cattick")) {
    const k = b._ids.filter((id) => selection.has(id)).length;
    b.setAttribute("aria-checked", k === 0 ? "false" : k === b._ids.length ? "true" : "mixed");
  }
}

// Ticks all of ids, or unticks them when all are ticked already. New ticks
// go in the tick order in the order of ids.
function toggleIds(ids) {
  if (ids.every((id) => selection.has(id))) for (const id of ids) selection.delete(id);
  else for (const id of ids) selection.add(id);
  updateSelection();
}

// The box of a category header (all the rows under it, folded ones too). A span
// with role="checkbox" that stands beside the header button, not inside it (a
// button cannot hold a control). Its click does not reach the button.
function catBox(id, name, ids) {
  const box = el("span", "cattick");
  box.dataset.cat = id;
  box.setAttribute("role", "checkbox");
  box.setAttribute("aria-label", "Tick all in " + name);
  box.tabIndex = 0;
  box._ids = ids;
  box.addEventListener("mousedown", (e) => e.preventDefault());
  box.addEventListener("pointerdown", (e) => e.preventDefault());
  box.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleIds(ids);
  });
  box.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    e.stopPropagation();
    toggleIds(ids);
  });
  return box;
}

// The button that copies the IDs of all ticked recipes. It is hidden while
// nothing is ticked.
function copyButton() {
  const copy = el("button", "idcopy selcopy", copyLabel());
  copy.type = "button";
  copy.hidden = selection.size === 0;
  copyWithFeedback(copy, () => [...selection].join(" "), copyLabel);
  return copy;
}

// "ID <id>" with a button that copies the ID (for /mng guild add), the box that
// ticks this recipe and the copy button for the ticked recipes.
function idLine(id) {
  const line = el("div", "dim idline", "ID " + id);
  const btn = el("button", "idcopy", "Copy");
  btn.type = "button";
  copyWithFeedback(btn, () => String(id), () => "Copy");
  line.appendChild(btn);
  const tick = el("input", "idsel");
  tick.type = "checkbox";
  tick.dataset.id = String(id);
  tick.checked = selection.has(String(id));
  tick.setAttribute("aria-label", "Tick this recipe to copy its ID");
  tick.addEventListener("change", () => toggleTick(tick.dataset.id));
  line.appendChild(tick);
  line.appendChild(copyButton());
  return line;
}

// Phone layout: #app has the class showdetail while the detail shows. The
// detail view has a history entry (state {detail: true}), so the phone's back
// button returns to the list.
let listTop = 0; // scrollTop of the list when the detail opened (a hidden list loses it)
let pendingBack = false; // a history.back() that we started has not fired its popstate yet

function openDetail() {
  if (!phone.matches) return;
  const app = $("app");
  if (!app.classList.contains("showdetail")) listTop = $("list").scrollTop;
  app.classList.add("showdetail");
  // While a back is pending, onPopState pushes the entry when it arrives.
  if (!pendingBack && !(history.state && history.state.detail)) history.pushState({ detail: true }, "");
  $("detail").scrollTop = 0;
}

function closeDetail() {
  const app = $("app");
  if (!app.classList.contains("showdetail")) return;
  app.classList.remove("showdetail");
  $("list").scrollTop = listTop;
  const row = $("listbox").querySelector('.recipe[aria-selected="true"]');
  if (row) row.focus({ preventScroll: true });
}

// Removes the detail entry from the history. history.back() is async: pendingBack
// marks the popstate it causes. history.state changes only at that popstate, so a
// second call before it would go back one entry too far.
function dropDetailEntry() {
  if (pendingBack || !(history.state && history.state.detail)) return;
  pendingBack = true;
  history.back();
}

// A render (tab, search, filter) shows the list: the old detail is gone.
function leaveDetail() {
  const app = $("app");
  if (!app.classList.contains("showdetail")) return;
  app.classList.remove("showdetail");
  dropDetailEntry();
}

function onPopState() {
  if (pendingBack) {
    // The popstate of our own back. A detail that opened meanwhile gets its entry now.
    pendingBack = false;
    if ($("app").classList.contains("showdetail")) history.pushState({ detail: true }, "");
    return;
  }
  // A detail entry that the page does not show (forward, reload) becomes a plain entry.
  if (history.state && history.state.detail) history.replaceState(null, "");
  closeDetail();
}

function backButton() {
  const b = el("button", "backbtn", "← Back to list");
  b.type = "button";
  b.addEventListener("click", () => {
    closeDetail();
    dropDetailEntry();
  });
  return b;
}

function renderDetail() {
  const box = $("detail");
  box.textContent = "";
  box.appendChild(backButton());
  const token = ++detailToken;
  const alive = () => token === detailToken;
  const item = visible[selected];
  if (!item) {
    // Ticked recipes stay: the user can still copy them.
    if (selection.size > 0) {
      const line = el("div", "dim idline");
      line.appendChild(copyButton());
      box.appendChild(line);
    }
    box.appendChild(el("div", "empty", "No recipe selected"));
    return;
  }
  const { rec } = item;
  const ref = whRefOfRecipe(rec);
  const title = el("h2", "dname", rec.name);
  if (ref !== undefined) title.appendChild(whPageLink(ref));
  box.appendChild(title);
  box.appendChild(idLine(rec.id));
  const itemRow = el("div", "itemrow");
  const bigIcon = iconFrame("", "large");
  itemRow.appendChild(bigIcon);
  box.appendChild(itemRow);
  // The addon tip shows while Wowhead loads and when it has no data.
  const fallback = addonTipBox(rec);
  if (fallback) itemRow.appendChild(fallback);
  withItem(ref, true, alive, (e) => {
    showIcon(bigIcon, e, "large");
    const wt = wtipOf(ref);
    if (!wt) return;
    const wb = wowheadTipBox(wt);
    if (fallback) fallback.replaceWith(wb); else itemRow.appendChild(wb);
  });
  const req = requiresLine(rec.id, alive);
  if (req) box.appendChild(req);
  box.appendChild(el("h3", "section", "Reagents:"));
  if (rec.noData) {
    box.appendChild(el("div", "dim", "No recipe data"));
  } else {
    for (const [iid, n] of rec.r.reagents || []) {
      const line = el("div", "reagent");
      const label = n + "x " + itemName(iid);
      const frame = iconFrame("", "medium");
      const text = el("span", "rtext", label);
      if (validId(iid)) {
        // Wowhead's widget (tooltips.js) shows its floating tooltip for this link.
        const a = whItemLink(iid, "rlink");
        // The widget anchors to the element box unless the link is display:inline.
        // This one is a flex box (icon + text), so ask for cursor mode explicitly.
        a.dataset.tooltipMode = "cursor";
        a.append(frame, text);
        line.appendChild(a);
      } else {
        line.append(frame, text);
      }
      box.appendChild(line);
      if (validId(iid)) {
        withItem(iid, true, alive, (e) => {
          showIcon(frame, e, "medium");
          // A recipe from recipes.json has reagents that data.json may not name: Wowhead does.
          const wn = (rec.unknown || rec.fromDb) && !hasItemName(iid) ? whName(iid) : null;
          if (wn) text.textContent = n + "x " + wn;
        });
      }
    }
    if (rec.r.incomplete) box.appendChild(el("div", "note", "Some reagents are unknown"));
  }
  box.appendChild(el("h3", "section", "Known by:"));
  if (rec.unknown) {
    const line = el("div", "known");
    line.appendChild(el("span", "kname", "Nobody"));
    box.appendChild(line);
    return;
  }
  for (const k of rec.knownBy) {
    const line = el("div", "known");
    line.appendChild(el("span", "kname", k.manual ? k.name + "*" : k.name));
    line.appendChild(el("span", "kdate", dd(k.savedAt)));
    box.appendChild(line);
  }
}

// Scroll only the list pane, never the page.
function scrollRowIntoView(row) {
  const list = $("list");
  const lr = list.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  if (rr.top < lr.top) list.scrollTop -= lr.top - rr.top;
  else if (rr.bottom > lr.bottom) list.scrollTop += rr.bottom - lr.bottom;
}

function select(idx, focus, scroll) {
  selected = idx;
  for (const row of $("listbox").querySelectorAll(".recipe")) {
    const on = Number(row.dataset.idx) === idx;
    row.setAttribute("aria-selected", on ? "true" : "false");
    row.tabIndex = on ? 0 : -1;
    if (on) {
      if (scroll) scrollRowIntoView(row);
      if (focus) row.focus({ preventScroll: true });
    }
  }
  renderDetail();
}

function renderTabs() {
  const nav = $("tabs");
  if (!nav.children.length) {
    for (const p of professionList()) {
      const b = el("button", "tab", p.name);
      b.type = "button";
      b.dataset.prof = p.id;
      b.addEventListener("click", () => {
        currentTab = p.id;
        if (searchAll) {
          query = "";
          $("search").value = "";
        }
        render();
      });
      nav.appendChild(b);
    }
  }
  // Update in place so a focused tab keeps focus.
  for (const b of nav.children) {
    const on = !(query.trim() && searchAll) && b.dataset.prof === currentTab;
    b.setAttribute("aria-pressed", on ? "true" : "false");
    if (on && scrolledTab !== b.dataset.prof) {
      scrolledTab = b.dataset.prof;
      b.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }
}

function addRows(parent, recs, prof) {
  for (const rec of recs) {
    visible.push({ prof, rec });
    parent.appendChild(buildRow(visible[visible.length - 1], visible.length - 1));
  }
}

function toggleCat(id) {
  const set = loadCollapsed(currentTab);
  if (!set.delete(id)) set.add(id);
  saveCollapsed(currentTab, set);
  renderList(true);
  const head = [...document.querySelectorAll(".cathead")].find((h) => h.dataset.cat === id);
  if (head) head.focus({ preventScroll: true });
}

// `keep`: render again with the same selection and scroll position (a fold
// changed), not as a new view.
function renderList(keep) {
  const list = $("list");
  const box = $("listbox");
  const before = keep ? { sel: visible[selected], top: list.scrollTop } : null;
  if (rowObserver) rowObserver.disconnect();
  rowObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      rowObserver.unobserve(en.target);
      rowSeen(en.target);
    }
  }, { root: list });
  box.textContent = "";
  visible = [];
  shownIds = [];
  const idsOf = (recs) => recs.map((r) => String(r.id));
  let matched = 0; // rows that match before folds hide any
  if (query.trim() && searchAll) {
    const pq = parseQuery(query);
    for (const p of professionList()) {
      const recs = allRecipes(p.id).filter((r) => matches(r, pq));
      if (!recs.length) continue;
      const group = el("div", "rgroup");
      group.setAttribute("role", "group");
      const h = el("h2", "group", p.name);
      h.id = "grp-" + p.id;
      group.setAttribute("aria-labelledby", h.id);
      group.appendChild(h);
      matched += recs.length;
      shownIds.push(...idsOf(recs));
      addRows(group, recs, p.id);
      box.appendChild(group);
    }
    $("proftext").textContent = "Search results";
  } else if (currentTab !== null) {
    // With a query (search scope: this tab) only the matching rows show.
    const pq = query.trim() ? parseQuery(query) : null;
    const only = (recs) => (pq ? recs.filter((r) => matches(r, pq)) : recs);
    const found = (list) => list.map((s) => ({ ...s, recs: only(s.recs) })).filter((s) => s.recs.length);
    let sections = recipeSections(currentTab);
    if (sections) sections = { known: found(sections.known), notLearned: found(sections.notLearned) };
    if (!sections) {
      const recs = only(recipesOf(currentTab));
      matched = recs.length;
      shownIds.push(...idsOf(recs));
      addRows(box, recs, currentTab);
    } else {
      for (const s of [...sections.known, ...sections.notLearned]) {
        matched += s.recs.length;
        shownIds.push(...idsOf(s.recs));
      }
      const collapsed = loadCollapsed(currentTab);
      // A foldable group: header button (id = stored id) and, when open, `fill`
      // puts the content in a div of class `rowsClass`.
      const addGroup = (parent, id, name, ids, cls, rowsClass, fill) => {
        const open = !collapsed.has(id);
        const group = el("div", "rgroup");
        group.setAttribute("role", "group");
        const head = el("button", cls);
        head.type = "button";
        head.dataset.cat = id;
        head.id = "head-" + id;
        head.setAttribute("aria-expanded", open ? "true" : "false");
        head.append(el("span", "arrow", "\u25BE"), el("span", "catname", name), el("span", "catcount", String(ids.length)));
        head.addEventListener("click", () => toggleCat(id));
        // The line holds the box and the button: the borders and the background are the line's.
        const line = el("div", "catline" + (cls.includes("sechead") ? " linesec" : cls.includes("sub") ? " linesub" : ""));
        line.append(catBox(id, name, ids), head);
        group.setAttribute("aria-labelledby", head.id);
        group.appendChild(line);
        if (open) {
          const rows = el("div", rowsClass);
          fill(rows);
          group.appendChild(rows);
        }
        parent.appendChild(group);
      };
      for (const s of sections.known) {
        addGroup(box, s.id, s.name, idsOf(s.recs), "cathead", "catrows", (rows) => addRows(rows, s.recs, currentTab));
      }
      if (sections.notLearned.length) {
        const nlIds = sections.notLearned.flatMap((s) => idsOf(s.recs));
        addGroup(box, NOT_LEARNED, "Not learned", nlIds, "cathead sechead", "secrows", (rows) => {
          for (const s of sections.notLearned) {
            addGroup(rows, s.id, s.name, idsOf(s.recs), "cathead sub", "catrows sub", (r) => addRows(r, s.recs, currentTab));
          }
        });
      }
    }
    const ts = newestSave(currentTab);
    $("proftext").textContent = data.professions[currentTab] + (ts ? " updated " + ddmmyyyy(ts) : "");
  }
  const msg = $("listmsg");
  msg.textContent = "No matches";
  msg.hidden = matched > 0 || !query.trim();
  box.hidden = !box.children.length;
  $("status").textContent = (matched ? visible.length + " recipes" : query.trim() ? "No matches" : "0 recipes") + (recipesFailed ? " (recipe list not loaded)" : "");
  list.scrollTop = before ? before.top : 0;
  shownIds = [...new Set(shownIds)];
  updateSelection();
  const at = before && before.sel ? visible.findIndex((v) => v.prof === before.sel.prof && v.rec.id === before.sel.rec.id) : -1;
  select(at >= 0 ? at : visible.length ? 0 : -1);
}

function render() {
  if (!data) return;
  leaveDetail();
  try {
    renderTabs();
    renderList();
  } catch (e) {
    showError("Could not show the data: " + e.message);
  }
}

function showError(msg) {
  $("listmsg").hidden = true;
  const e = $("error");
  e.textContent = msg;
  e.hidden = false;
}

function setupShare() {
  const input = $("share-line");
  const btn = $("copy");
  input.value = SHARE_LINE;
  // The toggle exists on phones only. The block starts folded and folds again when the phone layout starts.
  const box = $("share");
  const toggle = $("sharetoggle");
  const setOpen = (open) => {
    box.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  };
  toggle.addEventListener("click", () => setOpen(!box.classList.contains("open")));
  phone.addEventListener("change", () => setOpen(false));
  let timer = null;
  btn.addEventListener("click", async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(SHARE_LINE);
      ok = true;
    } catch (e) {
      input.select();
      try { ok = document.execCommand("copy"); } catch (e2) { ok = false; }
    }
    if (!ok) input.select();
    btn.textContent = ok ? "Copied" : "Copy failed";
    clearTimeout(timer);
    timer = setTimeout(() => { btn.textContent = "Copy"; }, 2000);
  });
}

const LIST_MIN = 200;
const DETAIL_MIN = 300;
const SPLITTER_W = 6;
const WIDTH_KEY = "menagerie.listWidth";
const KEY_STEP = 2; // percent of the pane width per arrow key press

// List width as a percentage of the panes box. `wanted` is the user's choice:
// only dragging, keys and the stored value change it. The shown width is
// `wanted` clamped to the current window, so a small window never overwrites it.
function setupSplitter() {
  const bar = $("splitter");
  const panes = $("panes");
  const stacked = phone;
  let wanted = null;
  const total = () => panes.clientWidth;
  const bounds = () => {
    const w = total();
    const min = LIST_MIN;
    return { w, min, max: Math.max(min, w - SPLITTER_W - DETAIL_MIN) };
  };
  const clamp = (px) => {
    const { min, max } = bounds();
    return Math.max(min, Math.min(max, px));
  };
  const render = () => {
    const { w, min, max } = bounds();
    if (!w || wanted === null || stacked.matches) return;
    panes.style.setProperty("--list-w", (clamp((wanted / 100) * w) / w) * 100 + "%");
    bar.setAttribute("aria-valuenow", String(Math.round(Math.max(min, Math.min(max, (wanted / 100) * w)) / w * 100)));
    bar.setAttribute("aria-valuemin", String(Math.round((min / w) * 100)));
    bar.setAttribute("aria-valuemax", String(Math.round((max / w) * 100)));
  };
  const choose = (px) => {
    const w = total();
    if (!w || stacked.matches) return;
    wanted = (clamp(px) / w) * 100;
    render();
  };
  const save = () => {
    if (wanted === null) return;
    try { localStorage.setItem(WIDTH_KEY, String(wanted)); } catch (e) { /* storage blocked: width just is not kept */ }
  };
  try {
    const stored = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(stored) && stored > 0 && stored < 100) wanted = stored;
  } catch (e) { /* ignore */ }
  const current = () => $("list").getBoundingClientRect().width;
  if (wanted === null) choose(current());
  else render();
  window.addEventListener("resize", render);

  let drag = null;
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, w: current() };
    bar.classList.add("dragging");
    document.body.classList.add("resizing");
  });
  bar.addEventListener("pointermove", (e) => {
    if (drag) choose(drag.w + e.clientX - drag.x);
  });
  const end = () => {
    bar.classList.remove("dragging");
    document.body.classList.remove("resizing");
    if (!drag) return;
    drag = null;
    save();
  };
  bar.addEventListener("pointerup", end);
  bar.addEventListener("pointercancel", end);
  bar.addEventListener("lostpointercapture", end);
  window.addEventListener("blur", end);
  bar.addEventListener("keydown", (e) => {
    const { w, min, max } = bounds();
    if (stacked.matches) return;
    let px;
    if (e.key === "ArrowLeft") px = current() - (w * KEY_STEP) / 100;
    else if (e.key === "ArrowRight") px = current() + (w * KEY_STEP) / 100;
    else if (e.key === "Home") px = min;
    else if (e.key === "End") px = max;
    else return;
    e.preventDefault();
    choose(px);
    save();
  });
}

// Shape check of data.json. Throws on a shape the page cannot show. Missing
// sections are filled with empty ones. Odd values inside a member (a null
// entry, a bad savedAt, recipes that are not a list, a bad added map) are tolerated by the
// readers.
function checkData(d) {
  const bad = (what) => { throw new Error("bad data: " + what); };
  if (!isObj(d)) bad("not an object");
  for (const k of ["members", "professions", "recipes", "items"]) {
    if (d[k] === undefined || d[k] === null) d[k] = {};
    else if (!isObj(d[k])) bad(k + " is not an object");
  }
  for (const [id, name] of Object.entries(d.professions)) {
    if (typeof name !== "string") bad("profession " + id + " has no text name");
  }
  for (const [id, r] of Object.entries(d.recipes)) {
    if (!isObj(r)) bad("recipe " + id + " is not an object");
    if (r.name !== undefined && typeof r.name !== "string") bad("recipe " + id + " name");
    if (r.tip !== undefined && typeof r.tip !== "string") bad("recipe " + id + " tip");
    if (r.reagents !== undefined &&
        !(Array.isArray(r.reagents) && r.reagents.every((p) => Array.isArray(p) && p.length === 2 && typeof p[1] === "number"))) {
      bad("recipe " + id + " reagents");
    }
  }
  for (const [id, it] of Object.entries(d.items)) {
    if (!isObj(it)) bad("item " + id + " is not an object");
    if (it.name !== undefined && typeof it.name !== "string") bad("item " + id + " name");
    if (it.tip !== undefined && typeof it.tip !== "string") bad("item " + id + " tip");
  }
  return d;
}

// Shape check of recipes.json. Throws on a shape the page cannot use (then the
// page shows the flat lists, as it does without the file). A bad requiresLinks
// is not an error: requiresNameLink gives no link for it.
function checkRecipes(d) {
  const bad = (what) => { throw new Error("bad recipes: " + what); };
  if (!isObj(d) || d.version !== 1 || !isObj(d.professions) || !isObj(d.recipes)) bad("shape");
  for (const [id, p] of Object.entries(d.professions)) {
    if (!isObj(p) || typeof p.name !== "string" || !Array.isArray(p.categories)) bad("profession " + id);
    for (const c of p.categories) {
      if (!isObj(c) || c.id === undefined || typeof c.name !== "string" || !Array.isArray(c.recipes)) bad("category in " + id);
      for (const rid of c.recipes) {
        if (!Number.isInteger(rid) || !Object.hasOwn(d.recipes, rid) || !isObj(d.recipes[rid]) || typeof d.recipes[rid].name !== "string") bad("recipe " + rid + " in " + id);
      }
    }
  }
  for (const [id, r] of Object.entries(d.recipes)) {
    if (!isObj(r) || typeof r.name !== "string") bad("recipe " + id);
    if (r.reagents !== undefined &&
        !(Array.isArray(r.reagents) && r.reagents.every((p) => Array.isArray(p) && p.length === 2 && typeof p[1] === "number"))) {
      bad("recipe " + id + " reagents");
    }
  }
  return d;
}

// A recipes.json that does not answer in time counts as a failure: the page
// must not wait for it forever.
async function loadRecipes(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), RECIPES_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-cache", signal: ctl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    recipesDb = checkRecipes(await res.json());
  } catch (e) {
    recipesDb = null;
    recipesFailed = true;
  } finally {
    clearTimeout(timer);
  }
}

// The footer shows the game build of each file, before the static site version. A build
// that is not dotted digits (or is missing) is left out, with its separator.
function showBuilds() {
  const ok = (b) => typeof b === "string" && /^\d+(\.\d+)+$/.test(b);
  const parts = [];
  if (ok(data.build)) parts.push("WoW Forever " + data.build);
  if (recipesDb && ok(recipesDb.build)) parts.push("Recipes " + recipesDb.build);
  $("builds").textContent = parts.map((p) => p + " · ").join("");
}

async function init() {
  window.addEventListener("popstate", onPopState);
  if (history.state && history.state.detail) history.replaceState(null, "");
  phone.addEventListener("change", () => {
    if (phone.matches) return;
    closeDetail();
    dropDetailEntry();
  });
  setupShare();
  setupSplitter();
  $("listmsg").textContent = "Loading...";
  $("listmsg").hidden = false;
  try { searchAll = localStorage.getItem(SEARCH_ALL_KEY) !== "false"; } catch (e) { /* storage blocked: on */ }
  $("searchall").checked = searchAll;
  $("searchall").addEventListener("change", (e) => {
    searchAll = e.target.checked;
    try { localStorage.setItem(SEARCH_ALL_KEY, String(searchAll)); } catch (err) { /* storage blocked: not kept */ }
    render();
  });
  try { searchUnlearned = localStorage.getItem(SEARCH_UNLEARNED_KEY) !== "false"; } catch (e) { /* storage blocked: on */ }
  $("searchunlearned").checked = searchUnlearned;
  $("searchunlearned").addEventListener("change", (e) => {
    searchUnlearned = e.target.checked;
    try { localStorage.setItem(SEARCH_UNLEARNED_KEY, String(searchUnlearned)); } catch (err) { /* storage blocked: not kept */ }
    render();
  });
  $("search").addEventListener("input", (e) => {
    query = e.target.value;
    render();
  });
  // Space on a row ticks it while the list boxes show. Not on keydown only: a button clicks on
  // the keyup of Space, which would select and open the row. The keydown may untick the last
  // tick, so the keyup goes by the flag, not by the selection. A keyup that never reaches the
  // list (focus moved away) must not leave the flag set: each new Space press and a focus
  // change reset it.
  let spaceTicked = false;
  $("list").addEventListener("focusout", () => { spaceTicked = false; });
  $("list").addEventListener("keydown", (e) => {
    const row = e.target.closest?.(".recipe");
    if (e.key === " " && !e.repeat) spaceTicked = false;
    if (e.key === " " && selection.size > 0 && row) {
      e.preventDefault();
      spaceTicked = true;
      if (e.repeat) return;
      toggleTick(row.querySelector(".rsel").dataset.id);
    }
  });
  $("list").addEventListener("keyup", (e) => {
    if (e.key !== " " || !spaceTicked) return;
    spaceTicked = false;
    e.preventDefault();
  });
  $("listallbox").addEventListener("change", () => toggleIds(shownIds));
  $("list").addEventListener("keydown", (e) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    if (e.target.closest?.("#listallbox, .cattick")) return; // their own keys: not the row navigation
    e.preventDefault();
    if (!visible.length) return;
    const last = visible.length - 1;
    let next;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else next = Math.max(0, Math.min(last, selected + (e.key === "ArrowDown" ? 1 : -1)));
    select(next, true, true);
  });
  const recipesUrl = document.querySelector('meta[name="recipes-url"]')?.content;
  const recipesLoad = recipesUrl ? loadRecipes(recipesUrl) : Promise.resolve();
  const dataUrl = document.querySelector('meta[name="data-url"]')?.content || "data.json";
  let loaded;
  try {
    const res = await fetch(dataUrl, { cache: "no-cache" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    loaded = checkData(await res.json());
  } catch (e) {
    data = null;
    showError("Could not load " + dataUrl + ": " + e.message);
    return;
  }
  // data stays null until recipes.json is settled: a search typed meanwhile
  // only stores the query (render does nothing without data), so no flat
  // result list shows first and then changes.
  await recipesLoad;
  data = loaded;
  showBuilds();
  // Every profession of recipes.json gets a tab, also when no member has it
  // (then all its recipes are in "Not learned").
  if (recipesDb) {
    for (const [id, p] of Object.entries(recipesDb.professions)) {
      if (!Object.hasOwn(data.professions, id) && p.categories.some((c) => c.recipes.length)) data.professions[id] = p.name;
    }
  }
  const profs = professionList();
  currentTab = profs.length ? profs[0].id : null;
  render();
}

init();

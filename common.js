"use strict";

// Config of Wowhead's tooltip widget (tooltips.js). It must be set before that
// script loads, so common.js loads first (a script in the page would need an
// inline CSP exception).
window.whTooltips = { colorLinks: false, iconizeLinks: false, renameLinks: false };

const $ = (id) => document.getElementById(id);

let data = null;
let recipesDb = null; // recipes.json (all recipes by profession and category), null when it did not load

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

// Detail pane building blocks, shared with the list page.

// The recipe name, with the "open on Wowhead" button when it has a ref.
function detailTitle(rec, ref) {
  const title = el("h2", "dname", rec.name);
  if (ref !== undefined) title.appendChild(whPageLink(ref));
  return title;
}

// The "Reagents:" heading and one row per reagent, appended to box.
function reagentsSection(box, rec, alive) {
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
}

// The "Known by:" heading and one row per member (or "Nobody"), appended to box.
function knownBySection(box, rec) {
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

// The consumable list: localStorage "mng.list.v1" holds {recipeId: crafts}. A malformed
// value reads as an empty list.
const LIST_KEY = "mng.list.v1";
const LIST_MAX_CRAFTS = 999;

function listRead() {
  const out = {};
  try {
    const o = JSON.parse(localStorage.getItem(LIST_KEY));
    if (isObj(o)) {
      for (const [id, n] of Object.entries(o)) {
        if (/^[1-9]\d*$/.test(id) && Number.isInteger(n) && n >= 1) out[id] = Math.min(n, LIST_MAX_CRAFTS);
      }
    }
  } catch (e) { /* absent, malformed or storage blocked: empty */ }
  return out;
}

// Returns false when the storage refuses the write.
function listWrite(list) {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
    return true;
  } catch (e) { return false; }
}

// Adds the IDs with 1 craft each; an ID that is in the list keeps its crafts.
// Returns false when the list was not kept.
function listAdd(ids) {
  const list = listRead();
  for (const id of ids) if (!Object.hasOwn(list, id)) list[id] = 1;
  return listWrite(list);
}

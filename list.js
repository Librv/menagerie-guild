"use strict";

let entries = []; // [{prof, rec}] one per list entry that data knows, in name order
let selected = -1; // index into entries
let selectedId = null; // recipe ID of the selected row (kept over a render)

// A shared view (list.html?l=<code>): {crafts: {id: n}, missing: n}, kept in memory only. null: the own list.
let shared = null;

const LIST_FOLDS_KEY = "mng.listfolds.v1";
let folded = new Set(); // IDs of the professions whose rows are folded away
let loadedFolds = false;

// The folded professions of the own list. Absent data or not an array: nothing folded. Storage blocked
// or bad JSON: `fallback`.
function loadFolds(fallback = new Set()) {
  try {
    const a = JSON.parse(localStorage.getItem(LIST_FOLDS_KEY));
    return new Set(Array.isArray(a) ? a.map(String) : []);
  } catch (e) { return fallback; }
}

function saveFolds() {
  try { localStorage.setItem(LIST_FOLDS_KEY, JSON.stringify([...folded])); } catch (e) { /* storage blocked: not kept */ }
}

// Folds or opens a profession. The rows stay built, so the selection and the detail are kept.
// The shared view keeps the fold in memory only.
function toggleFold(prof) {
  if (!shared) folded = loadFolds(folded); // another tab can have changed the folds
  if (!folded.delete(prof)) folded.add(prof);
  if (!shared) saveFolds();
  const open = !folded.has(prof);
  for (const g of $("listbox").querySelectorAll(".rgroup")) {
    if (g.dataset.prof !== prof) continue;
    g.querySelector(".cathead").setAttribute("aria-expanded", open ? "true" : "false");
    g.querySelector(".catrows").hidden = !open;
  }
}

// The index of the nearest row that is shown, from `from` (itself included) in the direction `dir` (1 or -1).
// -1 when none.
function shownFrom(from, dir) {
  const ok = (i) => entries[i] && !folded.has(entries[i].prof);
  for (let i = from; i >= 0 && i < entries.length; i += dir) if (ok(i)) return i;
  return -1;
}

let index = null; // every recipe that data and recipes.json know, by ID; built once, at the first render

// The first profession that has the recipe.
function buildIndex() {
  const index = new Map();
  for (const p of professionList()) {
    for (const rec of recipesOf(p.id)) if (!index.has(String(rec.id))) index.set(String(rec.id), { prof: p.id, rec });
  }
  if (recipesDb) {
    for (const [pid, p] of Object.entries(recipesDb.professions)) {
      for (const c of p.categories) {
        for (const sid of c.recipes) {
          const rec = index.has(String(sid)) ? null : unknownRecipe(sid);
          if (rec) index.set(String(sid), { prof: pid, rec });
        }
      }
    }
  }
  return index;
}

// The list of the view: the shared one in memory, or the saved own list.
function viewList() {
  return shared ? { ...shared.crafts } : listRead();
}

// Stores the list of the view. Returns false when the storage refuses the write.
function viewWrite(list) {
  if (shared) {
    shared.crafts = list;
    return true;
  }
  return listWrite(list);
}

// A binary string as URL-safe base64 without padding.
const base64url = (bin) => btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// The share code of a list, all bytes in URL-safe base64. Numbers are varints (7 bits a byte, low bits
// first, the high bit set on all bytes but the last). The IDs are sorted.
// - Version 2 (written): a 0 byte, then for each recipe the varint (delta * 2 + 1 when the crafts are
//   more than 1, else delta * 2), and after a +1 the crafts as a varint. The delta of the first
//   recipe is its ID.
// - Version 1 (read only, the links of 1.12.0 to 1.12.2): the deltas only, crafts 1. Its first byte is
//   never 0, because a delta of 0 is bad.
function encodeList(pairs) {
  const crafts = new Map(pairs.map(([id, n]) => [Number(id), n]));
  const sorted = [...crafts.keys()].sort((a, b) => a - b);
  let bin = "\0";
  const put = (v) => {
    for (; v >= 128; v = Math.floor(v / 128)) bin += String.fromCharCode((v % 128) | 128);
    bin += String.fromCharCode(v);
  };
  sorted.forEach((id, i) => {
    const n = crafts.get(id);
    put((i ? id - sorted[i - 1] : id) * 2 + (n > 1 ? 1 : 0));
    if (n > 1) put(n);
  });
  return base64url(bin);
}

// The varints of a binary string from `from` on: a number, or null for a bad varint (extra zero bytes,
// past Number.MAX_SAFE_INTEGER, cut off at the end).
function readVarints(bin, from) {
  const out = [];
  let v = 0, scale = 1, len = 0;
  for (let i = from; i < bin.length; i++) {
    const b = bin.charCodeAt(i);
    v += (b & 127) * scale;
    scale *= 128;
    len++;
    if (b & 128) continue;
    out.push((len > 1 && b === 0) || !Number.isSafeInteger(v) ? null : v);
    v = 0;
    scale = 1;
    len = 0;
  }
  if (len) out.push(null);
  return out;
}

// The [ID, crafts] pairs of a share code and the number of parts that were skipped. A code that is not
// canonical URL-safe base64 is skipped as one. A recipe is skipped when a varint of it is bad, its delta
// does not move the ID up, its ID is past Number.MAX_SAFE_INTEGER, or its crafts are below 2 after a +1.
// Crafts over LIST_MAX_CRAFTS read as LIST_MAX_CRAFTS, as in the stored list.
function decodeList(code) {
  code = code.replace(/\.$/, ""); // a chat client can add a "." at the end of a link
  let bin = null;
  try {
    if (/^[A-Za-z0-9_-]+$/.test(code)) bin = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
  } catch { /* not base64 */ }
  if (bin === null || base64url(bin) !== code) return { items: [], bad: 1 };
  const v2 = bin.charCodeAt(0) === 0;
  const vals = readVarints(bin, v2 ? 1 : 0);
  const items = [];
  let bad = 0, prev = 0;
  for (let k = 0; k < vals.length; k++) {
    let d = vals[k], n = 1;
    if (d !== null && v2) {
      const more = d % 2 === 1;
      d = Math.floor(d / 2);
      if (more) {
        n = ++k < vals.length ? vals[k] : null;
        if (n === null || n < 2) { bad++; continue; }
        n = Math.min(n, LIST_MAX_CRAFTS);
      }
    }
    const id = d === null ? NaN : prev + d;
    if (d === null || d < 1 || !Number.isSafeInteger(id)) { bad++; continue; }
    items.push([prev = id, n]);
  }
  return { items, bad };
}

// The URL of the shared view of the entries, with their crafts.
function shareUrl() {
  const list = viewList();
  return location.href.split(/[?#]/)[0] + "?l=" + encodeList(entries.map((x) => [x.rec.id, list[String(x.rec.id)] || 1]));
}

// Writes the list and shows it again. A refused write shows an error.
function save(list) {
  const saved = listWrite(list);
  if (!saved) showError("Could not save the list");
  if (showList() && saved) $("error").hidden = true;
}

// render() with its errors shown. Returns false when it failed.
function showList() {
  try {
    render();
    return true;
  } catch (e) {
    showError("Could not show the data: " + e.message);
    return false;
  }
}

function removeId(id) {
  const list = viewList();
  delete list[id];
  save(list);
}

// A foldable group of the rows start..end-1 of one profession: a header button and the rows.
function buildGroup(prof, name, start, end) {
  const open = !folded.has(prof);
  const group = el("div", "rgroup");
  group.setAttribute("role", "group");
  group.dataset.prof = prof;
  const head = el("button", "cathead");
  head.type = "button";
  head.id = "head-" + prof;
  head.setAttribute("aria-expanded", open ? "true" : "false");
  head.append(el("span", "arrow", "\u25BE"), el("span", "catname", name), el("span", "catcount", String(end - start)));
  head.addEventListener("click", () => toggleFold(prof));
  const line = el("div", "catline");
  line.appendChild(head);
  group.setAttribute("aria-labelledby", head.id);
  const rows = el("div", "catrows");
  rows.setAttribute("role", "list");
  rows.setAttribute("aria-labelledby", head.id);
  rows.hidden = !open;
  for (let i = start; i < end; i++) rows.appendChild(buildRow(entries[i], i));
  group.append(line, rows);
  return group;
}

function buildRow(item, idx) {
  const { rec } = item;
  const name = rec.name + (rec.r.outputQty > 1 ? " x" + rec.r.outputQty : "");
  const wrap = el("div", "lrow");
  wrap.setAttribute("role", "listitem");
  const row = el("button", "recipe");
  row.type = "button";
  row.dataset.idx = idx;
  row.setAttribute("aria-current", "false");
  row.tabIndex = -1;
  row.append(iconFrame("", "small"), el("span", "rname", name));
  row.addEventListener("click", () => {
    select(idx);
    openDetail();
  });
  watchRow(row, whRefOfRecipe(rec));
  const crafts = craftsInput(String(rec.id), "Crafts for " + rec.name);
  crafts.tabIndex = -1; // a Tab stop only beside the selected row (see select)
  // Editing a row selects it, so the detail shows what the number is for.
  crafts.addEventListener("focus", () => { if (selected !== idx) select(idx); });
  wrap.append(row, crafts);
  if (!shared) {
    const rm = el("button", "rremove", "×");
    rm.type = "button";
    rm.tabIndex = -1; // a Tab stop only beside the selected row (see select)
    rm.setAttribute("aria-label", "Remove " + rec.name);
    rm.addEventListener("click", () => removeId(String(rec.id)));
    wrap.append(rm);
  }
  return wrap;
}

// The crafts of a list entry, 1 when the ID is not in the list.
function craftsOf(id) {
  return viewList()[id] || 1;
}

// A small number input for the crafts of the recipe with this ID. Its value is checked when it is committed.
function craftsInput(id, label) {
  const input = el("input", "crafts");
  input.type = "number";
  input.min = 1;
  input.max = LIST_MAX_CRAFTS;
  input.step = 1;
  input.value = craftsOf(id);
  input.dataset.id = id;
  input.setAttribute("aria-label", label);
  input.addEventListener("change", () => setCrafts(id, input.value));
  return input;
}

// Commits a typed crafts value. An invalid one (empty, 0, over the maximum, not a whole number)
// or a refused write goes back to the last valid value. The rows, the detail and the totals follow.
function setCrafts(id, text) {
  const n = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  const list = viewList();
  if (list[id] !== undefined && n >= 1 && n <= LIST_MAX_CRAFTS && n !== list[id]) {
    list[id] = n;
    if (viewWrite(list)) $("error").hidden = true;
    else showError("Could not save the list");
  }
  const now = craftsOf(id);
  for (const input of document.querySelectorAll("input.crafts")) if (input.dataset.id === id) input.value = now;
  if (selectedId === id) fillReagents(); // the rest of the detail stays: a pending tap and the focus are kept
  renderTotals();
}

// "ID <id>" with a button that copies the ID.
function idLine(id) {
  const line = el("div", "dim idline", "ID " + id);
  const btn = el("button", "idcopy", "Copy");
  btn.type = "button";
  copyWithFeedback(btn, () => String(id), () => "Copy");
  line.appendChild(btn);
  return line;
}

let shownCrafts = 0; // the crafts the detail was built with
let detailToken = 0; // a late Wowhead answer is ignored when the detail changed

function renderDetail() {
  const box = $("detail");
  box.textContent = "";
  box.appendChild(backButton());
  const token = ++detailToken;
  const alive = () => token === detailToken;
  const item = entries[selected];
  if (!item) {
    box.appendChild(el("div", "empty", "No recipe selected"));
    return;
  }
  const { rec } = item;
  const ref = whRefOfRecipe(rec);
  box.appendChild(detailTitle(rec, ref));
  box.appendChild(idLine(rec.id));
  const crafts = el("div", "craftsline");
  const cin = craftsInput(String(rec.id), "Crafts");
  const clabel = el("label", "", "Crafts: ");
  clabel.appendChild(cin);
  crafts.appendChild(clabel);
  box.appendChild(crafts);
  itemSection(box, rec, ref, alive);
  box.appendChild(el("div", "reagentsbox"));
  fillReagents();
  knownBySection(box, rec);
}

// Builds the reagents section of the detail again, with the current crafts, in its box.
function fillReagents() {
  const old = $("detail").querySelector(".reagentsbox");
  const item = entries[selected];
  if (!old || !item) return;
  const box = el("div", "reagentsbox");
  const token = detailToken;
  shownCrafts = craftsOf(String(item.rec.id));
  reagentsSection(box, item.rec, () => token === detailToken && box.isConnected, shownCrafts);
  old.replaceWith(box);
}

let totalsToken = 0; // a late Wowhead answer is ignored when the totals changed

// The order of Total reagents: "asc" (lowest amount first) or anything else (highest first).
// The shared view reads it but keeps a change in memory only.
const TOTALS_ORDER_KEY = "mng.totalsorder.v1";
let totalsAsc = null; // read at the first render

function readTotalsAsc() {
  try { return localStorage.getItem(TOTALS_ORDER_KEY) === "asc"; } catch (e) { return false; }
}

// The button after the "Total reagents:" heading that turns the order around.
function totalsOrderButton() {
  const label = totalsAsc ? "Lowest amount first. Click for highest first." : "Highest amount first. Click for lowest first.";
  const btn = el("button", "sortbtn", totalsAsc ? "▴" : "▾");
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", () => {
    totalsAsc = !totalsAsc;
    if (!shared) {
      try { localStorage.setItem(TOTALS_ORDER_KEY, totalsAsc ? "asc" : "desc"); } catch (e) { /* storage blocked: not kept */ }
    }
    renderTotals();
    $("totals").querySelector(".sortbtn").focus();
  });
  return btn;
}

// The "Total reagents" section: every reagent of the list, count times crafts, by amount (then by name).
function renderTotals() {
  const box = $("totals");
  box.textContent = "";
  box.hidden = !entries.length;
  if (!entries.length) return;
  const token = ++totalsToken;
  const alive = () => token === totalsToken;
  const list = viewList();
  const sums = new Map(); // reagent ID -> {n, rec}
  let incomplete = false;
  for (const { rec } of entries) {
    if (rec.noData || rec.r.incomplete) incomplete = true;
    if (rec.noData) continue;
    for (const [iid, n] of rec.r.reagents || []) {
      const sum = sums.get(iid) || { n: 0, rec };
      sum.n += n * (list[String(rec.id)] || 1);
      sums.set(iid, sum);
    }
  }
  if (totalsAsc === null) totalsAsc = readTotalsAsc();
  // The button is a sibling of the h3, not in it: the heading text stays "Total reagents:".
  const head = el("div", "section totalshead");
  head.append(el("h3", "", "Total reagents:"), totalsOrderButton());
  box.appendChild(head);
  [...sums].sort((a, b) => (totalsAsc ? a[1].n - b[1].n : b[1].n - a[1].n) || itemName(a[0]).localeCompare(itemName(b[0])))
    .forEach(([iid, { n, rec }]) => reagentLine(box, rec, iid, n, alive));
  if (incomplete) box.appendChild(el("div", "note", "Some reagents are unknown"));
}

// Roving tabindex: the selected row, its crafts input and its [x] are the Tab stops of the list.
// keepDetail: the detail already shows this recipe.
function select(idx, focus, scroll, keepDetail) {
  selected = idx;
  selectedId = entries[idx] ? String(entries[idx].rec.id) : null;
  for (const row of $("listbox").querySelectorAll(".recipe")) {
    const on = Number(row.dataset.idx) === idx;
    row.setAttribute("aria-current", on ? "true" : "false");
    row.tabIndex = on ? 0 : -1;
    for (const e of row.parentNode.querySelectorAll("input, .rremove")) e.tabIndex = on ? 0 : -1;
    if (on) {
      if (scroll) scrollRowIntoView(row);
      if (focus) row.focus({ preventScroll: true });
    }
  }
  if (!keepDetail) renderDetail();
}

function render() {
  if (!data) return;
  const list = $("list");
  const box = $("listbox");
  const hadFocus = box.contains(document.activeElement);
  const previous = selected;
  if (rowObserver) rowObserver.disconnect();
  rowObserver = new IntersectionObserver((es) => {
    for (const en of es) {
      if (!en.isIntersecting) continue;
      rowObserver.unobserve(en.target);
      rowSeen(en.target);
    }
  }, { root: list.querySelector(".listscroll") });
  if (!index) index = buildIndex();
  // An ID that data does not know is skipped.
  entries = Object.keys(viewList()).map((id) => index.get(id)).filter((x) => x);
  const profName = (p) => data.professions[p] || "";
  entries.sort((a, b) => profName(a.prof).localeCompare(profName(b.prof)) || byName(a.rec, b.rec));
  if (!loadedFolds) {
    loadedFolds = true;
    if (!shared) folded = loadFolds();
  }
  box.textContent = "";
  for (let i = 0; i < entries.length;) {
    let end = i;
    while (end < entries.length && entries[end].prof === entries[i].prof) end++;
    box.appendChild(buildGroup(entries[i].prof, profName(entries[i].prof), i, end));
    i = end;
  }
  box.hidden = !entries.length;
  const msg = $("listmsg");
  msg.textContent = "";
  if (!entries.length) {
    const a = el("a", "", "Back to the recipes");
    a.href = "./";
    if (shared) msg.append("No recipes in this link. ", a);
    else msg.append(...emptyListHelp(a));
  }
  msg.hidden = entries.length > 0;
  $("listtools").hidden = !!shared || !entries.length;
  $("sharebar").hidden = !shared;
  if (shared) {
    const n = shared.missing;
    $("sharemsg").textContent = "Shared list. Crafts you change here are not saved."
      + (n ? " " + (n === 1 ? "1 recipe in the link was" : n + " recipes in the link were") + " not found." : "");
    $("saveshared").hidden = $("addshared").hidden = !entries.length;
  }
  $("status").textContent = entries.length === 1 ? "1 recipe" : entries.length ? entries.length + " recipes" : "No recipes";
  const at = selectedId === null ? -1 : entries.findIndex((x) => String(x.rec.id) === selectedId);
  if (at < 0) leaveDetail();
  // The selected row is gone (or none was selected): the shown row now at its place, else the shown row
  // before it, else that place even when folded. A selected row that stays keeps its detail.
  let idx = at;
  if (at < 0 && entries.length) {
    const near = Math.min(Math.max(previous, 0), entries.length - 1);
    idx = shownFrom(near, 1);
    if (idx < 0) idx = shownFrom(near, -1);
    if (idx < 0) idx = near;
  }
  select(idx, hadFocus, false, at >= 0 && craftsOf(selectedId) === shownCrafts);
  renderTotals();
}

// The text of an empty own list: how to make a list, then the link back to the recipes.
function emptyListHelp(link) {
  const steps = el("ol", "emptysteps");
  for (const s of ["On the recipes page, click a recipe.", "In the recipe details, tick the box after its ID.",
    "Tick more recipes in the list.", "Click \"Add selected # to list\"."]) steps.appendChild(el("li", "", s));
  return [
    el("p", "emptyhead", "Your list is empty."),
    el("p", "", "To make a list:"),
    steps,
    el("p", "", "On this page, you can set the number of crafts for each recipe. \"Total reagents\" shows all the reagents that you need. \"Copy link\" gives a link to share your list."),
    link,
  ];
}

function showError(msg) {
  const e = $("error");
  e.textContent = msg;
  e.hidden = false;
}

// Leaves the shared view for the own list (the link's ?l= goes from the address).
function leaveShared() {
  shared = null;
  folded = loadFolds();
  history.replaceState(history.state, "", location.pathname);
  showList();
}

// A button of the shared view that writes the own list. A refused write keeps the view.
function sharedButton(btn, label, failed, build) {
  btn.addEventListener("click", () => {
    if (!shared) return;
    if (!listWrite(build(listRead(), shared.crafts))) {
      btn.textContent = failed;
      flash(btn, () => { btn.textContent = label; }, 1500);
      return;
    }
    leaveShared();
  });
}

async function init() {
  setupPhoneDetail();
  setupSplitter();
  $("clear").addEventListener("click", () => save({}));
  copyWithFeedback($("copylink"), shareUrl, () => "Copy link");
  sharedButton($("saveshared"), "Save as my list", "Save failed", (own, crafts) => ({ ...crafts }));
  sharedButton($("addshared"), "Add to my list", "Add failed", (own, crafts) => ({ ...crafts, ...own }));
  window.addEventListener("storage", (e) => {
    if (shared) return;
    if (e.key === LIST_FOLDS_KEY || e.key === null) folded = loadFolds();
    if (e.key === LIST_KEY || e.key === LIST_FOLDS_KEY || e.key === null) showList();
  });
  $("list").addEventListener("keydown", (e) => {
    if (!e.target.closest?.(".listscroll")) return; // the totals links keep their keys
    if (e.target.closest?.(".rremove, .crafts")) return; // their keys are their own
    if ((e.key === "Delete" || e.key === "Backspace") && !shared) {
      const row = e.target.closest?.(".recipe");
      if (!row) return;
      e.preventDefault();
      removeId(String(entries[Number(row.dataset.idx)].rec.id));
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    if (!entries.length) return;
    // Only rows that are shown count. A selected row in a folded group: go on from its place.
    const inFolded = entries[selected] && folded.has(entries[selected].prof);
    let next;
    if (e.key === "Home") next = shownFrom(0, 1);
    else if (e.key === "End") next = shownFrom(entries.length - 1, -1);
    else if (e.key === "ArrowDown") next = shownFrom(selected + (inFolded ? 0 : 1), 1);
    else next = shownFrom(selected - (inFolded ? 0 : 1), -1);
    if (next >= 0) select(next, true, true);
  });
  $("listmsg").textContent = "Loading...";
  $("listmsg").hidden = false;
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
    $("listmsg").hidden = true;
    showError("Could not load " + dataUrl + ": " + e.message);
    return;
  }
  await recipesLoad;
  data = loaded;
  showBuilds();
  addDbProfessions();
  const code = new URLSearchParams(location.search).get("l");
  if (code !== null) {
    // An ID that data does not know is skipped like a bad part of the code.
    index = buildIndex();
    const { items, bad } = decodeList(code);
    const known = items.filter(([id]) => index.has(String(id)));
    shared = { crafts: Object.fromEntries(known.map(([id, n]) => [String(id), n])), missing: bad + items.length - known.length };
  }
  showList();
}

init();

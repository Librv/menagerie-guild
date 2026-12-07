"use strict";

let entries = []; // [{prof, rec}] one per list entry that data knows, in name order
let selected = -1; // index into entries
let selectedId = null; // recipe ID of the selected row (kept over a render)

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
  const list = listRead();
  delete list[id];
  save(list);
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
  row.append(iconFrame("", "small"), el("span", "rname", name), el("span", "rprof", data.professions[item.prof] || ""));
  row.addEventListener("click", () => {
    select(idx);
    openDetail();
  });
  watchRow(row, whRefOfRecipe(rec));
  const crafts = craftsInput(String(rec.id), "Crafts for " + rec.name);
  crafts.tabIndex = -1; // a Tab stop only beside the selected row (see select)
  // Editing a row selects it, so the detail shows what the number is for.
  crafts.addEventListener("focus", () => { if (selected !== idx) select(idx); });
  const rm = el("button", "rremove", "×");
  rm.type = "button";
  rm.tabIndex = -1; // a Tab stop only beside the selected row (see select)
  rm.setAttribute("aria-label", "Remove " + rec.name);
  rm.addEventListener("click", () => removeId(String(rec.id)));
  wrap.append(row, crafts, rm);
  return wrap;
}

// The crafts of a list entry, 1 when the ID is not in the list.
function craftsOf(id) {
  return listRead()[id] || 1;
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
  const list = listRead();
  if (list[id] !== undefined && n >= 1 && n <= LIST_MAX_CRAFTS && n !== list[id]) {
    list[id] = n;
    if (listWrite(list)) $("error").hidden = true;
    else showError("Could not save the list");
  }
  const now = craftsOf(id);
  for (const input of document.querySelectorAll("input.crafts")) if (input.dataset.id === id) input.value = now;
  if (selectedId === id) fillReagents(); // the rest of the detail stays: a pending tap and the focus are kept
  renderTotals();
}

// "ID <id>" with a button that copies the ID. On phones the line also holds the Clear
// button (the header one is hidden there), at the place of the main site's copy controls.
function idLine(id) {
  const line = el("div", "dim idline", "ID " + id);
  const btn = el("button", "idcopy", "Copy");
  btn.type = "button";
  copyWithFeedback(btn, () => String(id), () => "Copy");
  line.appendChild(btn);
  const clear = el("button", "idcopy idclear", "Clear list");
  clear.type = "button";
  clear.addEventListener("click", () => save({}));
  line.appendChild(clear);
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

// The "Total reagents" section: every reagent of the list, count times crafts, by name.
function renderTotals() {
  const box = $("totals");
  box.textContent = "";
  box.hidden = !entries.length;
  if (!entries.length) return;
  const token = ++totalsToken;
  const alive = () => token === totalsToken;
  const list = listRead();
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
  box.appendChild(el("h3", "section", "Total reagents:"));
  [...sums].sort((a, b) => itemName(a[0]).localeCompare(itemName(b[0])))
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
  entries = Object.keys(listRead()).map((id) => index.get(id)).filter((x) => x);
  entries.sort((a, b) => byName(a.rec, b.rec));
  box.textContent = "";
  entries.forEach((item, i) => box.appendChild(buildRow(item, i)));
  box.hidden = !entries.length;
  const msg = $("listmsg");
  msg.textContent = "";
  if (!entries.length) {
    msg.append("Your list is empty. ");
    const a = el("a", "", "Back to the recipes");
    a.href = "index.html";
    msg.appendChild(a);
  }
  msg.hidden = entries.length > 0;
  $("clear").hidden = !entries.length;
  $("status").textContent = entries.length === 1 ? "1 recipe" : entries.length ? entries.length + " recipes" : "No recipes";
  const at = selectedId === null ? -1 : entries.findIndex((x) => String(x.rec.id) === selectedId);
  if (at < 0) leaveDetail();
  // The selected row is gone: the row now at its place, or the last one. A selected row that stays keeps its detail.
  select(at >= 0 ? at : entries.length ? Math.min(Math.max(previous, 0), entries.length - 1) : -1, hadFocus, false, at >= 0 && craftsOf(selectedId) === shownCrafts);
  renderTotals();
}

function showError(msg) {
  const e = $("error");
  e.textContent = msg;
  e.hidden = false;
}

async function init() {
  setupPhoneDetail();
  setupSplitter();
  $("clear").addEventListener("click", () => save({}));
  window.addEventListener("storage", (e) => { if (e.key === LIST_KEY || e.key === null) showList(); });
  $("list").addEventListener("keydown", (e) => {
    if (!e.target.closest?.(".listscroll")) return; // the totals links keep their keys
    if (e.target.closest?.(".rremove, .crafts")) return; // their keys are their own
    if (e.key === "Delete" || e.key === "Backspace") {
      const row = e.target.closest?.(".recipe");
      if (!row) return;
      e.preventDefault();
      removeId(String(entries[Number(row.dataset.idx)].rec.id));
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    if (!entries.length) return;
    const last = entries.length - 1;
    let next;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else next = Math.max(0, Math.min(last, selected + (e.key === "ArrowDown" ? 1 : -1)));
    select(next, true, true);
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
  showList();
}

init();

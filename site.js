"use strict";

// The in-game paste line. Its length must stay <= 255 (chat line limit). Now 248.
const SHARE_LINE = '/run local n,m=0,"" for _,i in ipairs(C_TradeSkillUI.GetAllRecipeIDs()) do if C_TradeSkillUI.GetRecipeInfo(i).learned then n=n+1 m=m..i.."," end end m=n..":"..m for i=1,#m,250 do C_ChatInfo.SendAddonMessage("MngH1Ash40B",m:sub(i,i+249),"GUILD") end';

// Phone layout (the same query is in site.css): one pane at a time, list then detail.
const PHONE_QUERY = "(max-width: 700px), (max-height: 500px)";
const phone = window.matchMedia(PHONE_QUERY);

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

let detailToken = 0; // a late Wowhead answer is ignored when the detail changed

// Ticks: the user ticks recipes (the box in the detail ID line, or the row
// boxes that show while something is ticked) and copies their IDs. The
// selection (recipe IDs in tick order) lives only in memory, it is not saved.
const selection = new Set();
let shownIds = []; // IDs of the rows the list shows, folded categories too

const copyLabel = () => "Copy " + selection.size + (selection.size === 1 ? " ID" : " IDs");

// Writes text to the clipboard and shows "Copied" or "Copy failed" on the button
// for a moment, then its normal label (a function: the label can change meanwhile).
function copyWithFeedback(btn, text, label) {
  btn.addEventListener("click", async () => {
    let msg = "Copied";
    try {
      await navigator.clipboard.writeText(text());
    } catch (e) { msg = "Copy failed"; }
    btn.textContent = msg;
    flash(btn, () => { btn.textContent = label(); }, 1500);
  });
}

// Runs restore after ms. A new call for the same owner restarts the wait.
function flash(owner, restore, ms) {
  clearTimeout(owner._flash);
  owner._flash = setTimeout(restore, ms);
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
  const add = document.querySelector("#detail .seladd");
  if (add) {
    add.hidden = !any;
    add.querySelector("button").textContent = addLabel();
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

const addLabel = () => "Add " + selection.size + " to list";

// The "List (n)" link in the top bar: shown while the list has IDs.
function updateListLink() {
  const n = Object.keys(listRead()).length;
  const a = $("listlink");
  a.hidden = n === 0;
  a.textContent = "List (" + n + ")";
}

// The button that adds the ticked recipes to the list. For 2 s after a click it
// is replaced by an "Added" link to the list page. Hidden while nothing is ticked.
function addButton() {
  const box = el("span", "seladd");
  box.hidden = selection.size === 0;
  const btn = el("button", "idcopy", addLabel());
  btn.type = "button";
  const done = el("a", "idcopy", "Added");
  done.href = "list.html";
  done.hidden = true;
  btn.addEventListener("click", () => {
    const kept = listAdd([...selection]);
    updateListLink();
    if (!kept) {
      btn.textContent = "Add failed";
      flash(box, () => { btn.textContent = addLabel(); }, 2000);
      return;
    }
    btn.hidden = true;
    done.hidden = false;
    done.focus();
    flash(box, () => {
      const focused = document.activeElement === done;
      btn.hidden = false;
      done.hidden = true;
      if (focused) btn.focus();
    }, 2000);
  });
  box.append(btn, done);
  return box;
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
  line.appendChild(addButton());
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
      line.appendChild(addButton());
      box.appendChild(line);
    }
    box.appendChild(el("div", "empty", "No recipe selected"));
    return;
  }
  const { rec } = item;
  const ref = whRefOfRecipe(rec);
  box.appendChild(detailTitle(rec, ref));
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
  reagentsSection(box, rec, alive);
  knownBySection(box, rec);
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
  updateListLink();
  window.addEventListener("storage", (e) => { if (e.key === LIST_KEY || e.key === null) updateListLink(); });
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

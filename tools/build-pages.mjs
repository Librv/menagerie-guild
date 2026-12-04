// Builds one static share page per recipe (r/<spellID>/index.html) with
// Open Graph tags, so a pasted link shows the recipe and who knows it.
// Run: node tools/build-pages.mjs <outDir>
// Reads the data and recipe gists through the GitHub API. No dependencies.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DATA_GIST = "c803392e2c8feab58116865da0876b73";
const RECIPE_GIST = "a229a76ded57b22ddd1de07ac980ec3b";
const SITE_NAME = "Menagerie: Guild recipes";
const MAX_TITLE_BYTES = 70;
const MAX_DESC_BYTES = 350;
const MAX_DESC_LINES = 20;

// Item quality -> color, as in site.css.
const QUALITY_COLOR = {
  0: "#9d9d9d", 1: "#ffffff", 2: "#1eff00", 3: "#0070dd", 4: "#a335ee",
  5: "#ff8000", 6: "#e6cc80", 7: "#00ccff", 8: "#00ccff", 9: "#71d5ff", 10: "#ff4040",
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const byName = (a, b) => a.name.localeCompare(b.name);
const bytes = (s) => Buffer.byteLength(s, "utf8");

const escHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Attribute value; newlines become entities so they survive the attribute.
const escAttr = (s) => escHtml(s).replace(/\n/g, "&#10;");

// Cut s to at most max UTF-8 bytes on a code point boundary, ending in "…".
function cutBytes(s, max) {
  if (bytes(s) <= max) return s;
  let out = "";
  let used = bytes("…");
  for (const ch of s) {
    used += bytes(ch);
    if (used > max) break;
    out += ch;
  }
  return out + "…";
}

// Same rule as recipeInfo in site.js: data.json name first, then recipes.json.
function recipeName(id, data, recipes) {
  const r = isObj(data.recipes) && Object.hasOwn(data.recipes, id) ? data.recipes[id] : null;
  const d = recipes.recipes[id];
  const ok = (x) => isObj(x) && typeof x.name === "string" && x.name !== "";
  return ok(r) ? r.name : ok(d) ? d.name : "Recipe " + id;
}

// Same rule as recipesOf in site.js, for every profession of every member.
function knownBy(id, data) {
  const list = [];
  const members = isObj(data.members) ? data.members : {};
  for (const key of Object.keys(members)) {
    // A control character (a newline) would break the line cap of the description.
    const member = key.replace(/\p{Cc}/gu, "");
    const m = members[key];
    if (!isObj(m)) continue;
    for (const p of Object.values(m)) {
      if (!isObj(p)) continue;
      if ((Array.isArray(p.recipes) ? p.recipes : []).includes(Number(id))) {
        list.push({ name: member, savedAt: p.savedAt, manual: false });
      }
      if (isObj(p.added)) {
        for (const [key, t] of Object.entries(p.added)) {
          if (!/^\d+$/.test(key) || Number(key) !== Number(id)) continue;
          list.push({ name: member, savedAt: Number.isFinite(t) && t > 0 ? t : NaN, manual: true });
        }
      }
    }
  }
  // Oldest first; a missing or invalid date goes last; ties by name, then scan before hand-added.
  const ts = (k) => (Number.isFinite(k.savedAt) ? k.savedAt : Infinity);
  list.sort((a, b) => (ts(a) === ts(b) ? 0 : ts(a) > ts(b) ? 1 : -1) || byName(a, b) || a.manual - b.manual);
  return list.map((k) => k.name + (k.manual ? "*" : ""));
}

// "Known by:" text that fits both limits; names drop from the end for "+N more".
function description(names) {
  const head = "Known by:";
  if (!names.length) return head + "\nNobody";
  const fits = (lines) => lines.length <= MAX_DESC_LINES && bytes(lines.join("\n")) <= MAX_DESC_BYTES;
  if (fits([head, ...names])) return [head, ...names].join("\n");
  for (let k = names.length - 1; k > 0; k--) {
    const lines = [head, ...names.slice(0, k), "+" + (names.length - k) + " more"];
    if (fits(lines)) return lines.join("\n");
  }
  return head + "\n+" + names.length + " more";
}

function page(id, name, names, item) {
  const title = cutBytes(name, MAX_TITLE_BYTES);
  const target = "../../#r/" + id;
  const meta = [
    ["og:title", title],
    ["og:description", description(names)],
    ["og:site_name", SITE_NAME],
    ["og:type", "website"],
  ].map(([k, v]) => `<meta property="${k}" content="${escAttr(v)}">`);
  // Same rule as validQuality in site.js.
  if (isObj(item) && Number.isInteger(item.quality) && item.quality >= 0 && item.quality <= 10) {
    meta.push(`<meta name="theme-color" content="${QUALITY_COLOR[item.quality]}">`);
  }
  // The icon name goes into a URL: allow only plain names.
  if (isObj(item) && typeof item.icon === "string" && /^[a-z0-9_-]+$/i.test(item.icon)) {
    meta.push(
      `<meta property="og:image" content="https://wow.zamimg.com/images/wow/icons/large/${item.icon}.jpg">`,
      `<meta property="og:image:width" content="56">`,
      `<meta property="og:image:height" content="56">`,
    );
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escHtml(title)}</title>
${meta.join("\n")}
<script>location.replace("${target}")</script>
</head>
<body>
<p><a href="${target}">Open ${escHtml(name)} on the guild recipes site</a></p>
</body>
</html>
`;
}

// Map of relative path -> HTML, one page per recipe of recipes.json.
export function buildPages({ data, recipes, tooltips }) {
  const pages = new Map();
  const items = tooltips && isObj(tooltips.items) ? tooltips.items : {};
  for (const id of Object.keys(recipes.recipes)) {
    if (!/^\d+$/.test(id)) {
      console.warn("warning: skipped recipe key " + JSON.stringify(id));
      continue;
    }
    const d = recipes.recipes[id];
    const output = isObj(d) ? d.output : undefined;
    const item = output !== undefined && Object.hasOwn(items, output) ? items[output] : null;
    pages.set(`r/${id}/index.html`, page(id, recipeName(id, data, recipes), knownBy(id, data), item));
  }
  return pages;
}

// Anonymous API reads share a 60/h limit per IP, and runner IPs are shared, so
// the Action passes its token. The token goes to api.github.com only, never to
// the raw_url host.
async function getGist(fetchFn, id, token) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "menagerie-build-pages" };
  const get = async (url, extra = {}) => {
    const res = await fetchFn(url, { headers: { ...headers, ...extra } });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`${url}: HTTP ${res.status} ${body.slice(0, 200)}`.trim());
    }
    return res;
  };
  const auth = token ? { Authorization: "Bearer " + token } : {};
  return { get, gist: await (await get("https://api.github.com/gists/" + id, auth)).json() };
}

async function gistFile({ get, gist }, name) {
  const f = gist.files && gist.files[name];
  if (!f) throw new Error(name + " is missing from the gist");
  if (!f.truncated) return JSON.parse(f.content);
  return JSON.parse(await (await get(f.raw_url)).text());
}

// Loads the sources; data.json and recipes.json failures throw, tooltips only warn.
export async function loadSources(fetchFn, token) {
  const dataGist = await getGist(fetchFn, DATA_GIST, token);
  const recipeGist = await getGist(fetchFn, RECIPE_GIST, token);
  const data = await gistFile(dataGist, "data.json");
  const recipes = await gistFile(recipeGist, "recipes.json");
  if (!isObj(recipes.recipes)) throw new Error("recipes.json has no recipes object");
  let tooltips = null;
  try {
    tooltips = await gistFile(recipeGist, "tooltips.json");
    // The two files are written in two steps: a build mismatch means a stale pair.
    if (tooltips.build !== recipes.build) {
      console.warn("warning: tooltips.json build differs from recipes.json, ignoring tooltips");
      tooltips = null;
    }
  } catch (e) {
    console.warn("warning: no tooltips, pages get no icon or color: " + e.message);
  }
  return { data, recipes, tooltips };
}

async function main(outDir) {
  if (!outDir) {
    console.error("usage: node tools/build-pages.mjs <outDir>");
    process.exit(2);
  }
  let sources;
  try {
    sources = await loadSources(fetch, process.env.GITHUB_TOKEN);
  } catch (e) {
    console.error("error: cannot load the gists: " + e.message);
    process.exit(1);
  }
  const pages = buildPages(sources);
  for (const [rel, html] of pages) {
    const file = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  }
  console.log(`wrote ${pages.size} pages to ${outDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2]);

-- Export the MenagerieGuild table of a Menagerie SavedVariables file to data.json.
-- Usage: lua5.1 export.lua <SavedVariables Menagerie.lua> <out data.json>
-- Icons, colors and tooltips of items are not exported: the site fetches them
-- from Wowhead in the visitor's browser. A valid quality saved by the addon is
-- passed through (the site uses it for the addon tip when Wowhead has no data).

local function fail(msg)
  io.stderr:write("export.lua: ", msg, "\n")
  os.exit(1)
end

---------------------------------------------------------------------------
-- JSON helpers
---------------------------------------------------------------------------

local escapes = {
  ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\t"] = "\\t", ["\r"] = "\\r",
}

local function jstr(s)
  s = tostring(s)
  return '"' .. s:gsub('[%c"\\]', function(c)
    return escapes[c] or string.format("\\u%04X", c:byte())
  end) .. '"'
end

local function jnum(n)
  if type(n) ~= "number" or n ~= n or n == math.huge or n == -math.huge then
    fail("invalid number in the data: " .. tostring(n))
  end
  if n == math.floor(n) then
    if math.abs(n) > 2 ^ 53 then
      fail("whole number out of range in the data: " .. tostring(n))
    end
    return string.format("%d", n)
  end
  return string.format("%.14g", n)
end

-- Sorted key list: numeric strings numerically, the rest by byte order.
local function sortedKeys(t, numeric)
  local keys = {}
  for k in pairs(t) do
    keys[#keys + 1] = k
  end
  if numeric then
    for _, k in ipairs(keys) do
      if type(k) ~= "number" and not tonumber(k) then
        fail("non-numeric key in the data: " .. tostring(k))
      end
    end
    table.sort(keys, function(a, b) return tonumber(a) < tonumber(b) end)
  else
    for _, k in ipairs(keys) do
      if type(k) ~= "string" then
        fail("non-string key in the data: " .. tostring(k))
      end
    end
    table.sort(keys)
  end
  return keys
end

local function idKey(k)
  return '"' .. jnum(tonumber(k)) .. '"'
end

-- Compact object: fields = list of { key, encodedValue } in the given order.
local function compactObject(fields)
  table.sort(fields, function(a, b) return a[1] < b[1] end)
  local parts = {}
  for _, f in ipairs(fields) do
    parts[#parts + 1] = jstr(f[1]) .. ": " .. f[2]
  end
  return "{" .. table.concat(parts, ", ") .. "}"
end

local function needTable(v, what)
  if type(v) ~= "table" then
    fail(what .. " is not a table")
  end
  return v
end

local function needNumber(v, what)
  if type(v) ~= "number" then
    fail(what .. " is not a number")
  end
  return v
end

local function needString(v, what)
  if type(v) ~= "string" then
    fail(what .. " is not a string")
  end
  return v
end

-- One section: { "key": {\n entries one per line \n} }
local function section(name, entries)
  if #entries == 0 then
    return jstr(name) .. ": {}"
  end
  return jstr(name) .. ": {\n" .. table.concat(entries, ",\n") .. "\n}"
end

---------------------------------------------------------------------------
-- Encoders per section
---------------------------------------------------------------------------

local function encodeMembers(members)
  local entries = {}
  for _, name in ipairs(sortedKeys(members, false)) do
    local profs = needTable(members[name], "members[" .. name .. "]")
    local profParts = {}
    for _, pid in ipairs(sortedKeys(profs, true)) do
      local where = "members[" .. name .. "][" .. tostring(pid) .. "]"
      local p = needTable(profs[pid], where)
      local seen, ids = {}, {}
      for _, rid in ipairs(needTable(p.recipes or {}, where .. ".recipes")) do
        needNumber(rid, where .. ".recipes entry")
        if not seen[rid] then
          seen[rid] = true
          ids[#ids + 1] = rid
        end
      end
      table.sort(ids)
      local idStrs = {}
      for i, rid in ipairs(ids) do
        idStrs[i] = jnum(rid)
      end
      local fields = {
        { "recipes", "[" .. table.concat(idStrs, ", ") .. "]" },
        { "savedAt", jnum(needNumber(p.savedAt, where .. ".savedAt")) },
      }
      profParts[#profParts + 1] = idKey(pid) .. ": " .. compactObject(fields)
    end
    entries[#entries + 1] = jstr(name) .. ": {" .. table.concat(profParts, ", ") .. "}"
  end
  return section("members", entries)
end

local function encodeProfessions(profs)
  local entries = {}
  for _, pid in ipairs(sortedKeys(profs, true)) do
    local name = needString(profs[pid], "professions[" .. tostring(pid) .. "]")
    entries[#entries + 1] = idKey(pid) .. ": " .. jstr(name)
  end
  return section("professions", entries)
end

local function encodeRecipes(recipes)
  local entries = {}
  for _, rid in ipairs(sortedKeys(recipes, true)) do
    local where = "recipes[" .. tostring(rid) .. "]"
    local r = needTable(recipes[rid], where)
    local fields = {
      { "name", jstr(needString(r.name, where .. ".name")) },
      { "outputQty", jnum(needNumber(r.outputQty or 1, where .. ".outputQty")) },
    }
    if r.output ~= nil then
      fields[#fields + 1] = { "output", jnum(needNumber(r.output, where .. ".output")) }
    end
    if r.incomplete ~= nil then
      fields[#fields + 1] = { "incomplete", r.incomplete and "true" or "false" }
    end
    if r.tip ~= nil then
      fields[#fields + 1] = { "tip", jstr(needString(r.tip, where .. ".tip")) }
    end
    local reagents = {}
    for i, rg in ipairs(needTable(r.reagents or {}, where .. ".reagents")) do
      needTable(rg, where .. ".reagents[" .. i .. "]")
      reagents[i] = "[" .. jnum(needNumber(rg[1], where .. " reagent id")) .. ", "
        .. jnum(needNumber(rg[2], where .. " reagent qty")) .. "]"
    end
    fields[#fields + 1] = { "reagents", "[" .. table.concat(reagents, ", ") .. "]" }
    entries[#entries + 1] = idKey(rid) .. ": " .. compactObject(fields)
  end
  return section("recipes", entries)
end

local function validQuality(q)
  return type(q) == "number" and q == math.floor(q) and q >= 0 and q <= 8
end

local function encodeItems(items)
  local entries = {}
  for _, iid in ipairs(sortedKeys(items, true)) do
    local where = "items[" .. tostring(iid) .. "]"
    local it = needTable(items[iid], where)
    local fields = { { "name", jstr(needString(it.name, where .. ".name")) } }
    if validQuality(it.quality) then
      fields[#fields + 1] = { "quality", jnum(it.quality) }
    end
    if it.tip ~= nil then
      fields[#fields + 1] = { "tip", jstr(needString(it.tip, where .. ".tip")) }
    end
    entries[#entries + 1] = idKey(iid) .. ": " .. compactObject(fields)
  end
  return section("items", entries)
end

---------------------------------------------------------------------------
-- Main
---------------------------------------------------------------------------

local inPath, outPath = arg[1], arg[2]
if not inPath or not outPath or arg[3] then
  io.stderr:write("usage: lua5.1 export.lua <SavedVariables Menagerie.lua> <out data.json>\n")
  os.exit(1)
end

local inFile, inErr = io.open(inPath, "rb")
if not inFile then
  fail("cannot open " .. inPath .. ": " .. tostring(inErr))
end
local src = inFile:read("*a")
inFile:close()
if src:sub(1, 1) == "\27" then
  fail(inPath .. " is precompiled Lua bytecode, which is not accepted")
end

local chunk, err = loadstring(src, "=SavedVariables")
if not chunk then
  fail("cannot load " .. inPath .. ": " .. tostring(err))
end

local env = {}
setfenv(chunk, env)

-- Stop a runaway chunk: error after MAX_TICKS * HOOK_STEP VM instructions.
local HOOK_STEP, MAX_TICKS = 1e6, 100
local ticks = 0
debug.sethook(function()
  ticks = ticks + 1
  if ticks >= MAX_TICKS then
    error("instruction limit exceeded", 2)
  end
end, "", HOOK_STEP)
local ok, runErr = pcall(chunk)
debug.sethook()
if not ok then
  fail("error while running " .. inPath .. ": " .. tostring(runErr))
end

local guild = env.MenagerieGuild
if type(guild) ~= "table" then
  fail("MenagerieGuild is missing or not a table in " .. inPath)
end
if guild.version ~= 1 then
  fail("unsupported MenagerieGuild version: " .. tostring(guild.version))
end

local body = "{\n"
  .. encodeMembers(needTable(guild.members or {}, "members")) .. ",\n"
  .. encodeProfessions(needTable(guild.professions or {}, "professions")) .. ",\n"
  .. encodeRecipes(needTable(guild.recipes or {}, "recipes")) .. ",\n"
  .. encodeItems(needTable(guild.items or {}, "items")) .. ",\n"
  .. '"version": 1\n}\n'

local tmpPath = outPath .. ".tmp"
local f, openErr = io.open(tmpPath, "wb")
if not f then
  fail("cannot write " .. tmpPath .. ": " .. tostring(openErr))
end
local wok, werr = f:write(body)
local cok, cerr = f:close()
if not wok or not cok then
  os.remove(tmpPath)
  fail("cannot write " .. tmpPath .. ": " .. tostring(werr or cerr))
end
local rok, rerr = os.rename(tmpPath, outPath)
if not rok then
  os.remove(tmpPath)
  fail("cannot rename to " .. outPath .. ": " .. tostring(rerr))
end

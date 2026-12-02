-- Run from the repo root: lua5.1 tests/test_export.lua
local tmp = "tests/tmp_export"
local failures = 0

local function check(name, ok, detail)
  if ok then
    print("PASS " .. name)
  else
    failures = failures + 1
    print("FAIL " .. name .. (detail and (": " .. detail) or ""))
  end
end

local function read(path)
  local f = io.open(path, "rb")
  if not f then return nil end
  local s = f:read("*a")
  f:close()
  return s
end

local function write(path, s)
  local f = assert(io.open(path, "wb"))
  f:write(s)
  f:close()
end

local function exists(path)
  local f = io.open(path, "rb")
  if f then f:close() end
  return f ~= nil
end

-- Returns true when the export exits with code 0.
local function export(inPath, outPath)
  return os.execute(string.format("lua5.1 export.lua '%s' '%s' >/dev/null 2>&1", inPath, outPath)) == 0
end

os.execute("rm -rf " .. tmp)
assert(os.execute("mkdir -p " .. tmp) == 0)

-- Fixture export matches the expected file byte for byte, and is repeatable.
local expected = read("tests/fixture/expected.json")
local out1, out2 = tmp .. "/out1.json", tmp .. "/out2.json"
check("fixture export succeeds", export("tests/fixture/Menagerie.lua", out1))
check("fixture export equals expected.json", read(out1) == expected)
check("second run is byte-identical", export("tests/fixture/Menagerie.lua", out2) and read(out2) == read(out1))
check("no temp file is left behind", not exists(out1 .. ".tmp"))

-- Error cases fail and leave an existing output file untouched.
local sentinel = "SENTINEL\n"
local marker = tmp .. "/marker"
local cases = {
  { "missing input file", nil },
  { "syntax error", "MenagerieGuild = {" },
  { "runtime error", "error('boom')" },
  { "no MenagerieGuild", "MenagerieDB = {}\n" },
  { "MenagerieGuild is not a table", "MenagerieGuild = 5\n" },
  { "wrong version", "MenagerieGuild = { version = 2 }\n" },
  { "bytecode file", "\27Lua\1\2\3\4" },
  { "infinite loop", "while true do end\n" },
  { "huge whole number", "MenagerieGuild = { version = 1, items = { [1e300] = { name = 'x' } } }\n" },
}
-- Sandboxed calls must fail or be harmless, and must never run.
for _, call in ipairs({ "os.exit(0)", "io.open('MARKER', 'w'):close()", "os.execute('touch MARKER')" }) do
  cases[#cases + 1] = { "sandbox: " .. call:match("^[%w.]+"),
    call:gsub("MARKER", marker) .. "\nMenagerieGuild = { version = 1 }\n" }
end
for i, c in ipairs(cases) do
  local inPath = tmp .. "/in" .. i .. ".lua"
  local outPath = tmp .. "/out_err" .. i .. ".json"
  if c[2] then write(inPath, c[2]) end
  write(outPath, sentinel)
  local ok = export(inPath, outPath)
  check("error: " .. c[1], not ok and read(outPath) == sentinel)
end
check("sandboxed file did not create the marker", not exists(marker))

-- Control characters other than \n \t \r are escaped as \uXXXX.
write(tmp .. "/ctl.lua", "MenagerieGuild = { version = 1, professions = { [1] = 'a\\1b' } }\n")
check("control char is escaped", export(tmp .. "/ctl.lua", tmp .. "/ctl.json")
  and (read(tmp .. "/ctl.json") or ""):find('"a\\u0001b"', 1, true) ~= nil)

os.execute("rm -rf " .. tmp)
if failures > 0 then
  print(failures .. " check(s) failed")
  os.exit(1)
end
print("all checks passed")

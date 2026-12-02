#!/usr/bin/env bash
# Offline test of publish.sh with a fake gh. Run from the repo root: bash tests/test_publish.sh
set -euo pipefail

# Guard first: before the trap exists, so a real data.json is never deleted.
if [ -e data.json ]; then echo "data.json exists: the test would overwrite it" >&2; exit 2; fi

tmp="$(mktemp -d tests/tmp_publish.XXXXXX)"
tmp="$(cd "$tmp" && pwd)"
# data.json and data.json.tmp are created by publish.sh in this run (the guard
# above proved data.json did not exist before).
trap 'rm -rf "$tmp" data.json data.json.tmp' EXIT
failed=0

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; failed=1; }

# Fake gh: log the arguments, print the fake remote file for "gist view".
# FAKE_VIEW_FAIL=1 makes "gist view" fail.
cat >"$tmp/fakegh" <<'EOS'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_LOG"
if [ "$1 $2" = "gist view" ]; then
  [ "${FAKE_VIEW_FAIL:-}" = 1 ] && exit 1
  cat "$FAKE_REMOTE"
fi
EOS
chmod +x "$tmp/fakegh"
echo '{"version": 1}' >"$tmp/remote"
export GH="$tmp/fakegh" FAKE_LOG="$tmp/log" FAKE_REMOTE="$tmp/remote"

SV=tests/fixture/Menagerie.lua

if out="$(./publish.sh "$SV" 2>&1)" && echo "$out" | grep -q '^Published$' && grep -q '^gist edit' "$tmp/log"; then
  pass "changed data: publish edits the gist"
else
  fail "publish with changed data: $out"
fi

# The remote now holds the exported file: a second run changes nothing.
cp data.json "$tmp/remote"
rm -f "$tmp/log"
if out="$(./publish.sh "$SV" 2>&1)" && echo "$out" | grep -q '^No change$' && ! grep -q '^gist edit' "$tmp/log"; then
  pass "same data: no change, no gist edit"
else
  fail "publish with same data: $out"
fi

# "gist view" fails: exit 1 and no edit (an empty remote must not look like a change).
rm -f "$tmp/log"
rc=0
out="$(FAKE_VIEW_FAIL=1 ./publish.sh "$SV" 2>&1)" || rc=$?
if [ "$rc" = 1 ] && ! grep -q '^gist edit' "$tmp/log"; then
  pass "gist view fails: exit 1, no gist edit"
else
  fail "gist view failure: rc=$rc $out"
fi

# No argument and no MENAGERIE_SV: usage error, exit 2.
rc=0
out="$(env -u MENAGERIE_SV ./publish.sh 2>&1)" || rc=$?
if [ "$rc" = 2 ]; then
  pass "no argument and no MENAGERIE_SV: exit 2"
else
  fail "no argument: rc=$rc $out"
fi

exit "$failed"

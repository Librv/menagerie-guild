#!/usr/bin/env bash
# Export the guild recipe data and update the secret gist that the site reads.
# Usage: ./publish.sh [path to Menagerie.lua SavedVariables]
# Without an argument, the path comes from the MENAGERIE_SV environment variable.
# Env override, for tests: GH (the gh command).
set -euo pipefail

GIST_ID="c803392e2c8feab58116865da0876b73"
GH="${GH:-gh}"

SV="${1:-${MENAGERIE_SV:-}}"
if [ -z "$SV" ]; then
  echo "usage: $0 <path to Menagerie.lua SavedVariables>  (or set MENAGERIE_SV)" >&2
  exit 2
fi
# Resolve a relative path before the cd below.
SV="$(realpath -- "$SV")"

cd "$(dirname "${BASH_SOURCE[0]}")"

lua5.1 export.lua "$SV" data.json

remote="$(mktemp)"
trap 'rm -f "$remote"' EXIT
if ! "$GH" gist view "$GIST_ID" --filename data.json --raw >"$remote"; then
  echo "publish.sh: could not fetch the current gist content" >&2
  exit 1
fi

# gh may add or strip one trailing newline: compare without trailing newlines.
if [ "$(cat "$remote")" = "$(cat data.json)" ]; then
  echo "No change"
  exit 0
fi

"$GH" gist edit "$GIST_ID" --filename data.json data.json
echo "Published"

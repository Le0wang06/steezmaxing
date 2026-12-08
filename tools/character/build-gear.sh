#!/bin/sh
# Rebuilds public/models/gear.glb from the Blender scripts, headless:
#   sh tools/character/build-gear.sh [work-dir]
# BLENDER overrides the Blender binary (default: the official macOS app).
set -eu
cd "$(dirname "$0")/.."
work="${1:-${TMPDIR:-/tmp}/steez-gear-build}"
blender="${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}"
mkdir -p "$work"
node tools/character/export-gear-reference.ts "$work/reference.json"
"$blender" -b --factory-startup --python tools/character/blender/build_gear.py -- "$work/reference.json" "$work/raw.glb"
node tools/character/build-gear-model.ts "$work/raw.glb" "$work/reference.json" public/models/gear.glb

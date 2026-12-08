#!/bin/sh
# Rebuilds public/models/gear.glb from the Blender scripts, headless:
#   sh scripts/build-gear.sh [work-dir]
# BLENDER overrides the Blender binary (default: the official macOS app).
set -eu
cd "$(dirname "$0")/.."
work="${1:-${TMPDIR:-/tmp}/steez-gear-build}"
blender="${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}"
mkdir -p "$work"
node scripts/export-gear-reference.ts "$work/reference.json"
"$blender" -b --factory-startup --python scripts/blender/build_gear.py -- "$work/reference.json" "$work/raw.glb"
node scripts/build-gear-model.ts "$work/raw.glb" "$work/reference.json" public/models/gear.glb

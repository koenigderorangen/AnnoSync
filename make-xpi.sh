#!/usr/bin/env bash

set -euo pipefail

version="$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')"
plugin_name="annosync-${version}.xpi"
tmp_dir=".build-xpi"

rm -rf "$tmp_dir"
mkdir -p "$tmp_dir"

cp manifest.json "$tmp_dir/"
cp bootstrap.js "$tmp_dir/"
cp annotation-note-sync.js "$tmp_dir/"
cp prefs.js "$tmp_dir/"
cp preferences.xhtml "$tmp_dir/"
cp preferences.js "$tmp_dir/"
cp -R icons "$tmp_dir/"

cd "$tmp_dir"
zip -qr "../$plugin_name" .

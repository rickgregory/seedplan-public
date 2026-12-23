#!/bin/bash
# Builds "Seedplan Tent.app"; with --install, also puts it in /Applications and opens it. Needs Xcode.
# Signed ad hoc by default, which is enough for the Mac it was built on; set SIGN_ID to use a certificate.
set -euo pipefail
cd "$(dirname "$0")"
# Not inside the repo: a synced Documents folder tags the files, and codesign refuses them.
out="$HOME/Library/Caches/seedplan-tent"
app="$out/Seedplan Tent.app"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cat Info.plist > "$app/Contents/Info.plist"
xcrun swiftc -sdk "$(xcrun --sdk macosx --show-sdk-path)" -target arm64-apple-macos15.0 -swift-version 6 -O -whole-module-optimization \
  -parse-as-library -module-name SeedplanTent Sources/*.swift -o "$app/Contents/MacOS/SeedplanTent"
codesign --force --sign "${SIGN_ID:--}" --options runtime --entitlements App.entitlements "$app"
codesign --verify --strict "$app"
echo "Built $app"

if [[ "${1:-}" == "--install" ]]; then
  pkill -x SeedplanTent && sleep 1 || true
  rm -rf "/Applications/Seedplan Tent.app"
  ditto "$app" "/Applications/Seedplan Tent.app"
  open "/Applications/Seedplan Tent.app"
  echo "Installed in /Applications"
fi

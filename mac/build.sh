#!/bin/bash
# Builds Chartdesk.app (a native window around the local server) and installs it to
# /Applications. Re-run after moving the Chartdesk folder or changing Node.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js not found on PATH"; exit 1; }
VERSION="$(sed -n 's/.*"version": "\(.*\)".*/\1/p' ../package.json | head -1)"

if [ ! -f AppIcon.icns ]; then
  echo "==> Drawing the icon ..."
  swift make_icon.swift >/dev/null
  iconutil -c icns AppIcon.iconset -o AppIcon.icns
  rm -rf AppIcon.iconset
fi

echo "==> Compiling ..."
mkdir -p build
swiftc -O -o build/Chartdesk main.swift -framework Cocoa -framework WebKit

APP="build/Chartdesk.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp build/Chartdesk "$APP/Contents/MacOS/Chartdesk"
cp AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Chartdesk</string>
  <key>CFBundleDisplayName</key><string>Chartdesk</string>
  <key>CFBundleIdentifier</key><string>com.chartdesk.app</string>
  <key>CFBundleExecutable</key><string>Chartdesk</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.3</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.finance</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>ChartdeskRoot</key><string>$ROOT</string>
  <key>ChartdeskNode</key><string>$NODE</string>
  <key>ChartdeskPort</key><string>${PORT:-5180}</string>
</dict>
</plist>
PLIST
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || echo "   (ad-hoc signing skipped)"

DEST="/Applications/Chartdesk.app"
echo "==> Installing to $DEST ..."
pkill -f "/Chartdesk.app/Contents/MacOS/Chartdesk" 2>/dev/null || true
rm -rf "$DEST"
cp -R "$APP" "$DEST"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST" 2>/dev/null || true
echo "==> Installed. Open Chartdesk from Launchpad, Spotlight or /Applications."

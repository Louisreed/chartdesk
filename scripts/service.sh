#!/bin/bash
# Run Chartdesk in the background on macOS, starting at login and restarting if it stops.
#   scripts/service.sh install     start now and at every login
#   scripts/service.sh uninstall   stop and remove
#   scripts/service.sh status      is it running?
set -euo pipefail

LABEL="com.chartdesk.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/Chartdesk.log"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node || true)"

case "${1:-}" in
  install)
    [ -n "$NODE" ] || { echo "Node.js not found on PATH"; exit 1; }
    [ -f "$DIR/node_modules/tsx/dist/cli.mjs" ] || { echo "Run npm install first"; exit 1; }
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$DIR/node_modules/tsx/dist/cli.mjs</string>
    <string>server/index.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(dirname "$NODE"):/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "Chartdesk now runs in the background at http://localhost:${PORT:-5180}"
    echo "Log: $LOG"
    ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Chartdesk background service removed"
    ;;
  status)
    if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then echo "running (log: $LOG)"; else echo "not installed"; fi
    ;;
  *)
    echo "Usage: $0 install | uninstall | status"; exit 1
    ;;
esac

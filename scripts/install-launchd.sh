#!/bin/zsh
# Автозапуск на macOS: сервіс стартує при вході в систему і перезапускається при падінні.
# caffeinate -is не дає Mac заснути, поки працює сервіс (на живленні).
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
CF_DIR="$(dirname "$(command -v cloudflared || echo /opt/homebrew/bin/cloudflared)")"
LABEL="com.svitlo-watch"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

mkdir -p "$DIR/data"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string><string>-is</string>
    <string>$NODE</string>
    <string>--env-file=.env</string>
    <string>--no-warnings=ExperimentalWarning</string>
    <string>src/index.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$CF_DIR:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/data/out.log</string>
  <key>StandardErrorPath</key><string>$DIR/data/err.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Встановлено: $PLIST"
echo "Логи: tail -f $DIR/data/out.log $DIR/data/err.log"
echo "Зупинити: launchctl bootout gui/$(id -u)/$LABEL"

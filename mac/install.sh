#!/bin/bash
# Builds "Scalpel.app" into ~/Applications. Run again after moving this folder or changing main.swift.
set -e
cd "$(dirname "$0")"
APP="$HOME/Applications/Scalpel.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp Scalpel.icns "$APP/Contents/Resources/"
swiftc -O main.swift -o "$APP/Contents/MacOS/Scalpel.new" && mv "$APP/Contents/MacOS/Scalpel.new" "$APP/Contents/MacOS/Scalpel"
P="$APP/Contents/Info.plist"
HERE="$(cd ../app && pwd)"
case "$HERE" in "$HOME"/*) HERE="~${HERE#"$HOME"}" ;; esac # kept relative to the home folder, so renaming that does not break the app
PY=$(command -v python3)
rm -f "$P"
for kv in "CFBundleName=Scalpel" "CFBundleExecutable=Scalpel" "CFBundleIdentifier=local.scalpel" "CFBundlePackageType=APPL" "CFBundleIconFile=Scalpel" "ServerPath=$HERE/serve.py" "PythonPath=$PY"; do
  /usr/libexec/PlistBuddy -c "Add :${kv%%=*} string ${kv#*=}" "$P" >/dev/null
done
/usr/libexec/PlistBuddy -c "Add :NSHighResolutionCapable bool true" -c "Add :NSAppTransportSecurity dict" -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$P"
# signed last: without a signature macOS loses track of the folder permission, and a rebuilt app needs a fresh one
codesign --force --sign - "$APP"
tccutil reset SystemPolicyDocumentsFolder local.scalpel >/dev/null || true
echo "Installed $APP. Click OK when it asks for your Documents folder."

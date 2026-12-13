#!/bin/sh
# Copies this layout and its mod into the Herdr app's folder. Run it again after every edit or `git pull`: Herdr
# reloads what changes in its own folder, and doesn't see edits made through a symlink.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
[ -d "$app" ] || { echo "No Herdr app folder at $app: install and open Herdr first." >&2; exit 1; }
for p in "$app/layouts/kanbarn.json" "$app/mods/kanbarn"; do [ -L "$p" ] && rm "$p"; done
mkdir -p "$app/layouts" "$app/mods/kanbarn"
cp "$here/layouts/kanbarn.json" "$app/layouts/kanbarn.json"
cmp -s "$here/layouts/kanbarn.svg" "$app/layouts/kanbarn.svg" || cp "$here/layouts/kanbarn.svg" "$app/layouts/kanbarn.svg"
# Only the files that changed, so Herdr reloads once. .import.json and the type files are Herdr's, not ours.
if command -v rsync >/dev/null 2>&1; then
  rsync -a --checksum --exclude '.import.json' --exclude 'gpui-kit.d.ts' --exclude 'jsconfig.json' --exclude 'kanbarn.json' \
    "$here/mods/kanbarn/" "$app/mods/kanbarn/"
else
  for f in "$here"/mods/kanbarn/*; do
    case "$(basename "$f")" in gpui-kit.d.ts|jsconfig.json) continue ;; esac
    cmp -s "$f" "$app/mods/kanbarn/$(basename "$f")" || cp "$f" "$app/mods/kanbarn/"
  done
fi
# The board starts Kanbarn's local server (the PR reviewer, and the broker for sandboxes) from this checkout.
command -v node >/dev/null 2>&1 || { echo "Kanbarn's server needs Node.js 20 or later." >&2; exit 1; }
(cd "$here/server" && npm install --omit=dev --no-fund --no-audit --loglevel=error)
root=$(printf '%s' "$here" | sed 's/\\/\\\\/g; s/"/\\"/g')
new="{\"root\": \"$root\"}"
[ "$(cat "$app/mods/kanbarn/kanbarn.json" 2>/dev/null)" = "$new" ] || printf '%s\n' "$new" > "$app/mods/kanbarn/kanbarn.json"
echo "Installed into $app. Press Ctrl+Shift+L in Herdr until the Kanbarn board shows."

# Copies this layout and its mod into the Herdr app's folder (Windows). Run it again after every edit or `git pull`:
# Herdr reloads what changes in its own folder, and doesn't see edits made through a link.
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$app = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME ".config\herdr-app" }
if (-not (Test-Path $app)) { throw "No Herdr app folder at ${app}: install and open Herdr first, or set HERDR_APP_HOME." }
$mod = Join-Path $app "mods\kanbarn"
New-Item -ItemType Directory -Force -Path (Join-Path $app "layouts"), $mod | Out-Null
Copy-Item (Join-Path $here "layouts\kanbarn.json") (Join-Path $app "layouts\kanbarn.json") -Force
Copy-Item (Join-Path $here "layouts\kanbarn.svg") (Join-Path $app "layouts\kanbarn.svg") -Force
# Only the files that changed, so Herdr reloads once. The type files are Herdr's, not ours.
foreach ($f in Get-ChildItem (Join-Path $here "mods\kanbarn") -File) {
  if ($f.Name -in "gpui-kit.d.ts", "jsconfig.json", ".import.json") { continue }
  $dest = Join-Path $mod $f.Name
  if (-not (Test-Path $dest) -or (Get-FileHash $f.FullName).Hash -ne (Get-FileHash $dest).Hash) { Copy-Item $f.FullName $dest -Force }
}
# The board starts Kanbarn's local server (the PR reviewer, and the broker for sandboxes) from this checkout.
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Kanbarn's server needs Node.js 20 or later." }
Push-Location (Join-Path $here "server"); try { npm install --omit=dev --no-fund --no-audit --loglevel=error } finally { Pop-Location }
$json = (@{ root = ($here -replace '\\', '/') } | ConvertTo-Json -Compress)
$cfg = Join-Path $mod "kanbarn.json"
if (-not (Test-Path $cfg) -or (Get-Content $cfg -Raw).Trim() -ne $json) { Set-Content -Path $cfg -Value $json -NoNewline }
Write-Host "Installed into $app. Press Ctrl+Shift+L in Herdr until the Kanbarn board shows."

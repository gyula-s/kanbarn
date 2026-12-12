# Copies this layout and its mod into the Herdr app's folder (Windows). Run it again after every edit or `git pull`:
# Herdr reloads what changes in its own folder, and doesn't see edits made through a link.
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$app = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME ".config\herdr-app" }
if (-not (Test-Path $app)) { throw "No Herdr app folder at ${app}: install and open Herdr first, or set HERDR_APP_HOME." }
$mod = Join-Path $app "mods\kanbarn"
New-Item -ItemType Directory -Force -Path (Join-Path $app "layouts"), $mod | Out-Null
Copy-Item (Join-Path $here "layouts\kanbarn.json") (Join-Path $app "layouts\kanbarn.json") -Force
# Only the files that changed, so Herdr reloads once. The type files are Herdr's, not ours.
foreach ($f in Get-ChildItem (Join-Path $here "mods\kanbarn") -File) {
  if ($f.Name -in "gpui-kit.d.ts", "jsconfig.json", ".import.json") { continue }
  $dest = Join-Path $mod $f.Name
  if (-not (Test-Path $dest) -or (Get-FileHash $f.FullName).Hash -ne (Get-FileHash $dest).Hash) { Copy-Item $f.FullName $dest -Force }
}
Write-Host "Installed into $app. Press Ctrl+Shift+L in Herdr until the Kanbarn board shows."

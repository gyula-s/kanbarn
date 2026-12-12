# Parity with Overwatch

✅ done · 🟡 partly · ⬜ not yet · ➖ Herdr covers it

| Overwatch | Here |
|---|---|
| Board with your own lanes | ✅ lanes copied from Overwatch on first run; no editor for them yet |
| Card: name, status dot, Needs you (with the question) / Working · time | ✅ status from Herdr's agent report; the question read off the screen |
| Card: branch and PR chip | ✅ `gh pr list` per branch, at most once a minute; the chip opens the PR on GitHub |
| Card: uncommitted changes, ahead/behind | ⬜ |
| Click a card: terminal beside the board; click outside or Esc closes it | ✅ |
| Rename, Move to lane, Open in VS Code, end session | ✅ in the ⋯ / right-click menu |
| Drag cards between lanes | ⬜ Herdr mods have no drag and drop; Move to lane instead |
| New session: folder, name, Claude or Codex, lane | ✅ |
| Stop / Resume a conversation | ⬜ |
| Archive, Archived list, Delete with folder | ⬜ |
| Continue an existing conversation | ⬜ |
| Usage meters (Claude 5h/7d, ChatGPT) | ⬜ |
| Settings: lanes, new-session lane | ⬜ |
| Settings → Skills & tools (ow plugin, MCP, blocked tools) | ⬜ |
| PR reviewer | ⬜ planned as a local web page, opened from the PR chip |
| Reviews list (PRs waiting for you) | ⬜ |
| Terminal: selection, copy, paste, images, links | ➖ Herdr's native terminal |
| Phone access | ➖ Herdr's iOS/Android apps, over SSH/Tailscale |
| Sandboxed sessions | 🟡 prototype: a container from the Overwatch sandbox image, added as a herdr-core machine with `hc machine add --via 'docker exec -i <container> sh -c' --install`; its space's terminals run inside it. Starting it from New session, stopping it and removing it aren't built |
| Broker (sign-ins for sandboxes) | 🟡 standalone `broker/` (kanbarn-broker): Claude, ChatGPT, GitHub, AWS per sandbox key; clipboard dropped (Herdr copies pasted images to remote terminals itself). Not started from the board yet |
| Previews | ⬜ |
| Keep the machine awake | ⬜ |

## Layout options (Settings > Look, on the Overwatch layout)

Board columns (Spaces, the default, or Lanes), Appearance (Auto/Light/Dark, kept in settings.json's `appearance`),
Accent colour (buttons, the open card, the focused terminal's border), Cards (Full/Compact) and Session panel width.
By space, a column's ⋯ menu has New session here, Rename, Move left/right, Park (folds it into a Parked column) and
Close space. Sessions can't move between spaces: a Herdr tab belongs to its space. Lanes have no editor yet.

## New session from a GitHub repo

New session has a GitHub repo field (owner/name, any GitHub link, or pick from the repos your own `gh` login can
reach, cached 10 minutes). It clones into the folder itself, never a subfolder. Before cloning it checks the folder:
already a checkout of that repo → starts there, no clone; another checkout, or other files in it → refused, with a
folder that would work; inside another checkout, or a name unlike the repo's → Start asks again. Host only for now
(not sandboxes).

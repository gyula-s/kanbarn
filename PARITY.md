# Parity with Overwatch

✅ done · 🟡 partly · ⬜ not yet · ➖ Herdr covers it

| Overwatch | Here |
|---|---|
| Board with your own lanes | ✅ lanes copied from Overwatch on first run; add, rename, move and delete them on the board |
| Card: name, status dot, Needs you (with the question) / Working · time | ✅ status from Herdr's agent report; the question read off the screen |
| Card: branch and PR chip | ✅ `gh pr list` per branch, at most once a minute; buttons for the PR, Review, GitHub and VS Code |
| Card: uncommitted changes, ahead/behind | ⬜ |
| Click a card: terminal beside the board; click outside or Esc closes it | ✅ |
| Rename, Move to lane, Open in VS Code, end session | ✅ in the ⋯ / right-click menu |
| Drag cards between lanes | ✅ built from mouse events, with the order kept |
| New session: folder, name, Claude or Codex, lane | ✅ |
| Stop / Resume a conversation | ⬜ |
| Archive, Archived list, Delete with folder | ⬜ |
| Continue an existing conversation | ⬜ |
| Usage meters (Claude 5h/7d, ChatGPT) | ✅ in the title bar, with even pace and +N ahead; read by `kanbarn usage` every minute |
| Settings: lanes, new-session lane | ✅ on the board, from each lane's ⋯ |
| Settings → Skills & tools (ow plugin, MCP, blocked tools) | ⬜ |
| PR reviewer | ✅ the same page, served by Kanbarn's server behind a browser cookie; opened from a card's Review, or a PR link Cmd-clicked in a terminal (an option) |
| Reviews list (PRs waiting for you) | ✅ the Reviews button: waiting for you, your own open PRs, and a box for any PR link |
| Terminal: selection, copy, paste, images, links | ➖ Herdr's native terminal |
| Phone access | ➖ Herdr's iOS/Android apps, over SSH/Tailscale |
| Sandboxed sessions | 🟡 New session → In a sandbox: a container added as a herdr-core machine (`hc machine add --via 'docker exec -i <container> sh -c' --install`), removed by the board once its space is gone. No Stop/Resume yet |
| Broker (sign-ins for sandboxes) | ✅ part of Kanbarn's server, started by the board: Claude, ChatGPT, GitHub, AWS per sandbox key, with Sign in… in New session; clipboard dropped (Herdr copies pasted images to remote terminals itself) |
| Previews | ⬜ |
| Keep the machine awake | ⬜ |

## Layout options (Settings > Look, on the Kanbarn layout)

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

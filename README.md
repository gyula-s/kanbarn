# Kanbarn

A kanban board for your Claude Code and Codex sessions, as a [Herdr](https://herdr.dev) layout. Each session is a
card that shows what its agent is doing (working, needs you, finished), its branch and its pull request. You arrange
the cards in lanes of your own, like `Prepare → PR → Waiting for feedback → Done`. Click a card and its terminal
opens beside the board.

Herdr runs the terminals and draws the window, so this works on macOS, Linux and Windows, with no tmux and no WSL.
Sessions keep running when you close the window.

![Kanbarn](preview.png)

## What you need

- **[Herdr](https://herdr.dev)**, installed and opened once.
- **Claude Code** (`claude`) and/or the **Codex CLI** (`codex`), signed in as usual.
- **GitHub CLI** (`gh`), signed in, for the PR chips on cards and for starting a session from a GitHub repo.
  Optional: the board works without it.
- **Docker** and **Node.js 20+**, only for sandboxed sessions (see below).

## Install

**Ask Herdr's agent.** In a Claude session inside Herdr, say:

> Add the Herdr layout at github.com/gyula-s/kanbarn

It follows Herdr's own steps for a shared layout: reads the files, copies them in and switches to it.

**Or install it yourself:**

```sh
git clone https://github.com/gyula-s/kanbarn
cd kanbarn
./install.sh          # macOS and Linux
.\install.ps1         # Windows, in PowerShell
```

Then press **Ctrl+Shift+L** in Herdr until the Kanbarn board shows, or pick it in **Settings → Look**. Your own
layout stays as it was, and Ctrl+Shift+L switches back.

- **Update:** `git pull`, then run the installer again.
- **Remove:** delete `layouts/kanbarn.json` and `mods/kanbarn/` from Herdr's folder.
- **Herdr's folder** is `~/.config/herdr-app`, or `$HERDR_APP_HOME` when that's set. The installers copy into it
  rather than link: Herdr reloads what changes in its own folder, but doesn't see edits made through a link.

## Using it

- **New session** (top right): a name, a folder, the assistant (Claude or Codex) and the lane it starts in.
  - **GitHub repo** (optional): start typing to pick from the repos your `gh` login can reach, or paste any GitHub
    link. It's cloned into the folder itself, not a subfolder. If the folder is already a checkout of that repo,
    the session just starts there.
  - Before cloning it checks the folder. A folder that's a checkout of another repo, or already has files in it, is
    refused, with one that would work offered instead. Cloning inside another checkout, or into a folder whose name
    doesn't look like the repo's, asks you to confirm.
- **Cards:** click one to open its terminal beside the board; click the board or press Esc to close it. The session
  keeps running. **Full screen** in the open session's header hides the board until you leave it. Right-click a
  card, or use its **⋯**, to rename it, open its folder in VS Code, move it to another lane or end it.
- **On each card:** its branch, its folder (click to show it in Finder or your file manager), and buttons for its
  **PR** (number and state: green open, grey draft, purple merged, red closed), its branch on **GitHub**, and
  **VS Code**.
- **Drag cards** between lanes, or up and down within one. The order is kept.
- **Lanes:** **+ Add lane** at the end of the board. Double-click a lane's name to rename it. Its **⋯** moves it,
  adds a lane after it, makes it where new sessions start, or deletes it (its cards move to the lane before).
- **Needs you:** a card whose agent is waiting on you pulses, and shows the question on its screen.

### Options

In **Settings → Look**, while the board is shown:

- **Board columns:** *Lanes* (your own; the default) or *Spaces* (one column per Herdr space, that is per folder,
  each with a menu to rename, reorder, park or close it).
- **Cards:** *Full*, or *Compact* (just the name and status).
- **Session panel width:** *Drag* (keeps the width you drag it to), *Narrow* or *Wide*.

Light, dark and colours come from Herdr's own **Theme** settings.

### What the board runs

As you, on your machine: `gh` (to look up PRs, list your repos and clone), `git` (to read a folder's GitHub remote
and check a folder before cloning), `hc read` (to show what a waiting agent asks), `herdr-app do` (to start sessions), `code` (Open in VS Code)
and your system's open command for links. It reads no files outside Herdr's folder except
`~/.overwatch/settings.json`, once, to copy lanes from Overwatch if it's installed.

## Sandboxed sessions (preview)

A sandbox is a Docker container with only the session's project folder mounted, added to Herdr as a machine. Herdr
runs that session's terminals inside it, so its assistant can do what it likes there without reaching the rest of
your machine.

A sandbox still needs Claude, GitHub and maybe AWS. The **broker** (`broker/`, Node, no dependencies) provides them
without your own logins:
- **Its own sign-ins** to Claude, ChatGPT and GitHub, made in throwaway containers and kept in
  `~/.kanbarn/broker-home`.
- **Short-lived AWS credentials** for a profile you choose.
- **A key per sandbox:** each sandbox asks with its own key, and removing the sandbox revokes it.
- **Local only:** it listens on `127.0.0.1:7710`, and containers reach it through `host.docker.internal`.

```sh
cd broker
hc run --bg --keep --name kanbarn-broker -- node bin/kanbarn-broker.js serve   # keep it running under herdr-core
node bin/kanbarn-broker.js login claude      # once each: claude, github, codex
node bin/kanbarn-broker.js status
node bin/kanbarn-broker.js sandbox create --dir ~/code/project [--agent codex] [--aws-profile dev]
node bin/kanbarn-broker.js sandbox ls
node bin/kanbarn-broker.js sandbox rm <id>
```

The first `sandbox create` builds the image in `docker/`, which takes a few minutes. It prints the Herdr machine to
start a space on and the command for the assistant. It refuses to mount your home folder, a folder above it, or the
broker's own folder. The board can't start sandboxes yet.

## Coming from Overwatch

Kanbarn began as Overwatch, a browser dashboard built on tmux. [PARITY.md](PARITY.md)
tracks what Overwatch does that this doesn't yet.

The board copies your Overwatch lanes the first time it runs. To bring sessions over, stop them in Overwatch, then
write a list like `[{"name", "folder", "argv", "lane"}]` to `mods/kanbarn/.import.json` in Herdr's folder. The
board starts each one and empties the file. An `argv` of `["claude", "--resume", "<session id>"]` carries the
conversation over.

## License

[MIT](LICENSE)

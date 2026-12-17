# Kanbarn

A kanban board of agent sessions. Every Herdr tab with a terminal is a card, sorted into lanes the person names and
orders: each card shows its agent's status, the question it's waiting on, its branch and that branch's GitHub PR.
Clicking a card slides its terminal in beside the board; the board stays in view.

![Kanbarn](preview.png)

## What you see

- **Title bar** (46px, `chrome`, bottom border `border`, draggable): "Kanbarn" in 14px semibold, left of it room for
  the macOS traffic lights (88px left padding on macOS, 16 elsewhere). Then live counts: a 7px `blocked` dot with
  "N need(s) you" in `blocked`, and a spinner with "N working" in `muted`. On the right: usage meters, the health
  chip, **Routines**, **Sign-ins** and **Reviews** buttons, and a primary **New session** button (28px tall, `solid`
  fill, `solid_foreground` text, 7px radius).
- **Health chip** (28px, 7px radius, always there): "Checking…" in `dim` before the first reading, "✓ Healthy" in
  `muted` on `raised` with an `input` border, or "⚠ N to fix" with border and text in `blocked` (red `ansi1` when a
  check fails). Its tooltip lists the problems, or when it last checked. A click opens the Health dialog.
- **Usage meters**, one per window ("5h", "7d"; grouped under "Claude" and "ChatGPT" when both report), all 12px
  JetBrains Mono: the label in `dim`, a 64×4px bar (`border` track, fill `muted`), a 1×10px `foreground` tick at even
  pace for the time gone, the percent, "+N" when N points ahead of even pace, and the time to reset in `dim`. Amber
  (`blocked`) when ahead or at 70%+, red (`ansi1`) when 15+ ahead or at 90%+. The tooltip gives even pace and when
  you'd run out at this rate.
- **Board** (`canvas` background, scrolls sideways): lanes 300px wide with 1px `border` dividers. Each lane's header
  (22px): its name in 13px semibold, a count pill (`raised`, 11px `muted`), "new sessions" in 10.5px `dim` on the
  lane new sessions start in, and a **⋯** at the right. After the last lane, a 180px column with "+ Add lane" in
  12.5px `muted`.
- **Cards** (`surface`, 1px `border`, 10px radius, 12×10 padding, 7px between lines, 8px apart; a `blocked` border at
  60% when blocked; `accent` border when it's the open one):
  1. The program's glyph (14px), the name (13.5px semibold, truncated), how long it's been in its state (11px `dim`,
     `blocked` when it needs you) and a **⋯**.
  2. Pills, 19px tall, 11px: the state, "Needs you" in `blocked`, a spinner and "Working" in `working`, "Your turn" in
     `done`, or "Shell" in `dim` for a tab without an agent. "Needs you" and a "Your turn" not looked at yet are filled
     with `background` text; the rest are the color on a 14% tint of it. Beside it the PR, "#159 open", on an 11% tint of
     its state's color (open `#53cf91`, draft `#8a898e`, merged `#a690e8`, closed `#e0707f`; on a light `surface`
     `#1a7f37`, `#59636e`, `#8250df`, `#cf222e`; not looked up on main/master); clicking it opens the PR.
  3. Words, 12px, the whole text in the tooltip: the question in `foreground`, up to three lines; "Quiet for 6m, waiting
     for Bash" in `blocked`; or, once the agent has stopped, what it said last in `muted`, up to two lines, and "A command
     it started still runs" in `dim`. Compact cards leave out those last two, and 4 and 5.
  4. One line: a "⬢ machine" chip in `accent` on `raised` when the tab's space is on another machine ("⬢ sandbox" for a
     sandbox), the folder's name in 11px JetBrains Mono `muted` (its whole path in the tooltip; clicking it shows the
     folder in Finder, or opens it) and the branch in `dim` ("⎇ feat/x").
  5. Under a 1px `border` line, buttons: 22px tall, 11.5px `muted` text, no border, `raised` on hover, always visible,
     wrapping. Pressed, and for 0.15s after a click, a button is tinted 19% with `foreground` (the PR pill more strongly with
     its own color). Every other button changes while pressed. With a PR, "Review" opens it in Kanbarn's reviewer; "GitHub ↗" (the branch's page on GitHub, from the
     folder's `origin` remote) and "VS Code" (this machine only). These and the PR are each hidden by the project's
     `card: github|pr|review|vscode`, or else by its *… button on cards* option; the card's ⋯ menu always has them.
- **Side panel** (hidden until a card opens; 900px, 420–1600, `background`): a 44px header with the session's name,
  its folder, "Keeps running when closed", **⚙ Project**, **Open in VS Code**, **Full screen** (hides the board and gives the panel
  its width; **Exit full screen** puts the dragged width back) and **✕**; below it the tab's panes with 6px gaps,
  6px radius, 1px `border` and a 1px `accent` focus border.
- **Popups**: a card menu, a lane menu, the New session dialog (520px wide), and the Project settings (620px), Sign-ins
  (640px), Routines and Health dialogs (680px), all in `popover`.
- **A card's project buttons**, after VS Code, from its repo's `.kanbarn.yml`: "▶ Start" (or a `working` dot and "Stop",
  or "Starting…"), "Server failed (1)" in `ansi1` after a crash, then up to three links ("Web ↗", `dim` while they can't
  open) and "+N". Then up to three of its commands and "+N": a mono mark (">_" `muted`, "●" `working`, "✓" `done`, "✗" `ansi1`), the
  name, and how long it has run ("12m") or "failed". A mistake in the file is an 11px `ansi1` line under the card's words, with its line number.
- **A card's routine**: under the card's words, 11px, truncated: "⏱ <name> · next <when>" in `muted` ("14:00",
  "tomorrow 07:00", "Mon 07:00"), "Routine waiting · <why>" in `blocked`, "Routine paused · <name>", or in `ansi1`
  "Routine broken" or when its last run failed; "+N" when the card has more than one. The tooltip has its schedule
  in words and its last run.

## How it behaves

- **Status**: working shows a spinner and how long; blocked reads the question from the agent's screen; done and idle are
  both "Your turn", filled until looked at and tinted after, until the agent works again. With *Your turn* hidden, done
  is "Finished" and idle has no pill.
- **Folder**: a card shows where its Claude is now, with that folder's branch and buttons; the tooltip has where it was
  started. Codex, sandboxes and other programs show the terminal's own folder. An open dialog stays on the folder it was opened for.
- **Open and close**: clicking a card selects its space and tab, shows the side panel and focuses its lead pane (the
  agent's terminal, else the first). Clicking the board outside a card, Esc, or ✕ hides the panel. Nothing stops.
- **Drag**: press on a card and move more than 6px to lift it (opacity 0.45). The lane under the pointer fills with
  `hover`; the card under the pointer gets a 2px `accent` top border where the card will land. Releasing in a lane
  places the card above that card, or at the lane's end. A drag never counts as a click.
- **Card menu** (right-click or ⋯): Open, Rename… (Herdr's `prompt` mod running `tab.rename`), Open in VS Code,
  "Add a routine…" (or "Edit routine…" when it has one: the Routines dialog opened on this card's form), Project settings…, each of the project's commands (up to eight), Move to
  <each other lane>, End session… (a second click confirms, after saying what becomes of a command that runs; `tab.close` with `confirmed`).
- **Lane menu** (⋯): Rename… (the name becomes an input in the header: Enter or clicking away saves, Esc cancels;
  double-clicking the name does the same), Move left/right, Add a lane after this, Start new sessions here, Delete
  lane… (second click confirms and says where its cards go: the lane before, or after for the first).
- **New session**: Name, GitHub repo, Folder (with Browse…), Assistant (Claude or ChatGPT (Codex), both always offered;
  one not installed here gets a note and **Run in a sandbox**, and Start refuses it on this computer),
  Lane. The repo field lists the repos the person's `gh` login can reach as they type (name, "yours" or the owner,
  "private"), accepts owner/name or any GitHub link, and a link pasted into Folder moves to it. With a repo, the
  folder is checked as it's typed and again on Start:
  - already a checkout of that repo: starts there, no clone;
  - a checkout of another repo, or a folder with anything in it: refused, with "Use <folder> instead?";
  - inside another checkout, or a folder whose name doesn't contain the repo's (or vice versa): Start becomes
    "Start anyway";
  - a repo the login can't see: refused.
  Then `gh repo clone <repo> <folder>`: into the folder itself, never a subfolder. The session starts as a new tab
  in the space that already has that folder, else a new space, and lands in the chosen lane.
  *Where it runs*: On this computer, or In a sandbox, which explains what a sandbox is and lists the broker's sign-ins
  for the chosen assistant and GitHub, read-only (a dot and the account; `signins.js` without buttons), with a
  `blocked` note and **Go to Sign-ins** (closes this dialog, opens that one) when one is missing, plus None or one of
  your AWS profiles. Start refuses until the assistant is signed in, and without GitHub turns into "Start without
  GitHub" for a second press. It runs `kanbarn sandbox create`, then `space.new` on its machine (retried while the
  window hasn't heard of the new machine yet).
- **Sign-ins** (title bar) opens a 640px dialog: a row each for Claude, ChatGPT (Codex) and GitHub with a status dot
  (`done`, `blocked`, `working` while signing in), the account or "Not signed in", and Sign in / Sign in again / Sign
  out (second click confirms). Signing in runs in the server (`kanbarn signin <kind> start`), and the page opens in
  the browser as soon as the server has its link. GitHub and ChatGPT then show their code in 16px mono; Claude shows
  an input for the code its page gives back. The panel reads `kanbarn signins` every 1.5s while one is under way,
  every 15s otherwise, and only while it's on screen.
- **New session's Routine (optional)**: *None* or *Run something on a schedule*, which shows a mono input for what
  to type and the schedule fields; after Start the routine is saved for the new tab (`kanbarn routines add`).
- **Routines** (title bar) opens the dialog: a sentence on what a routine does, then a 460px scrolling list. Each row
  (`surface`, 8px radius) has a dot (`done`; `ansi1` broken or last failed; `blocked` waiting, skipped or missed;
  `dim` paused), the name, and small Run now / Pause or Resume / Edit / Delete (second click confirms) buttons; then
  "<schedule in words> · in <card> · next <when>" (or "in <card>, which has ended"), the prompt's first line in
  mono, and the error, the wait, or the last run. **Add routine** and **Done** at the foot. The form: Name, What to
  type (mono), the card it runs in (a chip per card with an assistant), When (preset chips that fill a mono cron
  input, read back below it in words with the next three times, or the problem in `ansi1`), Options (*Clear the
  conversation first* / *Keep the conversation*, *Active* / *Paused*), Cancel and Save. Esc in the form goes back to
  the list (or closes, when it was opened from a card).
- **Project settings** opens for the card's checkout: the file, its branch and "not committed yet" in mono `dim`; a
  `surface` box for the dev server with a switch, **Edit**, the command, Start or Stop, its links, and its last 12 lines
  of output; a box *Commands* with **Add**, and per command its state and time, **Edit**, **Run** (*Allow and run*, *Run again*) or **Stop** (**Force stop** after a minute), and its last output; a box *Buttons on cards*, with *Default (shown)* / *Show* / *Hide* for each of GitHub, PR, Review and VS Code; then **Set up with Claude** (or Codex; a new session beside the card, on a prompt that describes the file), **Open
  file** and **Done**. A command not allowed yet is in a `blocked` border with **Allow and start**; a card's Start opens
  the dialog then. With the repo's server running in another checkout, a card's Start asks for a second press ("Stop it
  in <card>, start here"). **Edit** is a form: the command, and a name and address per link; a command's has its name, the command, what to ask before it runs, and *Also in sandboxes*. A command with `confirm` asks in a 440px dialog (Cancel, **Run it**) on every press. Ending a checkout's last
  session stops its dev server.
- **Health** opens a dialog of checks grouped Kanbarn, Herdr, Tools, Sandboxes, Routines: a mark (✓ `done`, ! `blocked`,
  ✗ `ansi1`, – `dim`), the title and detail, and under a problem its advice in `muted` text and the command that fixes
  it in mono with a **Copy** button (a check's `fix` is only ever a command to paste; words go in its `hint`), and
  **Fix** where the check names a `repair`; **Fix all** (with two or more of those), **Check again** and **Done**. A
  failed fix says why under its check (or above the list, with **Try again**, when every check passes). The *Kanbarn
  updates* check compares the checkout with `origin`'s main branch, lists up to five new commit subjects (`news`), and its
  button reads **Update**: fast-forward, install, and restart the server if its code changed. On another branch it's only
  a – line. When that's the only thing to do, the chip reads "↑ Update" in `accent`. **Fix** runs `kanbarn fix update|install|server --bg`, a process of its own (installing
  reloads the board) that reports in `~/.kanbarn/fix.json`. The server check compares the running server's code fingerprint (`/api/health`) with the
  files now, by content, so an edit warns and switching branches and back doesn't.
- **Sandboxes end with their space**: End session on a sandbox's last tab closes its space; every minute the board
  removes sandboxes (`kanbarn sandbox rm`) whose machine is connected but has no space, once they're 5 minutes old.
- **Server**: the board starts it when it opens (routines run there, and keep running with the window closed), and
  Review, Reviews, Sign-ins and Health start it again if it has stopped.
- **Reviewer**: Review, Reviews and a Cmd-clicked PR link (`link.js`, when the *PR links from terminals* option is
  *Kanbarn reviewer*) start the server if needed (`hc run --bg --keep --name kanbarn-server`) and open
  `http://127.0.0.1:7710/...?token=<~/.kanbarn/web-token>`; the server swaps the token for a cookie.
- **Options** (Settings → Look): Cards *Full*/*Compact*, GitHub, PR, Review and VS Code button on cards *Show*/*Hide* each, Session panel width *Drag*/*Narrow* (700px)/*Wide*
  (1250px), PR links from terminals *GitHub*/*Kanbarn reviewer*.

## Built from

- **Layout** `layouts/kanbarn.json`: root column (`preview: layouts/kanbarn.svg`, the 144×92 picture Settings shows; `titlebar: none`, `traffic_lights: [14, 15]`,
  `theme: {light: paper, dark: graphite}`, `ui_font: Geist`, `movable: false`, the `options` above) holding
  block `top` (46px, `window_drag`) and row `body`. `body` holds block `board` (`canvas`) and column `side` (hidden,
  900px), which holds block `panel` (44px) and block `work` (`{tab: "active", pane: {...}}`).
- **One mod**, `mods/kanbarn` (`mod.json`: `place: none` and a `link_handlers` rule for GitHub PR links), drawing
  every part from `props().part`: `top`, `board`, `panel` in the layout; `menu`, `lane` as popups; `new`, `signins`,
  `routines`, `health`, `project` and `project-run` (a command's question) as dialogs. `repos.js` holds the GitHub repo listing and folder checks, `local.js` starts and calls Kanbarn's server, `signins.js` is the sign-ins panel,
  `routines.js` the Routines dialog, schedule fields and card line, `doctor.js` the health chip and dialog, `project.js` the project buttons and dialog,
  `scroll.js` a list that scrolls past a maximum height, `link.js` handles PR links, `spinner.svg` is the spinner. The installer writes `kanbarn.json` (`{root}`: the
  checkout) beside them.
- **Server** `server/` (Node, Express): the reviewer pages and API behind a cookie, `/broker/*` behind per-sandbox
  keys, `/api/health`, the routines' scheduler (a pass every 20s), and the `kanbarn` command (`serve`, `url`,
  `usage`, `status`, `login`, `signin(s)`, `sandbox create|ls|router|rm`, `agents|folders <terminal>...`, `doctor [--quick]`, `fix update|install|server|status`,
  `routines ls|add|edit|rm|run|when`, `project show|cards|look|start|stop|output|turn|set-run|set-card|run|halt|watched|set-action|rm-action`). `project-file.js` reads and
  edits `.kanbarn.yml` (the `yaml` package gives positions; edits replace only that text), and `project.js` keeps the
  allowed commands and runs dev servers as `hc` terminals named `kbdev-<hash of machine and root>`, and the other commands as `kbact-<hash of machine, root and name>`. In `~/.kanbarn`, `approvals/` has a file for each allowed
  command, `servers/` what each dev server was started for (`{repo, root, git}`), `actions/` what each other command's terminal is (`{machine, root, name, command, at, stopping}`), and `sandbox-folders` a line for every folder a sandbox ever had (`{dir, ino}`). Routines are files in `~/.kanbarn/routines`, with `.state.json` and
  `.runs.jsonl` beside them.
- **State** in `shared()`: `kanbarn.lanes` `[{id, name}]`, `kanbarn.newLane`, `kanbarn.cards` (tab → lane),
  `kanbarn.order` (tab ids top to bottom), `kanbarn.open`, `kanbarn.editLane`,
  `kanbarn.lastFolder`, `kanbarn.full` (`{px}` while full screen), `kanbarn.repos` (`{at, login, list}`, 10 minutes),
  `kanbarn.notes` (terminal → `{msg, shell}`, what `kanbarn agents` said), `kanbarn.routines` (the routine list the board reads), `kanbarn.health` (`{checks, at}`), `kanbarn.projects` (`"machine|folder"` → what `project cards` said), `kanbarn.projectWork` (what cards and dialogs ask for: the title bar does it, one thing at a time in each checkout), `kanbarn.projectBusy` (`"machine|root"` → what's under way there), `kanbarn.projectHeard` (job → its error or null, until its dialog has read it), `kanbarn.projectDone` (a count of jobs done; a read that began before the last one is dropped), `kanbarn.projectWatched` (terminal → `{name, project}` of each command whose end the title bar has still to tell), `kanbarn.folders` (terminal → `{from, cwd, branch}` of each Claude that left the folder it was started in), `kanbarn.projectOpened` (`{cwd, machine}` a project dialog was opened for last), `kanbarn.fix` (`{state, what, names, error}`).
- **herdr**: `spaces`, `agents`, `panes`, `layout`, `layoutOptions`, `theme`, `shared`/`setShared`, `run`
  (`space.select`, `tab.select`, `layout.show`/`hide`, `pane.focus`, `tab.close`, `space.close`),
  `openOverlay`/`closeOverlay`, `exec`, `knownAgents`, `pickFolder`, `setAgentOrder`, `notify`,
  `readTextFile`/`writeTextFile`, `window`, `home`, `appHome`, `checking`.
- **Programs**: `gh pr list --head <branch> --state all` per card (at most once a minute; 200 kept), `gh api
  user/repos` (paginated), `gh repo view`, `gh repo clone`, `git rev-parse`/`remote get-url`, `ls -A` (`dir /b` on
  Windows), `hc read <terminal>` for blocked agents, `node server/bin/kanbarn.js usage --json` every minute (it reads the endpoints at most every 5 minutes, 10 after a 429, keeping the answer in `~/.kanbarn/usage.json`),
  `hc machine ls` and `kanbarn sandbox ls` every minute, `kanbarn routines --json` every 30s from the board (every 2
  minutes while there are none), `kanbarn agents` every 10s (`hc get` per agent for what it said last; for a Claude on this computer also the last `cwd` in its session's log and its `status` under `~/.claude`), `kanbarn project cards` every 10s (for its own card, and `project look`, every 3s while Project settings is open), which run `hc ls --all --json`, `hc run|read|kill|rm` for dev servers and commands (`hc keys <t> ctrl+c` to stop a command, `hc get` for when it ended; `kanbarn project watched` every 5s while one runs), and `git config --get remote.origin.url` and `git cat-file` (with fetching off) in the checkout, `code` (then `open -t`, `xdg-open` or `explorer`) for Open file, `kanbarn doctor --json` 4s after the title bar opens and then `--quick` every 10
  minutes (in full every hour), `git fetch origin main` in Kanbarn's checkout with each full check, `kanbarn fix status` every second while a fix runs, `kanbarn routines when` as a schedule is typed, `herdr-app do space.new|tab.new`, `git remote get-url origin` per folder (every 5 minutes; 200 kept), `code -n`, `open`/`xdg-open`/`rundll32 url.dll`
  for links and `open`/`xdg-open`/`explorer` for folders.

## Watch out

- A Herdr mod has no drag-and-drop for elements: build it from `on_mouse_down` on the card, `on_mouse_move` on lanes
  and cards, `on_mouse_up` on the lane, and `on_window_mouse_move` on the board to cancel when the button is no
  longer held (`pressed_button`). Swallow the click after a drag.
- `herdr-app do <mod>.<command>` didn't reach the mod here; the import of `.import.json` is polled on the board's
  5-second tick instead, claimed with `writeTextFile(file, "[]\n", text)` before anything starts.
- `tab.new`/`space.new` return before `spaces()` lists the new space: remember spaces made earlier in a batch.
- Herdr doesn't see edits made through a symlinked mod folder; copy the files in.
- Shared state cuts an object's key off at a NUL character, so don't join its keys with one.
- An interactive shell (`-i`) for a background command can stop at a question, such as oh-my-zsh's update offer.
- Layout options can't change the theme; leave light, dark and accent to Herdr's own Theme settings.
- Sessions in the same folder share a Herdr space (a new tab there); lanes are the board's own, in shared state.
- The repo checks run on this machine only, not on a sandbox machine.
- Herdr ends everything a dialog or menu started when it closes, also what was spawned without an owner. What has to
  finish (starting a dev server, saving) goes through `kanbarn.projectWork`, which the title bar does.
- `hc kill` is a hangup and, a second later, a kill. A program that has to clean up gets Ctrl+C (`hc keys`) instead, once.
- `overflow_y_scrollbar()` with a `max_h` cuts the rest off and doesn't scroll. Use `overflow_y_scroll()` with a
  `Scrollbar.vertical(<same id>)` over it (`scroll.js`).
- Mods have no `setTimeout` or `fetch`: wait on the server with `hc wait --output`, and talk to it through the
  `kanbarn` command. A wait only sees output printed after it starts, so read the screen first.

## Done when

- Every tab with a terminal shows as a card in a lane; a new tab lands in the "new sessions" lane.
- A blocked agent's card has a red border and shows its question; a working one counts up its time.
- Clicking a card shows its terminal beside the board with the keyboard in it; Esc hides it and the agent keeps going.
- Dragging a card to another lane, and within one, keeps its place after Herdr restarts.
- Adding, renaming, reordering and deleting lanes works, and a deleted lane's cards move to its neighbour.
- A card on a branch with a PR shows its chip in the PR's state, and clicking it opens the PR.
- New session with `owner/repo` and a new folder clones into that folder (no subfolder) and starts the agent there;
  a folder with other files is refused.
- A routine on a card, due in a minute, types /clear then its prompt into the card's idle agent, and the card's line
  moves to its next run; with the agent working, it waits and the card says so.
- In a repo whose `.kanbarn.yml` has a command, Start shows the command first, then runs it; Web opens it, Stop frees its
  port, and a second checkout's Start doesn't ask to allow it again (one a sandbox was given does).
- The health chip reads "✓ Healthy", and turns into "⚠ 1 to fix" with `kanbarn-server` killed until it's back; **Fix** there
  starts it again, and after an edit to a mod file **Fix** installs it.
- Review on a card with a PR opens the reviewer in the browser, signed in, with the token gone from the address; the
  same address in a browser without the cookie gets 401.
- The usage meters match Claude Code's own `/usage`.
- New session In a sandbox starts the agent inside a container that sees only that folder; ending its last session
  removes the container within a few minutes.
- `herdr-app check mods/kanbarn` passes for every part.

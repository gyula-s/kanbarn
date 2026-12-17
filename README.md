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
- **Node.js 20+**, for Kanbarn's small local server: the PR reviewer, the usage meters and the broker for sandboxes.
- **Docker**, only for sandboxed sessions (see below).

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

- **Update:** press **↑ Update** in the title bar when it shows, or `git pull` and run the installer again.
- **Remove:** delete `layouts/kanbarn.json`, `layouts/kanbarn.svg` and `mods/kanbarn/` from Herdr's folder, stop the server with
  `hc kill kanbarn-server`, stop any dev server or command still running from its card (or `hc kill` each `kbdev-…` and `kbact-…` in `hc ls`), and delete `~/.kanbarn` (sandbox records, the broker's sign-ins, your routines and the
  commands you've allowed). If you used sandboxes, also remove the router and its network:
  `docker rm -f kanbarn-router` and `docker network rm kanbarn-sandboxes`.
- **Herdr's folder** is `~/.config/herdr-app`, or `$HERDR_APP_HOME` when that's set. The installers copy into it
  rather than link: Herdr reloads what changes in its own folder, but doesn't see edits made through a link.
- The installers also run `npm install` in `server/`, and write `mods/kanbarn/kanbarn.json` with where this checkout
  is, so the board can start the server from it. Keep the checkout where it is, or install again after moving it.

## Your first five minutes

1. **Check the title bar.** It should say **✓ Healthy**. If it says **⚠ N to fix**, click it: each problem comes with its
   fix. You can skip what you won't use, such as Docker when you don't want sandboxes.
2. **Start a session.** Press **New session**, give it a name and a folder, and pick Claude or ChatGPT (Codex). Its card
   appears in the first lane. Click the card to open its terminal, and the board to close it again.
3. **Make the lanes yours.** Double-click a lane's name to rename it, press **+ Add lane** for another, and drag cards
   along as the work moves. A card that needs you turns red and shows the question.
4. **Give a project its buttons.** On a card's **⋯**, pick **Project settings…**, then **Set up with Claude**. It
   writes a `.kanbarn.yml` that gives the project's cards a Start button, links and buttons for its commands: [Project settings](#project-settings).

When you want more:

- **The same prompt every morning:** give a card a [routine](#routines).
- **An assistant that can't touch the rest of your computer:** start the session in a
  [sandbox](#sandboxed-sessions-preview).
- **Reviewing pull requests:** press **Reviews**, or **Review** on a card: [The PR reviewer](#the-pr-reviewer).

## Using it

- **New session** (top right): a name, a folder, the assistant and the lane it starts in.
  - **Assistant:** *Claude*, or *ChatGPT (Codex)* for OpenAI's Codex CLI. On this computer it needs that CLI
    installed and signed in (`npm install -g @openai/codex`, then `codex login`); a sandbox has both built in and
    signs in through the broker.
  - **GitHub repo** (optional): start typing to pick from the repos your `gh` login can reach, or paste any GitHub
    link. It's cloned into the folder itself, not a subfolder. If the folder is already a checkout of that repo,
    the session just starts there.
  - Before cloning it checks the folder. A folder that's a checkout of another repo, or already has files in it, is
    refused, with one that would work offered instead. Cloning inside another checkout, or into a folder whose name
    doesn't look like the repo's, asks you to confirm.
- **Cards:** click one to open its terminal beside the board; click the board or press Esc to close it. The session
  keeps running. **Full screen** in the open session's header hides the board until you leave it. Right-click a
  card, or use its **⋯**, to rename it, open its folder in VS Code, move it to another lane or end it.
- **On each card:** what its agent is up to and for how long, and beside that its **PR** (number and state: green open,
  grey draft, purple merged, red closed; click to open it). Below, its folder (hover for the whole path, click to show
  it in Finder or your file manager) and branch, and buttons for **Review** (the PR in Kanbarn's reviewer), its branch
  on **GitHub**, and **VS Code**.
- **Health** (top right): **✓ Healthy**, or how many things to fix, or **↑ Update**; see [Health](#health).
- **Sign-ins** (top right): the accounts sandboxes use, apart from your own logins. A session gets a sandbox with
  **In a sandbox** in New session; see [Sandboxed sessions](#sandboxed-sessions-preview).
- **Usage** (top right): your Claude plan's 5-hour and 7-day windows, and ChatGPT's when Codex is signed in, read
  every 5 minutes (the endpoints refuse frequent reads). The tick
  is even pace for the time gone; *+N* means you're N points ahead of it. Amber when ahead or past 70%, red when far
  ahead or past 90%. Hover for when you'd run out at this rate.
- **Routines** (top right): commands typed into a card's session on a schedule; see [Routines](#routines).
- **Reviews** (top right): PRs waiting for your review and your own open ones, in the reviewer.
- **Project settings** (**⚙ Project** on an open session, or a card's **⋯**): a Start button for the project's dev
  server, links to what it serves, and buttons for its other commands; see [Project settings](#project-settings).
- **Drag cards** between lanes, or up and down within one. The order is kept.
- **Lanes:** **+ Add lane** at the end of the board. Double-click a lane's name to rename it. Its **⋯** moves it,
  adds a lane after it, makes it where new sessions start, or deletes it (its cards move to the lane before).
- **Needs you:** a card whose agent is waiting on you has a red border, and shows the question on its screen and for how long.
- **Your turn:** an agent that has stopped waits for its next instruction, and its card says for how long. Looking at it
  doesn't clear that, it only turns the solid label pale; giving it more to do does. The title bar counts these. The card
  also has what the agent said last of its work, if it tells Herdr, and says so when a command that Claude started still
  runs, such as a dev server (not for Codex or sandboxes yet).
- **Gone quiet:** when a working Claude has written nothing to its session's log for 5 minutes, its card says so, with
  the tool it's waiting for, and you get a notification. It may be stuck, or running something long. Not for Codex or
  sandboxes yet.

### Options

In **Settings → Look**, while the board is shown:

- **Cards:** *Full*, or *Compact* (just the name, status and PR, and the question when it needs you).
- **GitHub, PR, Review and VS Code button on cards:** *Show* (the default) or *Hide* each, for every project that
  doesn't say itself in its [Project settings](#project-settings). Without PR, cards don't show a PR's status.
- **Your turn and Gone quiet on cards:** *Show* (the default) or *Hide* each, for every project that doesn't say itself.
  Without *Your turn*, a card says *Finished* until you look at it, and the title bar doesn't count it. Without
  *Gone quiet*, there's no notification either.
- **Session panel width:** *Drag* (keeps the width you drag it to), *Narrow* or *Wide*.
- **PR links from terminals:** where a GitHub PR link opens when you Cmd-click (Ctrl-click) it in a terminal:
  *GitHub* (the default) or *Kanbarn reviewer*.

Light, dark and colours come from Herdr's own **Theme** settings.

### What the board runs

As you, on your machine: `gh` (to look up PRs, list your repos and clone), `git` (to read a folder's GitHub remote,
check a folder before cloning, and tell which repo a project's settings and dev servers belong to), `hc read` (to show what a waiting agent asks), `herdr-app do` (to start sessions), `code` (Open in VS Code),
your system's open command for links, and `node server/bin/kanbarn.js` from this checkout (the server, usage, sandboxes, projects).
That last one reads the `.kanbarn.yml` at the root of each card's checkout, and once you've allowed a project's command
and pressed its button, runs it under `hc`: [Project settings](#project-settings). Health runs each tool it checks
(`claude --version` and the like) and, every hour, `git fetch` in Kanbarn's own checkout to look for an update. Only when you press
them, **Update** runs `git pull --ff-only` and the installer there, and **Fix** the installer or a restart of Kanbarn's server:
[Health](#health). The board itself reads no files outside
Herdr's folder except `~/.kanbarn/web-token`, to open the reviewer signed in.

## The PR reviewer

A full review page in your browser: the diff with syntax highlighting, comment threads,
suggestions, a pending review you submit as Comment, Approve or Request changes, checks and their logs, labels,
reviewers, merge, and **Ask** on any line, which streams Claude's answer about that code.

- **Open it** with a card's **Review**, the **Reviews** button, or by Cmd-clicking a PR link in a terminal (with the
  *PR links from terminals* option set to *Kanbarn reviewer*).
- **It acts as you.** It uses your own `gh` login, so what you do there happens on GitHub under your name. **Ask**
  runs your own `claude` with no tools: it reads the diff and answers, nothing else.
- **Only your browser gets in.** It's served by Kanbarn's server on `127.0.0.1:7710`. The board opens it with a
  one-time sign-in link that becomes a cookie, and every page and API call needs that cookie. If a page says to
  open it from the board, do that (or run `node server/bin/kanbarn.js url`).

## Kanbarn's server

One small Node process, `server/`, which the board starts under herdr-core the first time it's needed (Reviews,
Review, usage or a sandbox). It shows up as the `kanbarn-server` terminal (`hc read kanbarn-server`) and keeps running
when Herdr closes. It listens only on `127.0.0.1:7710` and has two sides, each with its own lock:

- **The reviewer**, for your browser, behind the cookie above.
- **The broker**, for sandboxes, at `/broker/*`, where each sandbox asks with its own key.

From `server/`, `node bin/kanbarn.js` with no arguments lists its commands.

## Routines

A routine types a command or prompt into a card's session on a schedule, as you would: `/clear` first (`/new` for
Codex), then the routine, such as `/school-briefing` or "Check the job boards for new roles". Use it for a session you
keep for one job, like a daily briefing or a job search.

- **Adding one:** **Add a routine…** on a card's menu, **Routines** in the title bar, or **Routine** in New session for
  the card you're starting. Pick a preset schedule or type a cron line (`minute hour day month weekday`, such as
  `30 8 * * 1-5` for weekdays at 08:30); the dialog reads it back in words, with the next three times.
- **On the card:** a line with the routine's name and next run, amber while it waits, red when it's broken or its
  last run failed. **Routines** lists each one with its last runs, **Run now**, **Pause**, **Edit** and **Delete**.
- **When it's due:** Kanbarn's server runs it, so it runs while the Herdr window is closed too. A session that's
  working or waiting on you gets half an hour to come free, then that run is skipped, and so is one the computer
  slept through. A time that passes while the
  server isn't running is recorded as missed, not caught up. **Keep the conversation** skips the `/clear`.
- **Sandboxes:** a routine runs in whatever its card runs in, so a sandboxed card's routine stays in its sandbox.
- **Files:** each routine is a Markdown file in `~/.kanbarn/routines`, its settings on top and the prompt below, so you
  can edit it by hand. Whatever is in there gets typed into a session as if you had typed it, so keep that folder
  yours: don't have an agent write routines from content it read elsewhere. A routine can't start with `!` (Claude
  Code would run it as a shell command) or contain control characters. `node bin/kanbarn.js routines` in `server/` lists them; `routines run <name>`
  runs one now.

```markdown
---
name: School briefing
when: 0 7-20/2 * * *
card: tbc1f9850fa94f7f83381ac9eed7281301
---
/school-briefing
```

## Project settings

A repo can say what its cards do, in a `.kanbarn.yml` at its root. Open it with **⚙ Project** on an open session, or
**Project settings…** on a card's **⋯**. **Set up with Claude** (or Codex, on a Codex card or where only
that is installed) starts a session that reads the repo and fills the file
in; **Fill it in myself** gives you a form. It has three sections, all optional:

```yaml
# The dev server: gives the card Start and Stop, and a button for each link.
run:
  command: npm run dev
  links:
    Web: http://localhost:5173
    Admin: http://localhost:8001

# Commands: a button each, for one that finishes by itself.
actions:
  Run tests:
    command: npm test
  Release:
    command: npm run release
    confirm: Uploads it to the store   # asks this first, every time
    sandbox: false                     # only on this computer

# What this project's cards show.
card:
  vscode: false
```

- **On the card:** **▶ Start**, **Stop** while it runs, and the first three links (the rest are in the dialog). Links on
  localhost light up while the server runs. If it stops by itself the card says so, and the dialog has its last output.
- **Commands:** the card has a button for the first three (**+N** has the rest, and so does its **⋯**), which shows whether
  it's running, done or failed. Press it to run the command, beside the dev server if that's on. While it runs, a press
  shows its output instead, so it never runs twice in one checkout. See [Commands](#commands).
- **The switch** adds `enabled: false`, which hides the section and keeps its settings. Kanbarn changes only the
  setting you touched, so your comments and layout stay (a setting you remove takes the comment on its own line with
  it); what it can't change safely it asks you to change by hand.
- **Buttons on cards:** `github`, `pr`, `review` and `vscode` each show (`true`) or hide (`false`) that button on this
  project's cards. One left out (**Default** in the dialog) follows **Settings → Look**, which is for every project.
  What you hide is still in a card's **⋯**.
- **What the agent is up to:** `your_turn` and `quiet` under `card:` work the same way, for *Your turn* and *Gone quiet*.
- **Every checkout:** the file is part of the repo, so commit it, and each checkout has it once it pulls. Cards read
  it again every 10 seconds.
- **Allowing a command:** a repo's file can name any command, so nothing runs until you've seen that command and pressed
  **Allow and start**, and again when it changes. Kanbarn doesn't check the scripts a command calls. Usually once covers
  every checkout of the repo; [the exact rules](#what-allowing-a-command-covers) are below.
- **The command** runs at the repo's root, in your login shell (`cmd` on Windows, `bash` in a sandbox), and has to keep
  running: one that starts something in the background and returns shows as ended. What's set up only for interactive
  shells (nvm in `.zshrc`, say) isn't there, so load it in the command.
- **One at a time:** if another checkout of the repo already runs its server on this computer, Start offers to stop
  that one first, since both would want the same port.
- **In a sandbox** it runs in the sandbox, and localhost links open at the sandbox's own address (`http://` only; bind
  to 0.0.0.0).
- **It keeps running** with the window closed, and stops when you end the checkout's last session from its card.

In a terminal: `node bin/kanbarn.js project` in `server/`, with `--dir <folder>`.

### Commands

Each one under `actions:` has a name, which is its button, and:

- **`command`:** runs at the repo's root in the same kind of shell as the dev server, and has to finish by itself. Nobody is
  there to type an answer, so it can't ask for a password, say. Exit code 0 is done; any other is failed.
- **`confirm`** (optional): a text to ask with before every run. It's apart from allowing the command, which you do once.
- **`sandbox: false`** (optional): only for this computer. A sandbox's cards don't have the button.

Add, change or remove them in **Project settings**, or in the file.

- **When it ends** you get a notification, also when you closed the window meanwhile: then it comes when you open it again.
  Project settings shows the last lines it printed until the next run.
- **Stop** (in Project settings) sends Ctrl+C once and waits, so a command can clean up after itself. If it's still there a
  minute later, **Force stop** ends it at once.
- **Ending the card's session** doesn't stop a command on this computer: it runs on and you still hear how it went. A
  sandbox goes with its last session, and what runs in it is cut off. **End session** tells you which it'll be.

### What allowing a command covers

What you allowed is kept in `~/.kanbarn/approvals/`. It covers:

- on your computer, every checkout of the repo (by its `origin`), and the repo's sandboxes;
- in a sandbox, the repo's sandboxes, but not your computer;
- only that folder (on your computer, its worktrees too) when the repo has no `origin`;
- only that folder, on your computer, when a sandbox was ever given it, or the checkout it's a worktree of: a sandbox
  can change what's in it, `origin` included. A folder is still known after you move it, but not a copy of it or
  something moved out of it, nor one whose sandbox was removed before Kanbarn kept track of this.

## Health

The title bar always shows a health chip: **✓ Healthy**, or **⚠ N to fix** (amber, red when something is broken)
when something Kanbarn leans on is wrong. Click it for every check and what fixes each one, with a Copy button. Two of
them have a **Fix** button too: it runs the installer when the board is out of date, and restarts Kanbarn's server when
that runs old code or has stopped (open reviews and sandboxes lose it for a moment). **Fix all** does both. Neither
happens by itself, so edits in your checkout only reach the board when you say so.

When Kanbarn's repo has something newer, the chip says **↑ Update** (or it's one of the things to fix). Health then
lists the latest changes, and **Update** gets them (`git pull --ff-only`), runs the installer, and restarts the server if
its code changed. It only updates a checkout that's on `main` with no commits of its own, and never overwrites your
edits: if one is in the way, it says which file. Kanbarn looks when the board opens and every hour.

Health checks in full when the board opens, every hour and when you press **Check again**. In between it has a quick look
every 10 minutes, which leaves out the tools and sandboxes, since they start the most programs. It checks:
- Node.js
- whether the installed board exists, matches this checkout, and runs from a checkout that's still there
- whether Kanbarn's repo has newer changes than this checkout
- whether Kanbarn's server is running current code
- herdr-core
- Claude, Codex, `gh`, git and VS Code
- Docker, the sandbox router and the sign-ins
- each routine's card

The same checks run in a terminal as `node bin/kanbarn.js doctor` in `server/`, and the fixes as
`node bin/kanbarn.js fix install server`.

## Sandboxed sessions (preview)

**What it is.** A sandbox is a Docker container that sees only the session's folder. Herdr treats it as another
machine and runs the session's terminals inside it, so the assistant can install, delete and run what it likes there
without reaching the rest of your computer. Its edits land in your folder as usual, since the folder is shared.

**Starting one.** In **New session**, pick **In a sandbox** under *Where it runs*. The dialog shows the sign-ins the
sandbox will use; if one is missing, it sends you to **Sign-ins** to sign in. Start needs the assistant signed in; without GitHub it asks once
more (**Start without GitHub**). The first sandbox builds the image in `docker/`, which takes a few minutes; later
ones start in seconds. Its card shows a **⬢ sandbox** chip, and Claude starts straight away: the folder is trusted,
since it's the only one the sandbox can see.

**How it signs in.** Not with your logins: those never enter a container. Kanbarn's **broker** keeps its own, and
**Sign-ins** (top right) is where you manage them: sign in, sign in again when one expires or needs more access, or
sign out.
- **Claude, ChatGPT and GitHub:** sign in once each. **Sign in** opens the provider's page in your browser; GitHub
  and ChatGPT then show a code to enter there, and Claude's page gives you a code to paste back into the dialog.
  Each sign-in runs in a throwaway container and is kept in `~/.kanbarn/broker-home`, apart from your own. In the
  sandbox, `git push` and `gh` use the broker's GitHub sign-in, and commits are made under its name.
- **Running sandboxes keep up:** each one takes the broker's sign-ins every minute, and every session takes them as it
  starts, so signing in (or again) never means starting a sandbox over.
- **AWS (optional):** pick one of your profiles in the dialog, and the sandbox gets short-lived keys for it.
- **One key per sandbox:** each sandbox asks the broker with its own key. Ending the sandbox makes the key worthless.

**Opening its servers in your browser.** A server in a sandbox is at `http://<sandbox>-<port>.localhost:8800`, such
as `http://feat-login-5173.localhost:8800` for Vite on 5173 in a sandbox on the `feat-login` folder. Any port works,
including ones started later, and sandboxes on the same ports run side by side, each with its own cookies and storage.
- **The name** is the folder's name, lowercased, with its ID added if another sandbox already has it;
  `node bin/kanbarn.js sandbox ls` shows each one's address. The assistant inside is told it too.
- **Bind to 0.0.0.0**, not localhost (`vite --host 0.0.0.0`), or the server can't be reached from outside the sandbox.
- **How:** every sandbox joins the `kanbarn-sandboxes` Docker network under its name, and a small nginx,
  `kanbarn-router`, listens on 127.0.0.1:8800 (only this computer) and forwards by the address's host name. The first
  sandbox starts it, Kanbarn's server starts it again when it starts and has sandboxes (so it's never there for
  someone who doesn't use them), and `node bin/kanbarn.js sandbox router` starts it by hand and adds older sandboxes
  to the network.
  Another port: set `KANBARN_ROUTER_PORT`.
- Sandboxes can reach each other's servers on that network, as they could before by address.

**Ending one.** Ending its last session (**End session** on the card) closes its space, and the board then removes
the container, its machine in Herdr and its key. Removing it by hand: `node bin/kanbarn.js sandbox ls` and
`sandbox rm <id>` in `server/`.

**What it refuses.** Your home folder, a folder above it, a hidden folder in it (`~/.ssh`, `~/.config` and the like),
and `~/.kanbarn`: mounting those would hand the sandbox your files, settings or the broker's sign-ins.

**Skills and tools (optional).** Put a Claude plugin in `~/.kanbarn/claude-shared/plugin` (a link to a folder elsewhere
works too) and every sandbox gets it read-only, with Claude started as `claude --plugin-dir` on it. For Codex, its
`codex/` copy and `codex.config.toml` are linked into the sandbox's Codex home.

## Bringing sessions in

To start a batch of sessions at once, write a list like `[{"name", "folder", "argv", "lane"}]` to
`mods/kanbarn/.import.json` in Herdr's folder. The board starts each one and empties the file. An `argv` of
`["claude", "--resume", "<session id>"]` carries a conversation over.

## License

[MIT](LICENSE)

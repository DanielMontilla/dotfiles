# Herdr app

The desktop Herdr app is not the TUI. It reads `~/.config/herdr-app/keys.json`
(plus layouts and mods), never `~/.config/herdr/config.toml`, and its keymap is
prefix-free by default.

This folder bridges that gap:

- `keys.json` is the app's full shipped keymap plus `ctrl-space`, which opens
  the `tui-prefix` mod. The app treats an edited keys file as yours, so new
  shipped shortcuts after an app upgrade must be merged by hand (compare with
  `defaults/keys.json` in the herdr-app source).
- `mods/tui-prefix/` replays the TUI's default prefix actions against app
  commands: `c` new tab, `v`/`-` split, `h/j/k/l` focus, `Shift+h/j/k/l` swap,
  `x` close pane, `z` zoom, `1..9` tabs, `w`/`g` picker, and so on.

`koppai` (Windows), `oatchi` (WSL), `olimar`, and `louie` all install the
shared `keys.json` and mods (`tui-prefix`, `agent-usage`, `remote-files`).
On Windows the mods are copied rather than symlinked: Herdr's mod loader
rejects modules whose real path is outside the mod folder, so a symlinked mod
fails to load (see `profiles/koppai/README.md`).

On Windows, `Ctrl+Space` is also the input-language/IME switch. Disable that
hotkey if the prefix does not open, or use another key in `keys.json`.

## Agent Usage

`koppai`, `oatchi`, `olimar`, and `louie` install `mods/agent-usage/`
(`koppai` copies it; the Linux profiles link it). Open **Agent Usage** from
Herdr's command palette or press `Alt+Shift+U` (bound in the shared keymap).

The collector needs Node.js 18+ on the host and on each connected machine
it reads. The Linux profiles include Node.js. On `koppai`, install Node.js
on the Windows PATH. Token counts come from Claude Code and Codex session
files. Claude's quota display also needs a compatible statusline cache.

This copy also reads **OpenCode** and **Antigravity** (`agy`): OpenCode's
sessions from `~/.local/share/opencode/opencode.db` (tokens and its own
recorded cost, so dollars are exact) and Antigravity's conversations from
`~/.gemini/antigravity-cli/` (tokens only, no cost). Both need Node.js 22.13+
for the built-in `node:sqlite`; on older Node their rows are simply absent.
Neither writes a quota reading, so they appear in the Models, Projects and
Machines views and in Burning now, but not as a weekly limit gauge.

This block shows the optional summary above Spaces when placed in the
sidebar of a custom layout. `main` is a shipped layout and is replaced on
every start, so clone it first, then insert the block into the clone:

```sh
herdr-app do layout.clone --name main --as main-usage
```

Put it after the `sidebar-top` child in the clone's `sidebar` column:

```json
{
  "id": "usage-side",
  "type": "block",
  "size": { "px": 96 },
  "content": { "mod": "agent-usage", "props": { "role": "side" } }
}
```

The widget shows one row per agent: a limit gauge and its even pace when a
quota reading exists, otherwise the last 7 days' tokens and cost from the
dashboard (so OpenCode and Antigravity, which record no quota, still show
up). The token and cost rows come from the last dashboard collection; at
start the widget seeds them from the collector's snapshot
(`~/.local/state/herdr-usage/view.json`), so a fresh install or an upgrade
from a build without usage rows still lists every agent. Open the dialog to
refresh the numbers. Hover a row for its forecast; click the block to open
the full dialog. Leave it taller than the old 62px when more than two agents
have data.

The Windows sidebar widget uses `sh.exe` from Git for Windows to read Codex
limits. See the [upstream usage guide](https://github.com/stefanoginella/herdr-powertools/blob/5c4ca4aebff7ef007c71aecf755876189eeec397/docs/usage.md)
for the Claude statusline format and Docker collection details.

The mod files are vendored from [Herdr Power Tools at `5c4ca4a`](https://github.com/stefanoginella/herdr-powertools/tree/5c4ca4aebff7ef007c71aecf755876189eeec397/packages/agent-usage), then patched here: upstream supports Claude Code and Codex only, and this fork adds the OpenCode and Antigravity collectors (in `collect.mjs`, `reduce.js`, `main.js`, `glance.js`). Keep those changes when re-vendoring.

## Image Viewer & Files Preview

- `mods/image-viewer/` is vendored from [`dougcunha/herdr-mods` (`image-viewer-app`)](https://github.com/dougcunha/herdr-mods/tree/main/image-viewer-app) and patched here to support:
  - **Remote machines** (`fileOn`): fetches remote images up to 5 MiB via `base64` over `exec(..., { on })` into `~/.config/herdr-app/data/image-viewer/` and cleans up on close.
  - **Linux/macOS image dimensions** via Node.js (PNG, JPEG, GIF, WebP, BMP), enabling `100%`, `−`, and `+` zoom controls in addition to `Fit`.
  - **Ctrl/Cmd-clicking image paths** in both local and remote terminals (`link.js`), plus opening **Image Viewer** from the command palette (`Ctrl+Shift+P`).
- `mods/files-preview/` wraps the shipped `files` panel so clicking an image file opens it in `image-viewer` (works on both local and remote spaces). On `olimar`, `~/.config/herdr-app/layouts/olimar.json` (cloned from `main`) points the `files` block at `files-preview`.

## herdr-nvim

[herdr-nvim](https://github.com/ChmaraX/herdr-nvim) opens a file tree and its
own nvim beside the tab's agent. It is **not vendored here**: upstream's
recipe says not to copy the folders. The mod runs a prebuilt binary from
`~/.config/herdr-app/mods/herdr-nvim/bin/`, and its installer also patches the
active layout (the `files` slot, a floating sync block, the pane headers) and
adds its keys. Copying only the JavaScript leaves the mod unable to start nvim.

Install or upgrade it per machine, with Herdr running:

- macOS / Linux:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/ChmaraX/herdr-nvim/main/install.sh | sh -s -- --app
  ```
- Windows (PowerShell):
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/ChmaraX/herdr-nvim/main/install.ps1))) -App -InstallNvim
  ```

Add `-InstallNvim` / `--install-nvim` only on a machine without Neovim 0.10+;
the installer then puts Neovim under `~/.local/share/herdr-nvim/nvim` and
records it in `~/.config/herdr-nvim/config.toml`. The installer adds
`mods/herdr-nvim` and `mods/herdr-nvim-header`, binds `alt-e`/`alt-o`/
`alt-shift-e` on Windows (`cmd-e`/`cmd-o`/`cmd-shift-e` elsewhere) where they
are free, and wraps the layout's `files` block and pane headers. Run it again
to upgrade; `--uninstall` restores the layout.

On Windows the installer writes `~/.config/herdr-app/keys.json` through an
atomic replace, which turns the dotfiles symlink into a real file. After an
install or upgrade, copy any new keys into `profiles/shared/herdr-app/keys.json`,
delete `~/.config/herdr-app/keys.json`, and re-run `.\scripts\link.ps1 koppai`
to restore the link. `Sync-HerdrMods` mirrors only the shared mods, so it
leaves `herdr-nvim` and `herdr-nvim-header` in place.

### Remote spaces and Files

herdr-nvim's native tree and its nvim are **local-only** by upstream design
(`herdr-app/RECIPE.md`: "Remote spaces have no tree"), so on a space on
another machine (pikpik, olimar) the panel shows a notice:

> This space is on pikpik; herdr-nvim runs nvim on this computer.

That is not a broken daemon. To browse a remote space's files anyway, the
`koppai` layout keeps the app's own shipped `files` mod beside herdr-nvim's
block in the panel's stack, and our `mods/remote-files/` mod flips the stack
by the space's machine: local spaces get herdr-nvim's tree, other machines
get the app's `files` panel. The tab bar's Files button keeps its id, so it
opens the right one on either kind of space. The `files` mod runs `sh` on
that machine through the core, so it lists (and previews, read-only) remote
folders.

The layout additions live in `~/.config/herdr-app/layouts/koppai.json`
(not tracked here). Re-running the herdr-nvim installer or `layout.clone`
can rewrite the layout, so after an upgrade check that both are still there:

```json
{
  "id": "files-remote",
  "type": "block",
  "content": { "mod": "files", "props": { "bare": true } }
}
```

inside the `panel-body` stack (next to `files` and `changes`), and:

```json
{
  "id": "remote-files-switch",
  "content": { "mod": "remote-files" },
  "edge": "bottom",
  "align": "start"
}
```

in the layout's `floating` list. `mods/remote-files/main.js` uses the ids
`panel-body`, `files` and `files-remote`; elsewhere it does nothing. On a
remote space the tab bar's Files button does not light up (it highlights only
when the `files` child shows), but it opens the remote browser and a second
press closes the panel as usual. On Windows, re-run `.\scripts\link.ps1 koppai`
after editing it. Remote editing
still means nvim on that machine (run it in the space's terminal; comments
work there through `hc`).

### A stale daemon on Windows

A Herdr core restart (or a reboot) can kill a tab's nvim daemon while its
marker stays in `%TEMP%\herdr-nvim\app\<space>_<tab>.pipe`. The recorded pid
is later reused by another process, often a protected one such as `svchost`.
Every herdr-nvim action then fails with:

```
cannot ask the nvim daemon of tab <space>_<tab> (pid <pid>): Access is denied. (os error 5)
```

`herdr-nvim daemons` lists the tab as `error` and the Files panel stays empty.
The daemon is already gone, so stop the live ones (save unsaved nvim work
first), clear the markers, and reopen the panel to start a fresh daemon:

```powershell
& "$env:USERPROFILE\.config\herdr-app\mods\herdr-nvim\bin\herdr-nvim.exe" daemons stop --all --force
Remove-Item "$env:TEMP\herdr-nvim\app\*" -Force
```

The stop can fail with the same error when the marker is the stale one; the
`Remove-Item` is what recovers. Upstream treats an unopenable pid as an error
rather than a dead marker (`registered` in its daemon registry), so the same
state can come back after a reboot whose pid reuse lands on a protected
process. Check for it with:

```powershell
& "$env:USERPROFILE\.config\herdr-app\mods\herdr-nvim\bin\herdr-nvim.exe" daemons
```

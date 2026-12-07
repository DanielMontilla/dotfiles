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

`koppai` (Windows) and `oatchi` (WSL) link the keymap and `tui-prefix` mod.

On Windows, `Ctrl+Space` is also the input-language/IME switch. Disable that
hotkey if the prefix does not open, or use another key in `keys.json`.

## Agent Usage

`koppai`, `oatchi`, `olimar`, and `louie` link `mods/agent-usage/`. Open
**Agent Usage** from Herdr's command palette. The shared keymap on `koppai`
and `oatchi` also binds `Alt+Shift+U`.

The collector needs Node.js 18+ on the host and on each connected machine
it reads. The Linux profiles include Node.js. On `koppai`, install Node.js
on the Windows PATH. Token counts come from Claude Code and Codex session
files. Claude's quota display also needs a compatible statusline cache.

This block shows the optional summary above Spaces when placed in the
sidebar of a custom layout.

```json
{
  "id": "usage-side",
  "type": "block",
  "size": { "px": 62 },
  "content": { "mod": "agent-usage", "props": { "role": "side" } }
}
```

The Windows sidebar widget uses `sh.exe` from Git for Windows to read Codex
limits. See the [upstream usage guide](https://github.com/stefanoginella/herdr-powertools/blob/5c4ca4aebff7ef007c71aecf755876189eeec397/docs/usage.md)
for the Claude statusline format and Docker collection details.

The mod files are vendored from [Herdr Power Tools at `5c4ca4a`](https://github.com/stefanoginella/herdr-powertools/tree/5c4ca4aebff7ef007c71aecf755876189eeec397/packages/agent-usage).

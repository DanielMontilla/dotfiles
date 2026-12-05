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

Only these two paths are linked, on `koppai` (Windows) and `oatchi` (Linux).
The app generates the rest of the folder (`AGENTS.md`, `frame/`, `view.json`,
`settings.json`, ...) and rewrites some of it on start, so it is not ours.

On Windows, `Ctrl+Space` is also the input-language/IME switch. Disable that
hotkey if the prefix does not open, or use another key in `keys.json`.

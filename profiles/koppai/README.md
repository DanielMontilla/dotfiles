# koppai — Windows (no nix)

Profile for a **native Windows machine**. PowerShell installs Herdr, and
Dotbot links Zed, the Herdr app keymap and mods, and SSH configs into the
Windows user profile.

## Layout

```
profiles/koppai/
├── .windows        # mode marker: "windows, no nix" (read by scripts/install)
├── dotbot.yaml     # dotbot config (same format as every other profile)
├── ssh/config      # SSH aliases for olimar and pikpik over Tailscale
├── vendor-apps.ps1  # runs the official Herdr Windows installer
└── README.md
```

## Prerequisites (one-time)

- **x64 Windows 10 version 1803 or newer** for the Herdr installer.
- **Python 3.7+** — required by dotbot. Install from
  <https://www.python.org/downloads/> and tick *"Add python.exe to PATH"*.
- **dotbot** — installed automatically by `scripts/install.ps1 koppai` via
  `python -m pip install --user dotbot`.
- **Node.js 18+** for Agent Usage. Install [Node.js](https://nodejs.org/en/download)
  on the Windows PATH.
- **Developer Mode** (or an elevated shell) — dotbot creates real symlinks,
  and on Windows those need Developer Mode or admin rights:
  *Settings → Privacy & security → For developers → Developer Mode*.

No bash needed on Windows — the PowerShell scripts are the entrypoint here
(`scripts/install.ps1` / `scripts/link.ps1`). The bash `./scripts/*` are for
the nix machines, which always have bash.

If PowerShell blocks the scripts with a "running scripts is disabled" error,
allow local scripts once:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

## Setup

From a PowerShell terminal at the repo root, **on the Windows machine**:

```powershell
.\scripts\install.ps1 koppai   # checks Python and installs Dotbot and Herdr
.\scripts\link.ps1 koppai      # runs dotbot against profiles/koppai/dotbot.yaml
```

Open **Herdr** from the Start menu. Run the installer again to update it.

## What gets linked

| Repo source | Windows destination |
|---|---|
| `profiles/shared/zed/*` | `~/AppData/Roaming/Zed/` (i.e. `%APPDATA%\Zed`) |
| `profiles/shared/herdr-app/keys.json` | `~/.config/herdr-app/keys.json` |
| `profiles/shared/herdr-app/mods/tui-prefix/` | `~/.config/herdr-app/mods/tui-prefix/` (copied) |
| `profiles/shared/herdr-app/mods/agent-usage/` | `~/.config/herdr-app/mods/agent-usage/` (copied) |
| `profiles/shared/herdr-app/mods/remote-files/` | `~/.config/herdr-app/mods/remote-files/` (copied) |
| `profiles/koppai/ssh/config` | `~/.ssh/config` |

The Zed config, keymap and SSH config are symlinks, so edits you make there
write straight back into the repo. The Herdr mods are **copied**, not linked:
Herdr's mod loader resolves each module's real path and refuses files outside
the mod folder, so a symlinked mod silently fails to load (its command-palette
entry never appears). `scripts/link.ps1` mirrors the shared mods after dotbot
runs; re-run it after pulling changes to the mods. The `herdr-nvim` and
`herdr-nvim-header` mods are exceptions: their own installer creates them and
patches the layout, so `link.ps1` leaves them alone (see
[herdr-nvim](../shared/herdr-app/README.md#herdr-nvim)).

## Herdr app keys

The desktop app keeps its own home (`~/.config/herdr-app`) and does **not**
read the TUI's `config.toml`. `keys.json` is its full default keymap plus
`Ctrl+Space`, which opens the `tui-prefix` mod: the next key runs the TUI's
prefix action.

`Alt+Shift+U` opens [Agent Usage](../shared/herdr-app/README.md#agent-usage).
`Alt+E`, `Alt+O` and `Alt+Shift+E` belong to [herdr-nvim](../shared/herdr-app/README.md#herdr-nvim):
open/close its tree with an nvim pane, list the files the agent touched, and
jump into the tree.

The `herdr-nvim` and `herdr-nvim-header` mod folders are managed by
herdr-nvim's own installer, not by `scripts/link.ps1`; that installer also
patches the active layout. See the shared README before upgrading it.

| Key | Action |
|---|---|
| `c` / `x` | New tab / close pane |
| `v` / `-` | Split right / down |
| `h j k l` | Focus pane left / down / up / right |
| `Shift+h j k l` | Swap pane left / down / up / right |
| `n` / `p` / `1`–`9` | Next / previous / numbered tab |
| `z` / `b` | Zoom pane / toggle sidebar |
| `Shift+n` / `Shift+w` / `Shift+d` | New / rename / close space |
| `w` / `g` | Go to workspace / session navigator |
| `Shift+t` / `Shift+x` / `Shift+p` | Rename tab / close tab / rename pane |
| `?` / `s` / `q` | All shortcuts / settings / minimize |

`Esc` or `Ctrl+Space` again cancels. Only `keys.json` is linked; the mods are
copied (see above), and the app generates the rest of that folder (`AGENTS.md`,
`frame/`, `view.json`, ...) and rewrites it on start.

**Windows caveat:** `Ctrl+Space` is also the default input-language/IME
switch. If the popup does not appear, turn that hotkey off (Settings → Time &
language → Typing → Advanced keyboard settings → Input language hot keys) or
change `ctrl-space` in `keys.json` to another prefix such as `ctrl-b`.

## Connect Herdr to another machine

Join the Tailscale network and check `ssh olimar` or `ssh pikpik` from
PowerShell. Olimar's SSH configuration already lists Koppai's public key.
Pikpik needs that public key in its macOS SSH authorization before it can
accept the connection.

After SSH works, open **Settings → Machines** in Herdr and add the SSH alias.

## Remote development: SSH from koppai to olimar

The mesh: koppai (Windows, Zed UI) connects over **Tailscale** to olimar
(NixOS, runs the Zed headless server). Key-only SSH on port 2222 — no
passwords. The shared `zed/settings.json` already declares the connection
(`ssh_connections` → host `olimar`, project `~/dotfiles`), and
`~/.ssh/config` is linked from `profiles/koppai/ssh/config`.

### One-time setup on Windows (koppai)

1. **Install Tailscale** and sign in to the same tailnet:
   ```powershell
   winget install Tailscale.Tailscale
   # sign in via the system tray icon, then verify olimar is visible:
   tailscale status
   ```
2. **Verify the OpenSSH client** (built into Windows 10/11):
   ```powershell
   ssh -V
   ```
3. **Generate koppai's key** (keep the private key on this machine only):
   ```powershell
   ssh-keygen -t ed25519 -C "daniel@koppai" -f $env:USERPROFILE\.ssh\id_ed25519
   Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub   # ← paste this somewhere safe
   ```
4. **Add that public key to olimar**: it goes into
   `nix/hosts/olimar/ssh.nix` under `authorizedKeys` (as `daniel@koppai`,
   like the `daniel@louie` / `daniel@oatchi` entries), then rebuild on olimar:
   ```bash
   sudo nixos-rebuild switch --flake ".#olimar"
   ```
5. **Enable the ssh-agent service** and load the key:
   ```powershell
   Set-Service ssh-agent -StartupType Automatic
   Start-Service ssh-agent
   ssh-add $env:USERPROFILE\.ssh\id_ed25519
   ```
6. **Test the connection** (first run accepts the host key):
   ```powershell
   ssh olimar
   ```

### In Zed

- `ctrl-alt-shift-o` (Windows) → Remote Projects → `olimar` should be listed
  (it's in `ssh_connections`). Click it and open `~/dotfiles`.
- Or from a terminal: `zed ssh://olimar/~/dotfiles`.
- Zed downloads/updates the headless server on olimar automatically on first
  connect; extensions you have locally are propagated to the server.

### Troubleshooting

- **ssh.exe not found by Zed**: make sure `C:\Windows\System32\OpenSSH` is on
  PATH.
- **Permission denied (publickey)**: the koppai pubkey isn't in olimar's
  `authorizedKeys` yet (step 4), or you're on a stale NixOS generation.
- **Can't resolve `olimar.tail5c357b.ts.net`**: Tailscale isn't running or
  signed in on Windows, or koppai isn't on the same tailnet.
- **Key not found despite `IdentityFile ~/.ssh/id_ed25519`**: some OpenSSH
  builds on Windows mishandle `~` in config. Replace it with an absolute path
  (`C:/Users/<you>/.ssh/id_ed25519`) in `profiles/koppai/ssh/config`.

## Gotchas

- **Symlinks need Developer Mode.** If `scripts/link.ps1 koppai` fails with
  permission errors, enable Developer Mode (see above) and re-run.
- **Existing regular files block links.** If `settings.json` already exists
  as a real file (you've used Zed before), dotbot aborts with *"already
  exists but is a regular file or directory"*. Delete or move it first:
  `mv ~/AppData/Roaming/Zed ~/AppData/Roaming/Zed.bak`.
- **Keep the repo on the same drive as `C:\Users\...`.** dotbot uses
  relative symlinks (`relative: true`, repo default); relative links can't
  cross drives. If the repo lives on `D:\`, set `relative: false` in
  `dotbot.yaml` to get absolute links.
- **Re-running** `\scripts\link.ps1 koppai` re-syncs (relinks) everything and
  re-copies the Herdr mods.
- **Herdr mods must be real files, not symlinks.** A symlinked mod folder
  passes `herdr-app check` but the app never loads it, so it is missing from
  the command palette. `scripts/link.ps1` copies them; if you edit a mod in the
  repo, re-run the link script to push the copy.
- **herdr-nvim stops working after a Herdr restart or reboot.** A dead daemon
  marker in `%TEMP%\herdr-nvim\app` (its pid reused by another process) makes
  the Files panel empty and reports `Access is denied`. Clear the markers as
  described in [the shared README](../shared/herdr-app/README.md#a-stale-daemon-on-windows).
- **Files on a space on pikpik/olimar shows a notice, not a tree.** That is
  herdr-nvim's upstream rule (its tree and nvim are local-only). The koppai
  layout pairs it with the app's own `files` mod for remote spaces, flipped
  by `mods/remote-files`; a herdr-nvim upgrade can rewrite the layout, so
  check the `files-remote` stack child and `remote-files-switch` float
  survive ([details](../shared/herdr-app/README.md#remote-spaces-and-files)).

## Adding more apps

Append to `dotbot.yaml` using `~/...` paths (dotbot expands `~` to the
Windows user profile dir). Examples:

```yaml
- link:
    "~/AppData/Roaming/Zed/":
      path: profiles/shared/zed/*
    "~/.gitconfig":
      path: profiles/shared/git/gitconfig
    "~/AppData/Roaming/Code/User/settings.json":
      path: profiles/koppai/vscode/settings.json
```

# onion-specific fish configuration (headless server)

# Load optional machine-local environment settings. Keep ~/.secrets out of the
# dotfiles repo; this file uses fish syntax (for example: set -gx TOKEN value).
if test -f $HOME/.secrets
    source $HOME/.secrets
end

starship init fish | source

fish_add_path $HOME/.local/bin

# nd: `nix develop` that drops into the current shell ($SHELL) instead of the
# default bash, so aliases, prompt, and direnv carry into the dev shell.
alias nd='nix develop -c $SHELL'

# da: allow the current directory's .envrc (direnv allow).
alias da='direnv allow'

# direnv: auto-load each directory's .envrc on cd.
# Sourced after starship so starship's prompt wiring stays intact.
if type -q direnv
    direnv hook fish | source
end

# eza: modern, maintained replacement for ls
# Defined in the user config.fish (sourced last) so it overrides the
# NixOS-generated `alias ls 'ls --color=tty'` in /etc/fish/config.fish,
# which fish sources before this file.
if command -v eza >/dev/null
    alias ls='eza --icons=auto --tree --level=1 --group-directories-first'
    alias ll='eza --icons=auto --long --group --header --git --group-directories-first'
    alias la='eza --icons=auto --long --all --group --header --git --group-directories-first'
    alias lt='eza --icons=auto --tree --level=2 --group-directories-first'
end

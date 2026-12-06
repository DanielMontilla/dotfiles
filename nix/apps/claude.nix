{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap Claude Code once; Claude's built-in updater owns versions
  # afterwards. This is deliberately not a pinned derivation: upstream ships a
  # mutable, self-updating binary under ~/.local/share/claude/versions/.
  # The service only runs when ~/.local/bin/claude is missing.
  # To re-bootstrap: delete the symlink and
  #   sudo systemctl start claude-install
  systemd.services.claude-install = {
    description = "Bootstrap Claude Code CLI for ${user}";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [
      pkgs.bash
      pkgs.coreutils
      pkgs.curl
      pkgs.gnugrep
      pkgs.gnused
      pkgs.jq
      pkgs.zstd
    ];
    environment = {
      HOME = home;
      SHELL = "${pkgs.bash}/bin/bash";
    };
    unitConfig.ConditionPathExists = "!${home}/.local/bin/claude";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      export PATH="${home}/.local/bin:$PATH"
      ${pkgs.curl}/bin/curl -fsSL https://claude.ai/install.sh \
        | ${pkgs.bash}/bin/bash
    '';
  };
}

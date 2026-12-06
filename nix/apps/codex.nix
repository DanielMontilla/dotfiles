{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap OpenAI Codex CLI (standalone) once; its built-in auto-updater
  # owns versions afterwards under ~/.codex/packages/standalone/.
  # The service only runs when ~/.local/bin/codex is missing.
  # To re-bootstrap: delete the symlink and
  #   sudo systemctl start codex-install
  systemd.services.codex-install = {
    description = "Bootstrap OpenAI Codex CLI for ${user}";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [
      pkgs.bash
      pkgs.coreutils
      pkgs.curl
      pkgs.findutils
      pkgs.gawk
      pkgs.gnugrep
      pkgs.gnused
      pkgs.gnutar
      pkgs.gzip
      pkgs.procps
      pkgs.util-linux
      pkgs.xz
      pkgs.zstd
    ];
    environment = {
      HOME = home;
      SHELL = "${pkgs.bash}/bin/bash";
      CODEX_NON_INTERACTIVE = "1";
    };
    unitConfig.ConditionPathExists = "!${home}/.local/bin/codex";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      # Keep ~/.local/bin in PATH so the installer skips editing shell profiles.
      export PATH="${home}/.local/bin:$PATH"
      ${pkgs.curl}/bin/curl -fsSL https://chatgpt.com/codex/install.sh \
        | ${pkgs.bash}/bin/sh
    '';
  };
}

{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap the OpenCode CLI (v2) once; `opencode upgrade` owns versions
  # afterwards. This is deliberately not a pinned derivation: upstream ships a
  # mutable, self-updating binary. The service only runs when
  # ~/.opencode/bin/opencode is missing. To re-bootstrap: delete the binary and
  #   sudo systemctl start opencode-install
  systemd.services.opencode-install = {
    description = "Bootstrap the OpenCode CLI for ${user}";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [
      pkgs.bash
      pkgs.coreutils
      pkgs.curl
      pkgs.gawk
      pkgs.gnugrep
      pkgs.gnused
      pkgs.gnutar
      pkgs.gzip
    ];
    environment = {
      HOME = home;
      # The upstream installer runs `basename "$SHELL"` under `set -u` even when
      # `--no-modify-path` is passed.
      SHELL = "${pkgs.bash}/bin/bash";
    };
    unitConfig.ConditionPathExists = "!${home}/.opencode/bin/opencode";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      # Pass --no-modify-path so the installer does not edit dotfiles-managed
      # shell config (PATH is wired via fish conf.d/opencode.fish).
      ${pkgs.curl}/bin/curl -fsSL https://opencode.ai/v2/install \
        | ${pkgs.bash}/bin/bash -s -- --no-modify-path
    '';
  };
}

{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap OpenCode Browse (`browse` MCP server + local relay) once;
  # re-running the installer owns versions afterwards. This is deliberately not
  # a pinned derivation: upstream ships a mutable, self-updating binary. The
  # service only runs when ~/.local/bin/browse is missing. To re-bootstrap:
  # delete the binary and
  #   sudo systemctl start browse-install
  systemd.services.browse-install = {
    description = "Bootstrap OpenCode Browse CLI for ${user}";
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
      pkgs.unzip
      pkgs.xz
    ];
    environment = {
      HOME = home;
      XDG_BIN_HOME = "${home}/.local/bin";
      SHELL = "${pkgs.bash}/bin/bash";
    };
    unitConfig.ConditionPathExists = "!${home}/.local/bin/browse";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      # Pass --no-setup so the installer only drops the binary into ~/.local/bin
      # without editing dotfiles-managed shell/agent configs or blocking on
      # interactive browser pairing.
      export PATH="${home}/.local/bin:$PATH"
      ${pkgs.curl}/bin/curl -fsSL https://opencode.ai/browse/install \
        | ${pkgs.bash}/bin/bash -s -- --no-setup
    '';
  };
}

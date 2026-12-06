{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap Zed once; Zed's built-in updater owns versions afterwards.
  # This is deliberately not a pinned derivation: upstream releases frequently
  # and self-updates in ~/.local/zed.app (with FHS libraries provided by
  # programs.nix-ld in packages.nix). The service only runs when
  # ~/.local/bin/zed is missing. To re-bootstrap: delete the symlink and
  #   sudo systemctl start zed-install
  systemd.services.zed-install = {
    description = "Bootstrap Zed editor for ${user}";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [
      pkgs.bash
      pkgs.coreutils
      pkgs.curl
      pkgs.gnused
      pkgs.gnutar
      pkgs.gzip
    ];
    environment = {
      HOME = home;
      # The upstream installer inspects `$SHELL` under `set -u` when printing
      # its post-install PATH hint.
      SHELL = "${pkgs.bash}/bin/bash";
    };
    unitConfig.ConditionPathExists = "!${home}/.local/bin/zed";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      ${pkgs.curl}/bin/curl -fsSL https://zed.dev/install.sh \
        | ${pkgs.bash}/bin/sh
    '';
  };
}

{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap the Antigravity CLI once; `agy update` owns versions afterwards.
  # This is deliberately not a pinned derivation: upstream ships a mutable,
  # self-updating binary. The service only runs when ~/.local/bin/agy is
  # missing. To re-bootstrap: delete the binary and
  #   sudo systemctl start antigravity-install
  systemd.services.antigravity-install = {
    description = "Bootstrap the Antigravity CLI for ${user}";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [ pkgs.bash pkgs.coreutils pkgs.curl pkgs.gnutar pkgs.gzip ];
    environment.HOME = home;
    unitConfig.ConditionPathExists = "!${home}/.local/bin/agy";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      # The vendor installer ends by running `agy install`, which appends
      # PATH/alias lines to shell profiles. Run it under a throwaway HOME so it
      # cannot edit the dotfiles-managed shell config; keep only the binary.
      tmp="$(mktemp -d)"
      trap 'rm -rf "$tmp"' EXIT

      HOME="$tmp" ${pkgs.curl}/bin/curl -fsSL https://antigravity.google/cli/install.sh \
        | HOME="$tmp" ${pkgs.bash}/bin/bash

      ${pkgs.coreutils}/bin/install -Dm755 "$tmp/.local/bin/agy" "${home}/.local/bin/agy"
    '';
  };
}

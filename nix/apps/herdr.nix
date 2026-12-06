{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap the Herdr CLI once; `herdr update` owns versions afterwards.
  # The service only runs when ~/.local/bin/herdr is missing.
  # To re-bootstrap: delete the binary and
  #   sudo systemctl start herdr-install
  systemd.services.herdr-install = {
    description = "Bootstrap Herdr CLI for ${user}";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [
      pkgs.bash
      pkgs.coreutils
      pkgs.curl
      pkgs.gawk
    ];
    environment = {
      HOME = home;
    };
    unitConfig.ConditionPathExists = "!${home}/.local/bin/herdr";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      export PATH="${home}/.local/bin:$PATH"
      ${pkgs.curl}/bin/curl -fsSL https://herdr.dev/install.sh \
        | ${pkgs.bash}/bin/sh
    '';
  };
}

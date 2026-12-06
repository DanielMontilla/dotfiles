{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Bootstrap the Pi coding agent CLI once into ~/.local via npm; update later
  # with `npm update -g --prefix ~/.local @earendil-works/pi-coding-agent`.
  # The service only runs when ~/.local/bin/pi is missing.
  # To re-bootstrap: delete ~/.local/bin/pi and
  #   sudo systemctl start pi-install
  systemd.services.pi-install = {
    description = "Bootstrap Pi coding agent CLI for ${user}";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [
      pkgs.bash
      pkgs.coreutils
      pkgs.nodejs_24
    ];
    environment = {
      HOME = home;
    };
    unitConfig.ConditionPathExists = "!${home}/.local/bin/pi";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      ${pkgs.nodejs_24}/bin/npm install -g --prefix "${home}/.local" @earendil-works/pi-coding-agent
    '';
  };
}

{ pkgs, ... }:

let
  user = "daniel";
  home = "/home/${user}";
in
{
  # Runtime libraries required by the upstream herdr-app binary via nix-ld.
  programs.nix-ld.enable = true;
  programs.nix-ld.libraries = with pkgs; [
    alsa-lib
    fontconfig
    libxkbcommon
    stdenv.cc.cc.lib
    vulkan-loader
    wayland
    xorg.libxcb
  ];

  # Bootstrap the Herdr desktop app once into ~/.local/share/herdr-app (with
  # ~/.local/bin/herdr-app symlink and .desktop entry); the app's updater owns
  # versions afterwards. The service only runs when ~/.local/bin/herdr-app is
  # missing. To re-bootstrap: delete the symlink and
  #   sudo systemctl start herdr-app-install
  systemd.services.herdr-app-install = {
    description = "Bootstrap Herdr desktop app for ${user}";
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
    };
    unitConfig.ConditionPathExists = "!${home}/.local/bin/herdr-app";
    serviceConfig = {
      Type = "oneshot";
      User = user;
      Group = "users";
    };
    script = ''
      set -euo pipefail

      export PATH="${home}/.local/bin:$PATH"
      ${pkgs.curl}/bin/curl -fsSL https://releases.herdr.dev/app/install.sh \
        | ${pkgs.bash}/bin/sh
    '';
  };
}

{ config, pkgs, ... }:

{
  nix.settings = {
    experimental-features = [ "nix-command" "flakes" ];
    auto-optimise-store = true;
  };

  nix.gc = {
    automatic = true;
    dates = "weekly";
    options = "--delete-older-than 14d";
  };

  imports = [
    ./hardware-configuration.nix
    ./bootloader.nix
    ./networking.nix
    ./user.nix
    ./packages.nix
    ../../apps/antigravity.nix
    ../../apps/browse.nix
    ../../apps/claude.nix
    ../../apps/codex.nix
    ../../apps/herdr.nix
    ../../apps/herdr-app.nix
    ../../apps/opencode.nix
    ../../apps/pi.nix
    ../../apps/zed.nix
    ./bluetooth.nix
    ./fonts.nix
    ./ssh.nix
    ./superseedr.nix
  ];

  system.stateVersion = "25.05";
}
{ config, pkgs, ... }:

{
  imports = [
    ./hardware-configuration.nix
    ./bootloader.nix
    ./networking.nix
    ./user.nix
    ./packages.nix
    ../../apps/antigravity.nix
    ../../apps/browse.nix
    ../../apps/opencode.nix
    ./ssh.nix
    ./power.nix
    ./storage.nix
    ./vpn.nix
    ./media.nix
    ./onion-media.nix
    ./stremio.nix
    ./caddy.nix
    ./provision.nix
  ];

  nix.settings = {
    experimental-features = [ "nix-command" "flakes" ];
    auto-optimise-store = true;
  };

  nix.gc = {
    automatic = true;
    dates = "weekly";
    options = "--delete-older-than 14d";
  };

  system.stateVersion = "25.05";
}

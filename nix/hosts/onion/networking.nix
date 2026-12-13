{ config, pkgs, ... }:

{
  networking.hostName = "onion";
  networking.networkmanager.enable = true;
}

# Placeholder hardware configuration for onion.
# Generate this on the target machine before rebuilding:
#   nixos-generate-config --show-hardware-config > nix/hosts/onion/hardware-configuration.nix
{ config, lib, pkgs, modulesPath, ... }:

{
  imports = [
    (modulesPath + "/installer/scan/not-detected.nix")
  ];

  nixpkgs.hostPlatform = lib.mkDefault "x86_64-linux";
}

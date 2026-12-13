{ config, pkgs, inputs, ... }:

{
  nixpkgs.config.allowUnfree = true;

  environment.systemPackages = with pkgs; [
    git
    inputs.wlctl.packages.${pkgs.stdenv.hostPlatform.system}.default
  ];
}

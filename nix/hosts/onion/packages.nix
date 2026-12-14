{ config, pkgs, inputs, ... }:

{
  nixpkgs.config.allowUnfree = true;

  # Allow dynamically-linked upstream CLI binaries (e.g. agy, opencode) to run on NixOS
  programs.nix-ld.enable = true;
  programs.nix-ld.libraries = with pkgs; [
    stdenv.cc.cc.lib
    zlib
    zstd
    openssl
    curl
    glib
    sqlite
    libgit2
  ];

  services.envfs.enable = true;

  # Mosh mobile shell (auto-opens UDP 60000-61000 in firewall)
  programs.mosh.enable = true;

  environment.localBinInPath = true;

  environment.systemPackages = with pkgs; [
    git
    gh
    (import ../olimar/herdr-core.nix { inherit pkgs; })
    neovim
    dotbot
    python3
    fish
    starship
    eza
    fastfetch
    btop
    curl
    ripgrep
    nodejs_22
    bun
    jellyfin-ffmpeg
    inputs.wlctl.packages.${pkgs.stdenv.hostPlatform.system}.default
  ];

  programs.direnv.enable = true;
  programs.fish.enable = true;
}

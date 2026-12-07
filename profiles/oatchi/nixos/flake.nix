{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
  };

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
      herdr-app = import ./herdr-app.nix { inherit pkgs; };
    in
    {
      packages.${system}.default = pkgs.buildEnv {
        name = "oatchi";
        paths = with pkgs; [
          git
          curl
          btop
          fish
          neovim
          starship
          eza
          dotbot
          gh
          mosh
          openssh
          tailscale
          sshfs
          fuse3
          nodejs_22
          herdr-app
        ];
      };

      devShells.${system}.default = pkgs.mkShell {
        packages = with pkgs; [
          git
          curl
          btop
          fish
          neovim
          starship
          eza
          dotbot
          gh
          mosh
          openssh
          tailscale
          sshfs
          fuse3
          nodejs_22
          herdr-app
        ];
      };
    };
}

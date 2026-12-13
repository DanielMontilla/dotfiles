{
  description = "dotfiles development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs {
          inherit system;
          config = {
            allowUnfree = true;
          };
        };

        nodejs = pkgs.nodejs_22;
        packages = [
          # Runtime and build tooling
          pkgs.bun
          nodejs

          # Development tools
          pkgs.git
          pkgs.curl
          pkgs.wget
        ];
      in
      {
        devShells.default = pkgs.mkShell {
          inherit packages;

          shellHook = ''
            export TMPDIR="''${TMPDIR:-/tmp}"
            if repo_root="$(git rev-parse --show-toplevel 2>/dev/null)"; then
              export PATH="$repo_root/node_modules/.bin:$PATH"
            fi

            # Only re-enter the user's shell for interactive sessions; leave
            # `nix develop --command` / CI usage alone.
            case "$-" in
              *i*)
                if [ -z "$DOTFILES_DEV_SHELL" ]; then
                  export DOTFILES_DEV_SHELL=1

                  echo "====================================="
                  echo "dotfiles Development Environment"
                  echo "====================================="
                  echo "Bun: $(bun --version 2>/dev/null || echo 'not found')"
                  echo "Node: $(node --version 2>/dev/null || echo 'not found')"
                  echo "====================================="

                  # nix develop forces stdenv's bash as $SHELL, so read the
                  # user's real login shell from the account database.
                  user_shell="$(getent passwd "$USER" 2>/dev/null | cut -d: -f7)"
                  if [ -z "$user_shell" ] || [ ! -x "$user_shell" ]; then
                    user_shell="$(awk -F: -v u="$USER" '$1 == u { print $7 }' /etc/passwd 2>/dev/null)"
                  fi
                  if [ -z "$user_shell" ] || [ ! -x "$user_shell" ]; then
                    user_shell="''${SHELL:-bash}"
                  fi

                  export SHELL="$user_shell"
                  exec "$user_shell"
                fi
                ;;
            esac
          '';
        };
      });
}

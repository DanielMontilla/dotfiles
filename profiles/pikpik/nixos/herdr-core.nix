{ pkgs }:

pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "herdr-core";
  version = "0.1.23";

  src = pkgs.fetchurl {
    url = "https://releases.herdr.dev/core/${finalAttrs.version}/herdr-core-macos-aarch64.tar.gz";
    hash = "sha256-QmJ8uTKNGBuAqqgvZOT0BP198S+fjHIyadcgjV6nbQk=";
  };

  dontUnpack = true;
  dontBuild = true;
  dontFixup = true;

  installPhase = ''
    runHook preInstall

    tar -xzf "$src"
    mkdir -p "$out/Applications" "$out/bin"
    mv "Herdr Core.app" "$out/Applications/"
    ln -s "../Applications/Herdr Core.app/Contents/MacOS/herdr-core" "$out/bin/herdr-core"
    ln -s herdr-core "$out/bin/hc"
    install -Dm644 LICENSE "$out/share/licenses/herdr-core/LICENSE"
    install -Dm644 THIRD-PARTY-NOTICES "$out/share/licenses/herdr-core/THIRD-PARTY-NOTICES"

    runHook postInstall
  '';

  meta = with pkgs.lib; {
    description = "Terminal runtime for the Herdr desktop app";
    homepage = "https://github.com/herdrdev/herdr-core";
    license = licenses.asl20;
    sourceProvenance = [ sourceTypes.binaryNativeCode ];
    platforms = [ "aarch64-darwin" ];
    mainProgram = "hc";
  };
})

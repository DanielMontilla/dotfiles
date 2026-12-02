{ pkgs }:

let
  appVersion = "0.1.18";
  coreVersion = "0.1.23";
  coreArchive = pkgs.fetchurl {
    url = "https://releases.herdr.dev/core/${coreVersion}/herdr-core-linux-x86_64.tar.gz";
    hash = "sha256-wneaGD2NrlGD4Io0krf8sk6V1domOGQoNlqISpwCBm0=";
  };
in
pkgs.stdenv.mkDerivation {
  pname = "herdr-app";
  version = appVersion;
  src = pkgs.fetchurl {
    url = "https://releases.herdr.dev/app/${appVersion}/herdr-app-linux-x86_64.tar.gz";
    hash = "sha256-ihHt153UCzSfcobPUZELYuIRNtr48DAFqf0sTcWDD4M=";
  };

  nativeBuildInputs = [ pkgs.autoPatchelfHook pkgs.copyDesktopItems pkgs.makeWrapper ];
  buildInputs = [
    (pkgs.libxcb or pkgs.xorg.libxcb)
    pkgs.libxkbcommon
    pkgs.stdenv.cc.cc.lib
  ];
  runtimeDependencies = with pkgs; [
    alsa-lib
    fontconfig
    vulkan-loader
    wayland
  ];
  dontBuild = true;

  desktopItems = [
    (pkgs.makeDesktopItem {
      name = "herdr-app";
      desktopName = "Herdr";
      exec = "herdr-app";
      icon = "herdr-app";
      categories = [ "Development" ];
      startupWMClass = "herdr-app";
    })
  ];

  installPhase = ''
    runHook preInstall
    install -Dm755 herdr-app "$out/bin/herdr-app"
    install -Dm644 herdr-app.svg "$out/share/icons/hicolor/scalable/apps/herdr-app.svg"
    install -Dm644 LICENSE "$out/share/licenses/herdr-app/LICENSE"
    install -Dm644 THIRD-PARTY-NOTICES "$out/share/licenses/herdr-app/THIRD-PARTY-NOTICES"

    mkdir core
    tar -xzf ${coreArchive} -C core
    install -Dm755 core/herdr-core "$out/bin/herdr-core"
    ln -s herdr-core "$out/bin/hc"
    install -Dm644 core/LICENSE "$out/share/licenses/herdr-core/LICENSE"
    install -Dm644 core/THIRD-PARTY-NOTICES "$out/share/licenses/herdr-core/THIRD-PARTY-NOTICES"
    runHook postInstall
  '';

  postFixup = ''
    wrapProgram "$out/bin/herdr-app" \
      --suffix VK_ADD_DRIVER_FILES : "${pkgs.mesa}/share/vulkan/icd.d/lvp_icd.x86_64.json"
  '';

  meta = {
    mainProgram = "herdr-app";
    platforms = [ "x86_64-linux" ];
  };
}

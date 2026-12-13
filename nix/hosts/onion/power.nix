{
  config,
  pkgs,
  lib,
  ...
}:

let
  # Lightweight C utility to write Apple SMC BCLM/BFCL charge limit keys on
  # pre-T2 Intel MacBooks (MacBookAir5,1) where mainline applesmc has no
  # charge_control_end_threshold sysfs node.
  macbookChargeLimit = pkgs.stdenv.mkDerivation {
    pname = "macbook-charge-limit";
    version = "0-unstable-2026-09-18";

    src = pkgs.fetchFromGitHub {
      owner = "jtbrough";
      repo = "macbook-charge-limit";
      rev = "9bb39ab4ee03f59688cd36e3695b0a0ea8c25e2e";
      sha256 = "1lq1gr80b7x2nzj4z11r08kj22dfdppj7jib00yjig13zgh71fyd";
    };

    buildPhase = ''
      runHook preBuild
      make macbook-charge-limit
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      install -Dm0755 macbook-charge-limit "$out/bin/macbook-charge-limit"
      runHook postInstall
    '';
  };

  backlightDir = "/sys/class/backlight/acpi_video0";
  lidStateFile = "/proc/acpi/button/lid/LID0/state";

  setBacklight = pkgs.writeShellScript "onion-lid-backlight" ''
    set -eu
    ACTION="$1"
    if [ ! -d "${backlightDir}" ]; then
      exit 0
    fi
    case "$ACTION" in
      off)
        echo 0 > "${backlightDir}/brightness" 2>/dev/null || true
        echo 1 > "${backlightDir}/bl_power" 2>/dev/null || true
        ;;
      on)
        echo 0 > "${backlightDir}/bl_power" 2>/dev/null || true
        MAX=$(cat "${backlightDir}/max_brightness" 2>/dev/null || echo 15)
        echo "$(( MAX / 2 > 0 ? MAX / 2 : 1 ))" > "${backlightDir}/brightness" 2>/dev/null || true
        ;;
    esac
  '';
in
{
  # Clamshell server mode: keep onion awake and SSH/LAN reachable when lid closes.
  services.logind.settings.Login = {
    HandleLidSwitch = "ignore";
    HandleLidSwitchExternalPower = "ignore";
    HandleLidSwitchDocked = "ignore";
    IdleAction = "ignore";
  };

  # Blank the local TTY console automatically after 60s of inactivity.
  boot.kernelParams = [ "consoleblank=60" ];

  # Turn internal panel backlight off on lid close and restore on lid open
  # so emergency local console still works if the lid is opened.
  services.acpid = {
    enable = true;
    handlers.lid-backlight = {
      event = "button/lid.*";
      action = ''
        if grep -qi closed "${lidStateFile}" 2>/dev/null; then
          ${setBacklight} off
        else
          ${setBacklight} on
        fi
      '';
    };
  };

  # Match backlight state to lid state on boot (e.g., rebooting with lid closed).
  systemd.services.lid-backlight-init = {
    description = "Turn off internal backlight at boot if laptop lid is closed";
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = pkgs.writeShellScript "lid-backlight-init" ''
        if grep -qi closed "${lidStateFile}" 2>/dev/null; then
          ${setBacklight} off
        fi
      '';
    };
  };

  # Apple MacBookAir5,1 battery charge ceiling (80% via SMC BCLM/BFCL).
  # Non-fatal ('-') so activation never breaks if SMC is temporarily busy.
  boot.kernelModules = [ "applesmc" "coretemp" ];
  environment.systemPackages = [ macbookChargeLimit ];

  systemd.services.macbook-charge-limit = {
    description = "Cap MacBook Air battery charge at 80% for plugged-in server use";
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "-${macbookChargeLimit}/bin/macbook-charge-limit set 80";
    };
  };

  # Keep MacBookAir5,1 thermals controlled during 24/7 media streaming/transcoding.
  services.mbpfan.enable = true;

  # Compressed in-RAM swap gives 3.7 GiB RAM host breathing room for media stack.
  zramSwap = {
    enable = true;
    memoryPercent = 50;
  };
}

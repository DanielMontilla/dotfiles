{
  config,
  pkgs,
  lib,
  ...
}:

let
  mediaRoot = "/mnt/media";
  vpnNsIp = "10.200.10.2";
  vpnHostIp = "10.200.10.1";

  bazarrPython = pkgs.python3.withPackages (p: [ p.pyyaml ]);
  bazarrPatchConfig = pkgs.writeShellScript "bazarr-patch-config" ''
    set -eu
    CFG_DIR="${config.services.bazarr.dataDir}/config"
    CFG_FILE="$CFG_DIR/config.yaml"
    mkdir -p "$CFG_DIR"
    ${bazarrPython}/bin/python3 - "$CFG_FILE" <<'PY'
import os, sys, yaml

path = sys.argv[1]
data = {}
if os.path.exists(path) and os.path.getsize(path) > 0:
    with open(path, "r", encoding="utf-8") as f:
        loaded = yaml.safe_load(f)
        if isinstance(loaded, dict):
            data = loaded

general = data.setdefault("general", {})
if not isinstance(general, dict):
    general = {}
    data["general"] = general

general["base_url"] = "/bazarr"
general["ip"] = "127.0.0.1"

tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    yaml.safe_dump(data, f, sort_keys=False)
os.replace(tmp, path)
PY
  '';
in
{
  # Intel Ivy Bridge (HD Graphics 4000) VA-API hardware transcoding for Jellyfin.
  # Uses legacy intel-vaapi-driver (i965); intel-media-driver is Broadwell+.
  hardware.graphics = {
    enable = true;
    extraPackages = with pkgs; [
      intel-vaapi-driver
      libvdpau-va-gl
    ];
  };
  environment.systemPackages = with pkgs; [ libva-utils ];

  # --- Media Server: Jellyfin ---
  services.jellyfin = {
    enable = true;
    group = "media";
    openFirewall = false;
  };
  users.users.jellyfin.extraGroups = [ "render" "video" ];
  systemd.services.jellyfin = {
    after = [ "mnt-media.mount" "media-dirs-init.service" ];
    environment.LIBVA_DRIVER_NAME = "i965";
  };

  # --- Request & Search UI: Jellyseerr ---
  services.jellyseerr = {
    enable = true;
    port = 5055;
    openFirewall = false;
  };
  systemd.services.jellyseerr.environment.HOST = "127.0.0.1";

  # --- Media Automation: Sonarr, Radarr, Prowlarr, Bazarr (No Audiobook Apps) ---
  services.sonarr = {
    enable = true;
    group = "media";
    openFirewall = false;
    settings.server = {
      bindaddress = "127.0.0.1";
      port = 8989;
      urlbase = "/sonarr";
    };
  };
  systemd.services.sonarr.after = [ "mnt-media.mount" "media-dirs-init.service" ];

  services.radarr = {
    enable = true;
    group = "media";
    openFirewall = false;
    settings.server = {
      bindaddress = "127.0.0.1";
      port = 7878;
      urlbase = "/radarr";
    };
  };
  systemd.services.radarr.after = [ "mnt-media.mount" "media-dirs-init.service" ];

  services.prowlarr = {
    enable = true;
    openFirewall = false;
    settings.server = {
      bindaddress = "127.0.0.1";
      port = 9696;
      urlbase = "/prowlarr";
    };
  };

  services.bazarr = {
    enable = true;
    group = "media";
    listenPort = 6767;
    openFirewall = false;
  };
  systemd.services.bazarr = {
    after = [ "mnt-media.mount" "media-dirs-init.service" ];
    preStart = "${bazarrPatchConfig}";
  };

  # --- Download Client: qBittorrent (strictly confined inside 'vpn' netns) ---
  services.qbittorrent = {
    enable = true;
    group = "media";
    webuiPort = 8080;
    openFirewall = false;
    serverConfig = {
      LegalNotice.Accepted = true;
      BitTorrent.Session = {
        DefaultSavePath = "${mediaRoot}/downloads/complete";
        TempPathEnabled = true;
        TempPath = "${mediaRoot}/downloads/incomplete";
        # Defense-in-depth inside the VPN namespace: bind explicitly to wg-us-mia.
        Interface = "wg-us-mia";
        InterfaceName = "wg-us-mia";
        QueueingSystemEnabled = true;
        MaxActiveDownloads = 3;
        MaxActiveUploads = 4;
        MaxActiveTorrents = 8;
        MaxConnections = 250;
        MaxConnectionsPerTorrent = 80;
        # Gentle seeding cap to avoid long-term space duplication while drive is exFAT.
        GlobalMaxRatio = 1.0;
        GlobalMaxSeedingMinutes = 1440;
      };
      Preferences.WebUI = {
        Address = vpnNsIp;
        HostHeaderValidation = false;
        CSRFProtection = false;
        ReverseProxySupportEnabled = true;
        TrustedReverseProxiesList = vpnHostIp;
        AuthSubnetWhitelistEnabled = true;
        AuthSubnetWhitelist = "${vpnHostIp}/32, 127.0.0.1/32, 192.168.0.0/24";
        LocalHostAuth = false;
        UseUPnP = false;
      };
    };
  };

  # Bind qBittorrent directly to the isolated Surfshark WireGuard namespace & DNS.
  # ConditionPathIsMountPoint ensures it never downloads onto the root SSD if USB is unplugged.
  systemd.services.qbittorrent = {
    bindsTo = [ "vpn-us-mia.service" ];
    after = [ "vpn-us-mia.service" "mnt-media.mount" "media-dirs-init.service" ];
    wants = [ "media-dirs-init.service" ];
    unitConfig = {
      ConditionPathIsMountPoint = mediaRoot;
    };
    serviceConfig = {
      NetworkNamespacePath = "/var/run/netns/vpn";
      BindReadOnlyPaths = [ "/etc/netns/vpn/resolv.conf:/etc/resolv.conf" ];
    };
  };
}

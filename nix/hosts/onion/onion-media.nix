{
  config,
  pkgs,
  ...
}:

let
  appDir = "/home/daniel/dotfiles/tools/onion-media";
in
{
  # Production systemd service for the Onion Media web app (TanStack Start + SolidJS 2.0 + Effect v4).
  # Runs in the host network namespace (zero P2P traffic; talks to VPN-confined qBittorrent at 10.200.10.2:8080)
  # and is reverse-proxied by Caddy on port 80 (http://192.168.0.187/).
  systemd.services.onion-media = {
    description = "Onion Media web UI and HLS streaming server";
    after = [
      "network-online.target"
      "mnt-media.mount"
      "media-dirs-init.service"
      "qbittorrent.service"
      "prowlarr.service"
      "media-provision.service"
    ];
    wants = [
      "network-online.target"
      "qbittorrent.service"
      "prowlarr.service"
    ];
    wantedBy = [ "multi-user.target" ];
    unitConfig = {
      ConditionPathExists = "${appDir}/dist/server/server.js";
    };
    environment = {
      NODE_ENV = "production";
      HOST = "0.0.0.0";
      PORT = "3000";
      MEDIA_ROOT = "/mnt/media";
      QBT_URL = "http://10.200.10.2:8080";
      PROWLARR_URL = "http://127.0.0.1:9696/prowlarr";
      PROWLARR_KEY_FILE = "/var/lib/media-provision/prowlarr.key";
      FFMPEG_BIN = "${pkgs.jellyfin-ffmpeg}/bin/ffmpeg";
      FFPROBE_BIN = "${pkgs.jellyfin-ffmpeg}/bin/ffprobe";
      LIBVA_DRIVER_NAME = "i965";
      LIBVA_DRIVERS_PATH = "/run/opengl-driver/lib/dri";
    };
    serviceConfig = {
      Type = "simple";
      User = "daniel";
      Group = "media";
      SupplementaryGroups = [ "render" "video" ];
      WorkingDirectory = appDir;
      ExecStart = "${pkgs.nodejs_22}/bin/node ${appDir}/server.mjs";
      Restart = "on-failure";
      RestartSec = "5s";
    };
  };
}

{
  config,
  pkgs,
  lib,
  ...
}:

let
  mediaRoot = "/mnt/media";
  mediaGid = 990;
in
{
  # Native kernel exFAT driver + userspace diagnostics (fsck.exfat, exfatlabel).
  boot.supportedFilesystems = [ "exfat" ];
  environment.systemPackages = with pkgs; [ exfatprogs ];

  # Shared group across Jellyfin, *arr apps, Bazarr, qBittorrent, and daniel.
  # Fixed GID matches the exFAT mount option below so permissions work cleanly
  # (including inside qbittorrent's PrivateUsers namespace).
  users.groups.media = {
    gid = mediaGid;
  };
  users.users.daniel.extraGroups = [ "media" ];

  # External 8 TB (7.3 TiB) Seagate Expansion USB HDD (sdb2, exFAT, UUID 00F6-D35D).
  # Mounted as exFAT to preserve any existing files; nofail + timeout ensure
  # onion still boots and SSH stays reachable if the USB drive is unplugged.
  fileSystems.${mediaRoot} = {
    device = "/dev/disk/by-uuid/00F6-D35D";
    fsType = "exfat";
    options = [
      "nofail"
      "x-systemd.device-timeout=15s"
      "uid=0"
      "gid=${toString mediaGid}"
      "dmask=0002"
      "fmask=0002"
      "iocharset=utf8"
    ];
  };

  # Non-destructive media folder structure under /mnt/media:
  #   downloads/{incomplete,complete/{movies,tv}}  -> qBittorrent staging & category targets
  #   cache/stremio/{,tmp}                         -> Stremio streaming server rolling cache & HLS scratch
  #   staging/{subtitles,dubs}                     -> workspace for manual sub packs / external audio tracks
  #   library/{movies,tv}                          -> Jellyfin libraries (subtitles & dubs live next to media)
  # ConditionPathIsMountPoint prevents writing to the root SSD if the USB drive is disconnected.
  systemd.services.media-dirs-init = {
    description = "Ensure media directory layout exists on mounted external drive";
    after = [ "mnt-media.mount" ];
    wantedBy = [ "multi-user.target" ];
    unitConfig = {
      ConditionPathIsMountPoint = mediaRoot;
    };
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = pkgs.writeShellScript "media-dirs-init" ''
        set -eu
        mkdir -p \
          "${mediaRoot}/downloads/incomplete" \
          "${mediaRoot}/downloads/complete/movies" \
          "${mediaRoot}/downloads/complete/tv" \
          "${mediaRoot}/cache/stremio/tmp" \
          "${mediaRoot}/staging/subtitles" \
          "${mediaRoot}/staging/dubs" \
          "${mediaRoot}/library/movies" \
          "${mediaRoot}/library/tv"
      '';
    };
  };
}

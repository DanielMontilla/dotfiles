{
  config,
  pkgs,
  lib,
  ...
}:

let
  lanInterface = "wlp2s0b1";
  lanIp = "192.168.0.187";
  vpnNsIp = "10.200.10.2";

  # Extra single-label .local aliases published alongside avahi's native
  # hostName ("montilla" -> montilla.local).
  mdnsAliases = [
    "requests.local"
  ];

  avahiAliasScript = pkgs.writeShellScript "avahi-lan-aliases" ''
    set -eu
    PIDS=()
    CURRENT_IP=""

    stop_publishers() {
      for pid in "''${PIDS[@]}"; do
        kill "$pid" 2>/dev/null || true
      done
      PIDS=()
    }
    trap stop_publishers EXIT INT TERM

    while true; do
      NEW_IP=$(${pkgs.iproute2}/bin/ip -4 -o addr show dev "${lanInterface}" scope global 2>/dev/null \
        | ${pkgs.gawk}/bin/awk 'NR==1 { split($4, a, "/"); print a[1] }') || true

      if [ -n "$NEW_IP" ] && [ "$NEW_IP" != "$CURRENT_IP" ]; then
        stop_publishers
        CURRENT_IP="$NEW_IP"
        for name in ${lib.concatStringsSep " " (map lib.escapeShellArg mdnsAliases)}; do
          ${pkgs.avahi}/bin/avahi-publish -a -R "$name" "$CURRENT_IP" &
          PIDS+=("$!")
        done
      fi
      sleep 15
    done
  '';
in
{
  # LAN-only local DNS (dnsmasq) for `montilla.media` and `*.montilla.media`
  # (e.g. http://montilla.media and http://requests.montilla.media).
  # Point your router's DHCP Primary DNS to 192.168.0.187 (Secondary: 1.1.1.1)
  # so every phone, TV, Windows PC, and Mac on the Wi-Fi resolves *.montilla.media
  # reliably without mDNS/.local quirks.
  services.dnsmasq = {
    enable = true;
    resolveLocalQueries = false; # keep onion's own NetworkManager + Tailscale DNS untouched
    settings = {
      interface = lanInterface;
      bind-dynamic = true;
      no-hosts = true;
      no-resolv = true;
      server = [
        "1.1.1.1"
        "9.9.9.9"
      ];
      address = [ "/montilla.media/${lanIp}" ];
    };
  };

  # LAN-only mDNS responder advertising `montilla.local` natively as a zero-router backup.
  # Linux hostname stays `onion`; SSH and Tailscale are unaffected.
  services.avahi = {
    enable = true;
    hostName = "montilla";
    domainName = "local";
    ipv4 = true;
    ipv6 = false;
    nssmdns4 = true;
    openFirewall = false;
    allowInterfaces = [ lanInterface ];
    publish = {
      enable = true;
      addresses = true;
      domain = true;
      userServices = true;
      workstation = true;
    };
    extraServiceFiles = {
      montilla-http = ''
        <?xml version="1.0" standalone='no'?>
        <!DOCTYPE service-group SYSTEM "avahi-service.dtd">
        <service-group>
          <name>Montilla Media</name>
          <service>
            <type>_http._tcp</type>
            <port>80</port>
          </service>
        </service-group>
      '';
    };
  };

  systemd.services.avahi-lan-aliases = {
    description = "Publish requests.local mDNS alias on LAN";
    after = [ "avahi-daemon.service" "network-online.target" ];
    requires = [ "avahi-daemon.service" ];
    wants = [ "network-online.target" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "simple";
      ExecStart = avahiAliasScript;
      Restart = "always";
      RestartSec = "5s";
    };
  };

  # Ensure local lookups on onion itself resolve cleanly without hitting external DNS.
  networking.hosts."127.0.0.1" = [
    "montilla.media"
    "requests.montilla.media"
    "montilla.local"
  ] ++ mdnsAliases;

  # LAN-only Caddy reverse proxy (clean portless URLs on port 80; Tailscale untouched).
  services.caddy = {
    enable = true;
    globalConfig = ''
      auto_https off
    '';

    virtualHosts."http://requests.montilla.media, http://requests.local" = {
      extraConfig = ''
        reverse_proxy 127.0.0.1:5055
      '';
    };

    virtualHosts."http://montilla.media, http://montilla.local, http://onion.local, http://:80" = {
      extraConfig = ''
        handle /sonarr* {
          reverse_proxy 127.0.0.1:8989
        }

        handle /radarr* {
          reverse_proxy 127.0.0.1:7878
        }

        handle /prowlarr* {
          reverse_proxy 127.0.0.1:9696
        }

        handle /bazarr* {
          reverse_proxy 127.0.0.1:6767
        }

        redir /qbt /qbt/ 308
        handle_path /qbt/* {
          reverse_proxy ${vpnNsIp}:8080 {
            header_up Host ${vpnNsIp}:8080
            header_up Referer ""
            header_up Origin ""
          }
        }

        handle {
          reverse_proxy 127.0.0.1:8096
        }
      '';
    };
  };

  # Open DNS (53), HTTP (80), and mDNS (5353/udp) ONLY on LAN Wi-Fi (NOT Tailscale).
  networking.firewall.interfaces.${lanInterface} = {
    allowedTCPPorts = [ 53 80 ];
    allowedUDPPorts = [ 53 5353 ];
  };
}

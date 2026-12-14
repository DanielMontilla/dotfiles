{
  config,
  ...
}:

let
  lanInterface = "wlp2s0b1";
  vpnNsIp = "10.200.10.2";
in
{
  # Minimal LAN-only Caddy reverse proxy (plain IP URLs on 192.168.0.187; no custom DNS/mDNS).
  # Needed to serve Stremio Web static files and bridge LAN HTTP into the VPN-isolated
  # network namespace (qBittorrent + Stremio streaming server). Tailscale is untouched.
  services.caddy = {
    enable = true;
    globalConfig = ''
      auto_https off
    '';

    # Stremio Web UI + local ES/EN addon & setup page (http://192.168.0.187:8000)
    virtualHosts."http://:8000" = {
      extraConfig = ''
        handle /addon* {
          reverse_proxy 127.0.0.1:7000
        }

        handle /setup* {
          reverse_proxy 127.0.0.1:7000
        }

        handle {
          root * ${config.onion.stremio.webRoot}
          @index path / /index.html
          header @index Cache-Control "no-cache"
          try_files {path} /index.html
          file_server
        }
      '';
    };

    # Stremio streaming server inside VPN netns (http://192.168.0.187:11470)
    virtualHosts."http://:11470" = {
      extraConfig = ''
        reverse_proxy ${vpnNsIp}:11470 {
          flush_interval -1
        }
      '';
    };

    # Onion Media web app + Prowlarr + qBittorrent on port 80 (http://192.168.0.187)
    virtualHosts."http://:80" = {
      extraConfig = ''
        handle /prowlarr* {
          reverse_proxy 127.0.0.1:9696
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
          reverse_proxy 127.0.0.1:3000 {
            flush_interval -1
          }
        }
      '';
    };
  };

  # Open HTTP (80), Onion Media dev/MVP (3000), Stremio Web (8000), and Stremio HTTP/HTTPS (11470/12470)
  # ONLY on LAN Wi-Fi (NOT Tailscale).
  networking.firewall.interfaces.${lanInterface} = {
    allowedTCPPorts = [ 80 3000 8000 11470 12470 ];
  };
}

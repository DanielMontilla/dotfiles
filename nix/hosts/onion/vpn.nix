{
  config,
  pkgs,
  lib,
  ...
}:

let
  # Surfshark WireGuard parameters from /home/daniel/vpn/us-mia.conf.
  # Private key stays out-of-band on disk at /home/daniel/vpn/surfshark.key
  # (following olimar/louie convention: never in git or Nix store).
  netns = "vpn";
  wgIface = "wg-us-mia";
  wgAddress = "10.14.0.2/16";
  wgPeerPublicKey = "KvJ/jtWb8BsBI85OcZnOIJu9kfh12mCMR4cejWFpDCc=";
  wgEndpointHost = "us-mia.prod.surfshark.com";
  wgEndpointPort = "51820";
  wgDns = [
    "162.252.172.57"
    "149.154.159.92"
  ];
  keyFile = "/home/daniel/vpn/surfshark.key";

  # Point-to-point veth link ONLY for local host <-> VPN-netns WebUI/API access.
  # No default route via vpn-host and no NAT/forwarding on host -> kernel-level kill-switch.
  vethHost = "vpn-host";
  vethNs = "vpn-ns";
  hostIp = "10.200.10.1";
  nsIp = "10.200.10.2";
  # Loopback alias inside vpn netns so stremio-server's internal ffprobe/ffmpeg
  # calls to http://192.168.0.187:11470/... (and :12470) reach itself locally
  # instead of blackholing out wg-us-mia.
  lanLoopbackIp = "192.168.0.187";

  ip = "${pkgs.iproute2}/bin/ip";
  wg = "${pkgs.wireguard-tools}/bin/wg";
  sysctl = "${pkgs.procps}/bin/sysctl";
  iptables = "${pkgs.iptables}/bin/iptables";

  vpnUp = pkgs.writeShellScript "vpn-us-mia-up" ''
    set -euo pipefail

    if [ ! -r "${keyFile}" ]; then
      echo "vpn-us-mia: missing private key at ${keyFile}" >&2
      exit 1
    fi

    # Resolve WireGuard endpoint in host namespace (retry briefly while Wi-Fi/DHCP settles).
    ENDPOINT_IP=""
    for _ in $(seq 1 15); do
      ENDPOINT_IP=$(${pkgs.glibc.getent}/bin/getent ahostsv4 "${wgEndpointHost}" | ${pkgs.gawk}/bin/awk 'NR==1 { print $1 }') || true
      if [ -n "$ENDPOINT_IP" ]; then
        break
      fi
      sleep 2
    done
    if [ -z "$ENDPOINT_IP" ]; then
      echo "vpn-us-mia: failed to resolve ${wgEndpointHost}" >&2
      exit 1
    fi

    # Clean up any leftover state from an unclean stop.
    ${ip} link del "${vethHost}" 2>/dev/null || true
    ${ip} link del "${wgIface}" 2>/dev/null || true
    ${ip} netns del "${netns}" 2>/dev/null || true

    # Dedicated resolv.conf (mode 0644 for qbittorrent PrivateUsers=true) using VPN DNS only.
    install -d -m 0755 "/etc/netns/${netns}"
    cat > "/etc/netns/${netns}/resolv.conf" <<'EOF'
    ${lib.concatMapStringsSep "\n" (d: "nameserver ${d}") wgDns}
    EOF
    chmod 0644 "/etc/netns/${netns}/resolv.conf"

    # Create isolated network namespace.
    ${ip} netns add "${netns}"

    # Create WireGuard interface in host netns so its encrypted outer UDP socket
    # stays bound to the host's routing table (Wi-Fi), then move it into netns 'vpn'.
    ${ip} link add "${wgIface}" type wireguard
    ${wg} set "${wgIface}" \
      private-key "${keyFile}" \
      peer "${wgPeerPublicKey}" \
      endpoint "$ENDPOINT_IP:${wgEndpointPort}" \
      allowed-ips "0.0.0.0/0" \
      persistent-keepalive 25
    ${ip} link set "${wgIface}" netns "${netns}"

    # Disable IPv6 inside the VPN namespace so traffic cannot leak over IPv6.
    ${ip} netns exec "${netns}" ${sysctl} -w net.ipv6.conf.all.disable_ipv6=1 >/dev/null
    ${ip} netns exec "${netns}" ${sysctl} -w net.ipv6.conf.default.disable_ipv6=1 >/dev/null

    # Bring up loopback and WireGuard as the ONLY default route in the namespace.
    ${ip} -n "${netns}" link set lo up
    ${ip} -n "${netns}" addr add "${lanLoopbackIp}/32" dev lo
    ${ip} -n "${netns}" addr add "${wgAddress}" dev "${wgIface}"
    ${ip} -n "${netns}" link set "${wgIface}" up
    ${ip} -n "${netns}" route add default dev "${wgIface}"

    # Local-only veth pair for host services (Caddy, Sonarr, Radarr) to reach VPN-confined apps.
    ${ip} link add "${vethHost}" type veth peer name "${vethNs}"
    ${ip} link set "${vethNs}" netns "${netns}"
    ${ip} addr add "${hostIp}/30" dev "${vethHost}"
    ${ip} link set "${vethHost}" up
    ${ip} -n "${netns}" addr add "${nsIp}/30" dev "${vethNs}"
    ${ip} -n "${netns}" link set "${vethNs}" up

    # Defense-in-depth inside VPN netns: block inbound access from the WireGuard tunnel
    # to local WebUI/streaming control ports (only host <-> veth is permitted).
    ${ip} netns exec "${netns}" ${iptables} -A INPUT -i "${wgIface}" -p tcp --dport 8080 -j DROP
    ${ip} netns exec "${netns}" ${iptables} -A INPUT -i "${wgIface}" -p tcp --dport 11470 -j DROP
    ${ip} netns exec "${netns}" ${iptables} -A INPUT -i "${wgIface}" -p tcp --dport 12470 -j DROP
  '';

  vpnDown = pkgs.writeShellScript "vpn-us-mia-down" ''
    set -u
    ${ip} link del "${vethHost}" 2>/dev/null || true
    ${ip} -n "${netns}" link del "${wgIface}" 2>/dev/null || true
    ${ip} link del "${wgIface}" 2>/dev/null || true
    ${ip} netns del "${netns}" 2>/dev/null || true
  '';

  vpnCheck = pkgs.writeShellScriptBin "vpn-check" ''
    set -eu
    echo "=== Host public IP ==="
    ${pkgs.curl}/bin/curl -4 -sS --max-time 8 https://ifconfig.me || echo "(host curl failed)"
    echo ""
    echo "=== VPN namespace (${netns}) public IP ==="
    ${ip} netns exec "${netns}" ${pkgs.curl}/bin/curl -4 -sS --max-time 8 https://ifconfig.me || echo "(vpn curl failed)"
    echo ""
    echo "=== VPN namespace routes ==="
    ${ip} -n "${netns}" route show
    echo "=== WireGuard handshake ==="
    ${ip} netns exec "${netns}" ${wg} show "${wgIface}"
  '';
in
{
  environment.systemPackages = [
    pkgs.wireguard-tools
    vpnCheck
  ];

  # Defense-in-depth on host firewall: never forward traffic out of vpn-host
  # even if ip_forward is ever enabled later.
  networking.firewall.extraCommands = ''
    iptables -C FORWARD -i ${vethHost} -j DROP 2>/dev/null || iptables -I FORWARD 1 -i ${vethHost} -j DROP
  '';
  networking.firewall.extraStopCommands = ''
    iptables -D FORWARD -i ${vethHost} -j DROP 2>/dev/null || true
  '';

  systemd.services.vpn-us-mia = {
    description = "Surfshark WireGuard (us-mia) isolated network namespace";
    after = [ "network-online.target" "nss-lookup.target" ];
    wants = [ "network-online.target" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = vpnUp;
      ExecStop = vpnDown;
      Restart = "on-failure";
      RestartSec = "10s";
    };
  };
}

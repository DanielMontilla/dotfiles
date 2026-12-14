# Stremio on onion

**Instant torrent streaming with pre-play Audio/Dub (`🇲🇽 LAT` / `🇪🇸 ESP` / `Dual` / `🇬🇧 EN`) and Subtitle (`ES` / `EN`) badges, with 100% of P2P traffic confined to `onion`'s Surfshark WireGuard VPN namespace.**

Time: ~3 minutes (after `nixos-rebuild switch`).

## LAN URLs

| Service | URL | Notes |
|---|---|---|
| Stremio Web UI | `http://192.168.0.187:8000` | Auto-points browsers to `http://192.168.0.187:11470/` |
| Setup & Status Page | `http://192.168.0.187:8000/setup` | Live server check + 1-click links |
| Onion ES/EN + Subs Addon | `http://192.168.0.187:8000/addon/manifest.json` | Syncs to all devices via Stremio account |
| Streaming Server (HTTP) | `http://192.168.0.187:11470/` | Proxied into `vpn` netns (`10.200.10.2:11470`) |
| Streaming Server (HTTPS) | `https://192-168-0-187.<hash>.stremio.rocks:12470` | Optional, for Apple TV / iOS if ATS requires HTTPS |

*(Jellyfin stays on `http://192.168.0.187`, Jellyseerr on `http://192.168.0.187:5055`. All ports are LAN-only on `wlp2s0b1`; Tailscale is untouched.)*

## What Is Declarative vs. Per-Device

**Handled declaratively by NixOS ([stremio.nix](../nix/hosts/onion/stremio.nix)):**
- `stremio-server` strictly inside `/var/run/netns/vpn` (`BindsTo=vpn-us-mia.service`, `ConditionPathIsMountPoint=/mnt/media`), 64 GiB rolling cache on `/mnt/media/cache/stremio`, `i965` VA-API (`transcodeMaxWidth=1920`), `NO_CORS=1`.
- `stremio-web` pre-patched to default LAN browsers to `http://192.168.0.187:11470/`.
- `onion-stremio-addon` searches **both Torrentio and your local Prowlarr** (all of Radarr/Sonarr's live indexers, using `/var/lib/media-provision/prowlarr.key` exported by `media-provision.service`), serving balanced Dual / EN / LAT / ESP streams + live ES/EN subtitle counts + HD 4000 codec badges, with automatic `⚠️ 4K` / `⚠️ CAM/TS` fallback for brand-new releases.
- **Optional:** automatic Stremio account addon sync + weekly `*.stremio.rocks:12470` HTTPS cert renewal via `stremio-provision.service` when `~/vpn/stremio.json` exists.

**One-time per client device (cannot be pushed remotely by Stremio):**
- Signing into your Stremio account on each TV/phone/browser.
- Setting the **Streaming Server URL** on native TV/phone apps so torrenting runs on `onion` (inside Surfshark VPN) instead of the client device.

## Setup Steps

### 1. Declarative Account Addon Sync + HTTPS Cert (Optional, Recommended)

*(Note: Stremio's Android TV / Fire TV app requires a free Stremio account to sync add-ons—Guest mode cannot install custom add-ons. A throwaway email works fine; Stremio's cloud only stores your add-on list, while all streaming runs locally on `onion`.)*

On `onion`, create `~/vpn/stremio.json` out-of-band (never committed to git or Nix store):

**Fish (recommended on `onion` — keeps password out of shell history):**
```fish
mkdir -p ~/vpn
read -P "Stremio email: " email
read -s -P "Stremio password: " pass
python3 -c 'import json, os, sys; p=os.path.expanduser("~/vpn/stremio.json"); open(p, "w").write(json.dumps({"email": sys.argv[1], "password": sys.argv[2]}, indent=2) + "\n"); os.chmod(p, 0o600)' "$email" "$pass"
set -e email pass
```

**Bash:**
```bash
umask 077
cat > ~/vpn/stremio.json <<'EOF'
{
  "email": "your-stremio-email@example.com",
  "password": "your-stremio-password"
}
EOF
```

*(If your Stremio account uses Google/Apple SSO instead of email/password, put `{"authKey": "<key>"}` where `<key>` comes from `JSON.parse(localStorage.profile).auth.key` in Stremio Web DevTools.)*

Then run the provisioner (or it runs automatically on rebuild and weekly):

```bash
sudo systemctl start stremio-provision.service
journalctl -u stremio-provision.service -n 20 --no-pager
```

This automatically:
1. Installs **Onion Streams (ES/EN + Subs)** (`http://192.168.0.187:8000/addon/manifest.json`) into your Stremio account so it syncs to every device.
2. Provisions/renews Stremio's Let's Encrypt cert and prints your `https://192-168-0-187.<hash>.stremio.rocks:12470` URL.

> **Manual alternative (no `~/vpn/stremio.json`):** Open `http://192.168.0.187:8000/setup` in a LAN browser, click **1. Open Stremio Web (LAN)**, sign in, then click **2. Install Onion ES/EN + Subs Addon**. For HTTPS on iOS/tvOS, run `stremio-enable-https` on `onion`.

### 2. Configure Client Devices

- **Desktop / Laptop Browsers:**
  Open `http://192.168.0.187:8000` and sign in. No server URL setup needed (auto-configured over LAN HTTP with zero mixed-content errors).
- **Android TV / Google TV / Fire TV / Android Phone:**
  1. *(Fire TV only, if not in Appstore)*: Enable **Developer Options** (*Settings → My Fire TV → About* → click device name 7 times), install **Downloader**, enable **Install unknown apps** for it, and install **Stremio for Android TV (ARM APK)** from `stremio.com/downloads`. *(Note: Vega OS models like Fire TV Stick 4K Select cannot sideload APKs.)*
  2. Sign into your Stremio account (your Onion addon syncs automatically; hit **Addons → Sync Addons** or force-stop & reopen Stremio if the list doesn't show right away).
  3. Go to **Settings → Server → Streaming Server URL** and set:
     ```text
     http://192.168.0.187:11470/
     ```
  4. Confirm status shows **Online**. *(Important: without this, Android Stremio torrents directly on the TV/phone instead of through `onion`'s VPN.)*
- **Apple TV (tvOS) / iPhone / iPad (iOS — Stremio Lite):**
  1. Sign into your Stremio account (install/sync addons via Stremio Web or step 1 above; Apple's Lite app hides in-app addon management).
  2. In **Settings → Streaming Server URL**, set `http://192.168.0.187:11470/`.
  3. If iOS/tvOS ATS requires HTTPS, use the `https://192-168-0-187.<hash>.stremio.rocks:12470` URL logged by `stremio-provision` (or `stremio-enable-https`).
  4. If an Apple device rejects `http://` LAN addon URLs, add the backup public HTTPS Torrentio + OpenSubtitles v3 URLs listed on `http://192.168.0.187:8000/setup`.

## Pre-Play Language & Hardware Badges

Every stream card from **Onion Streams (ES/EN + Subs)** shows:
- **Audio/Dub (no forced default):** `🇲🇽+🇬🇧 DUAL`, `🇪🇸+🇬🇧 DUAL`, `🇲🇽 LAT`, `🇪🇸 ESP`, `🇬🇧 EN`.
- **Subtitles (checked live on OpenSubtitles v3 + embedded hints):** `💬 Subs: 🇲🇽 LAT (N) · 🇪🇸 ES (N) · 🇬🇧 EN (N)`.
- **Intel Ivy Bridge (HD 4000) guidance:**
  - `✅ H.264` — best for browsers and VA-API (`i965`) hardware transcoding on `onion`.
  - `⚡ HEVC (TV/Phone)` — direct-plays cleanly on Apple TV, Android TV, iOS, and Android; avoid in desktop browsers where `onion` would software-transcode it.
  - `AV1`, `CAM/TS/SCR`, and `4K/Remux` releases are filtered out automatically.

## Controlling Downloads & Cache

Stremio uses its own built-in BitTorrent engine (`stremio-server`), **not** qBittorrent (which is only for Jellyseerr/Sonarr/Radarr library downloads).

Open **`http://192.168.0.187:8000/setup`** → **Downloads & Cache Control** to:
- See all active streams (live ↓/↑ speed, peers, disk usage) and previously cached titles on `/mnt/media/cache/stremio`.
- Click **Stop** (disconnects peers immediately, keeps cached file), **Delete** (stops stream + deletes cached files from disk), **Stop All**, or **Stop All & Clear Cache**.

## Verification & Troubleshooting

```bash
# Live active Stremio streams (speed, buffered MB, peers)
curl -s http://192.168.0.187:11470/stats.json | python3 -m json.tool

# Stop a specific stream or all streams via CLI
curl -s http://192.168.0.187:11470/<infoHash>/remove
curl -s http://192.168.0.187:11470/removeAll

# Check VPN kill-switch & public IP inside vpn netns
vpn-check

# Check Stremio services
systemctl status stremio-server onion-stremio-addon stremio-https-proxy.socket stremio-provision

# Verify stremio-server is reachable via veth & check active HTTPS cert domain
curl -s http://10.200.10.2:11470/settings | head -c 300
sudo cat /var/lib/stremio-server/httpsCert.json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("domain"), "expires:", d.get("notAfter"))'
```

- If `stremio-server` refuses to start, verify `/mnt/media` is mounted (`mountpoint /mnt/media`) and `vpn-us-mia.service` is active — both are intentional safety guards against SSD writes and VPN leaks.

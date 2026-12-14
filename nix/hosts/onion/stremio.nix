{
  config,
  pkgs,
  lib,
  ...
}:

let
  mediaRoot = "/mnt/media";
  cacheRoot = "${mediaRoot}/cache/stremio";
  cacheTmp = "${cacheRoot}/tmp";
  stateDir = "/var/lib/stremio-server";
  lanIp = "192.168.0.187";
  vpnNsIp = "10.200.10.2";

  # Official Stremio streaming server bundle (matches stremio-linux-shell 1.3.1).
  stremioServerJs = pkgs.fetchurl {
    pname = "stremio-server";
    version = "4.23.0";
    url = "https://dl.strem.io/server/v4.23.0/desktop/server.js";
    hash = "sha256-Cmnf2sbgiEW6w8M/6Jwl8UyMKZ2PK7J0RXZJWmDcQ+g=";
    meta.license = lib.licenses.unfree;
  };

  # Official pre-built Stremio Web v6.2.0 static UI, patched so LAN browsers
  # automatically default to onion's VPN-isolated streaming server over plain
  # LAN HTTP (avoiding web.stremio.com HTTPS -> HTTP mixed-content blocks).
  stremioWebZip = pkgs.fetchurl {
    pname = "stremio-web";
    version = "6.2.0";
    url = "https://github.com/Stremio/stremio-web/releases/download/v6.2.0/stremio-web.zip";
    hash = "sha256-x5WA1PNH/gZ0SUjn5jHv3o5AjzmGSJhjgE+TswAiUt0=";
  };

  stremioWeb = pkgs.stdenvNoCC.mkDerivation {
    pname = "stremio-web";
    version = "6.2.0";
    src = stremioWebZip;
    dontUnpack = true;
    nativeBuildInputs = [ pkgs.unzip pkgs.python3 ];

    installPhase = ''
      mkdir -p "$out"
      unzip -q "$src" -d work
      cp -r work/build/. "$out/"
      # Service worker is unused on plain LAN HTTP and would otherwise cache stale assets.
      rm -f "$out/service-worker.js" "$out/workbox-"*.js "$out/workbox-"*.js.map

      python3 - "$out" <<'PY'
import glob, os, sys

out_dir = sys.argv[1]
stream_expr = '(window.location.protocol+"//"+window.location.hostname+":11470/")'
tracks_expr = '(window.location.protocol+"//"+window.location.hostname+":11470/tracks/")'

main_files = glob.glob(os.path.join(out_dir, "*", "scripts", "main.js"))
assert len(main_files) == 1, f"Expected 1 main.js, found {main_files}"
main_js = main_files[0]
with open(main_js, "r", encoding="utf-8") as f:
    src = f.read()

old_default = 'DEFAULT_STREAMING_SERVER_URL:"http://127.0.0.1:11470/"'
assert old_default in src, "DEFAULT_STREAMING_SERVER_URL anchor missing in main.js"
src = src.replace(old_default, f'DEFAULT_STREAMING_SERVER_URL:{stream_expr}', 1)

old_tracks = 'fetch("http://127.0.0.1:11470/tracks/"'
assert old_tracks in src, "tracks endpoint anchor missing in main.js"
src = src.replace(old_tracks, f'fetch({tracks_expr}', 1)

with open(main_js, "w", encoding="utf-8") as f:
    f.write(src)

index_html = os.path.join(out_dir, "index.html")
with open(index_html, "r", encoding="utf-8") as f:
    html = f.read()

init_script = (
    "<script>(function(){"
    "try{"
    "if(sessionStorage.getItem('onion_srv_init'))return;"
    "var qs=new URLSearchParams(window.location.search);"
    "if(qs.has('streamingServerUrl'))return;"
    "var target=window.location.protocol+'//'+window.location.hostname+':11470/';"
    "var raw=localStorage.getItem('profile');"
    "var cur=\"\";"
    "if(raw){var p=JSON.parse(raw);cur=((p&&p.settings&&p.settings.streamingServerUrl)||\"\").trim();}"
    "if(!cur||cur.indexOf('127.0.0.1:11470')!==-1||cur.indexOf('localhost:11470')!==-1||cur.indexOf('montilla.media')!==-1||cur.indexOf('stream.local')!==-1){"
    "sessionStorage.setItem('onion_srv_init','1');"
    "qs.set('streamingServerUrl',target);"
    "window.location.replace(window.location.pathname+'?'+qs.toString()+window.location.hash);"
    "}"
    "}catch(e){}"
    "})();</script>"
)

anchor = "</head>"
assert anchor in html, "</head> anchor missing in index.html"
html = html.replace(anchor, init_script + anchor, 1)

with open(index_html, "w", encoding="utf-8") as f:
    f.write(html)
PY
    '';
  };

  # Declaratively seed/update stremio-server settings while preserving runtime-detected
  # VA-API transcode profiles and optional remoteHttps configuration.
  stremioPatchSettings = pkgs.writeShellScript "stremio-patch-settings" ''
    set -eu
    mkdir -p "${stateDir}" "${cacheRoot}" "${cacheTmp}"
    ${pkgs.python3}/bin/python3 - "${stateDir}/server-settings.json" "${cacheRoot}" <<'PY'
import json, os, sys

path, cache_root = sys.argv[1], sys.argv[2]
data = {}
if os.path.exists(path) and os.path.getsize(path) > 0:
    try:
        with open(path, "r", encoding="utf-8") as f:
            loaded = json.load(f)
            if isinstance(loaded, dict):
                data = loaded
    except Exception:
        data = {}

desired = {
    "cacheRoot": cache_root,
    "cacheSize": 68719476736,  # 64 GiB rolling cache on 8 TB external drive
    "btMaxConnections": 80,
    "btHandshakeTimeout": 20000,
    "btRequestTimeout": 4000,
    "btDownloadSpeedSoftLimit": 26214400,
    "btDownloadSpeedHardLimit": 36700160,
    "btMinPeersForStable": 5,
    "localAddonEnabled": False,
    "transcodeHardwareAccel": True,
    "transcodeMaxWidth": 1920,
}

changed = False
for k, v in desired.items():
    if data.get(k) != v:
        data[k] = v
        changed = True

if changed or not os.path.exists(path):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=4)
    os.replace(tmp, path)
PY
  '';

  # Local Stremio addon + LAN setup helper:
  # - Queries Torrentio (EN + ES-419 Latino + ES Castellano + Dual) and OpenSubtitles v3 in parallel.
  # - Displays clear pre-play audio/dub badges, live ES/EN subtitle counts, and Ivy Bridge HD 4000
  #   codec badges (H.264 preferred; AV1 / CAM / 4K remuxes filtered out).
  # - Balances Dual / English / Latino / Castellano options with no forced default language.
  # - Serves focused Spanish + English subtitles via Stremio's subtitles resource.
  # - Runs on host netns (HTTPS metadata APIs only, ZERO P2P traffic).
  onionStremioAddonScript = pkgs.writeScript "onion-stremio-addon" ''
    #!${pkgs.python3}/bin/python3
    import concurrent.futures
    import html
    import http.server
    import json
    import os
    import re
    import shutil
    import socketserver
    import threading
    import time
    import urllib.parse
    import urllib.request

    BIND_HOST = "127.0.0.1"
    BIND_PORT = 7000
    STREMIO_SERVER_URL = "http://${vpnNsIp}:11470"
    STREMIO_CACHE_DIR = "${cacheRoot}/stremio-cache"
    PROWLARR_URL = "http://127.0.0.1:9696/prowlarr"
    PROWLARR_KEY_FILE = "/var/lib/media-provision/prowlarr.key"
    CINEMETA_BASE = "https://v3-cinemeta.strem.io/meta"
    CACHE_LIMIT_BYTES = 68719476736
    INFOHASH_RE = re.compile(r"^[0-9a-f]{40}$")
    BTIH_RE = re.compile(r"btih:([0-9a-fA-F]{40})")

    TORRENTIO_BASE = (
        "https://torrentio.strem.fun/"
        "providers=yts,eztv,rarbg,1337x,thepiratebay,kickasstorrents,torrentgalaxy,"
        "magnetdl,nyaasi,cinecalidad,mejortorrent,wolfmax4k"
        "|language=latino,spanish"
    )
    OPENSUBS_BASE = "https://opensubtitles-v3.strem.io"

    TRACKER_SOURCES = [
        "tracker:udp://tracker.opentrackr.org:1337/announce",
        "tracker:udp://open.stealth.si:80/announce",
        "tracker:udp://tracker.torrent.eu.org:451/announce",
        "tracker:udp://exodus.desync.com:6969/announce",
        "tracker:udp://tracker.tiny-vps.com:6969/announce",
        "tracker:udp://open.demonii.com:1337/announce",
        "tracker:udp://tracker.openbittorrent.com:6969/announce",
        "tracker:udp://tracker.moeking.me:6969/announce",
        "tracker:http://tracker.opentrackr.org:1337/announce",
    ]

    STREAM_CACHE_TTL = 300
    SUBS_CACHE_TTL = 900
    _CACHE_LOCK = threading.Lock()
    _CACHE = {}
    _SOURCES_LOCK = threading.Lock()
    _STREAM_SOURCES = {}
    VIDEO_EXTS = (".mkv", ".mp4", ".avi", ".mov", ".m4v", ".webm", ".ts", ".m2ts")

    MANIFEST = {
        "id": "media.montilla.onion.streams",
        "version": "1.0.0",
        "name": "Onion Streams (ES/EN + Subs)",
        "description": (
            "Instant torrent streams with pre-play Audio/Dub (Latino, Castellano, Dual, English), "
            "live ES/EN subtitle badges, and Intel HD 4000 codec guidance."
        ),
        "resources": ["stream", "subtitles"],
        "types": ["movie", "series"],
        "idPrefixes": ["tt"],
        "catalogs": [],
        "behaviorHints": {
            "configurable": False,
            "configurationRequired": False,
        },
    }

    CAM_RE = re.compile(r"(?i)\b(cam|camrip|hdcam|hdts|hd-ts|telesync|telecine|dvdscr|screener|workprint)\b")
    AV1_RE = re.compile(r"(?i)\bav1\b")
    HEVC_RE = re.compile(r"(?i)\b(hevc|h\.?265|x265|10[-._ ]?bit)\b")
    H264_RE = re.compile(r"(?i)\b(h\.?264|x264|avc)\b")
    UHD_RE = re.compile(r"(?i)\b(2160p|4k|uhd)\b")
    RES_RE = re.compile(r"(?i)\b(2160p|1080p|720p|480p|4k)\b")
    REMUX_RE = re.compile(r"(?i)\b(remux|bdremux)\b")
    SOURCE_RE = re.compile(r"(?i)\b(bluray|blu-ray|web-dl|webdl|webrip|hdtv|dvdrip|brrip|bdrip|hdrip|microhd)\b")

    LATINO_RE = re.compile(
        r"(?i)\b(latino|latam|es[-._ ]?419|es[-._ ]?mx|es[-._ ]?la|spa[-._ ]?mx|spa[-._ ]?la|spa[-._ ]?lat|lat)\b"
    )
    CASTELLANO_RE = re.compile(r"(?i)\b(castellano|espanol|spanish|spa|esp|es[-._ ]?es)\b")
    DUAL_RE = re.compile(
        r"(?i)(dual[-._ ]?audio|\bdual\b|\bmulti\b|es[-._ /]?en|en[-._ /]?es|"
        r"ingles.*castellano|castellano.*ingles|ingles.*latino|latino.*ingles)"
    )
    EMBED_SUBS_RE = re.compile(r"(?i)(\+subs?|multisub|subtitul|\bsubs\b)")
    LATINO_SUB_RE = re.compile(r"(?i)(latino|latam|latin|es[-._ ]?419|mx|ar|co|cl)")

    SEED_RE = re.compile(r"👤\s*(\d+)")
    SIZE_RE = re.compile(r"💾\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)", re.IGNORECASE)
    PROVIDER_RE = re.compile(r"⚙️\s*([^\n]+)")
    SIZE_MULT = {"KB": 1024, "MB": 1024**2, "GB": 1024**3, "TB": 1024**4}

    OTHER_LANG_FLAGS = ("🇷🇺", "🇫🇷", "🇩🇪", "🇮🇹", "🇵🇹", "🇧🇷", "🇵🇱", "🇹🇷", "🇮🇳", "🇸🇦", "🇨🇳", "🇰🇷", "🇺🇦", "🇳🇱", "🇸🇪", "🇨🇿", "🇭🇺", "🇷🇴", "🇬🇷")

    MAX_SIZE_BYTES = 18 * (1024**3)


    def fetch_json(url, ttl, timeout=10, extra_headers=None):
        now = time.time()
        with _CACHE_LOCK:
            hit = _CACHE.get(url)
            if hit and (now - hit[0]) < ttl:
                return hit[1]
        hdrs = {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) onion-stremio-addon/1.0",
            "Accept": "application/json",
        }
        if extra_headers:
            hdrs.update(extra_headers)
        req = urllib.request.Request(url, headers=hdrs)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        with _CACHE_LOCK:
            _CACHE[url] = (now, data)
            if len(_CACHE) > 512:
                oldest = min(_CACHE, key=lambda k: _CACHE[k][0])
                _CACHE.pop(oldest, None)
        return data


    def fmt_size_str(size_bytes):
        if not size_bytes or size_bytes <= 0:
            return ""
        if size_bytes >= 1024**3:
            return f"{size_bytes / (1024**3):.2f} GB"
        if size_bytes >= 1024**2:
            return f"{size_bytes / (1024**2):.0f} MB"
        return f"{size_bytes / 1024:.0f} KB"


    def read_prowlarr_api_key():
        if not os.path.exists(PROWLARR_KEY_FILE):
            return None
        try:
            with open(PROWLARR_KEY_FILE, "r", encoding="utf-8") as f:
                val = f.read().strip()
            return val or None
        except OSError:
            return None


    def lookup_cinemeta_title(media_type, imdb_id):
        quoted = urllib.parse.quote(imdb_id, safe="")
        url = f"{CINEMETA_BASE}/{media_type}/{quoted}.json"
        try:
            data = fetch_json(url, ttl=86400, timeout=6)
            meta = (data or {}).get("meta") or {}
            name = (meta.get("name") or "").strip()
            year = str(meta.get("year") or meta.get("releaseInfo") or "").strip()
            m_yr = re.search(r"\b(19\d{2}|20\d{2})\b", year)
            return name, (m_yr.group(1) if m_yr else "")
        except Exception:
            return "", ""


    def title_matches_query(release_title, want_name, season_ep=None):
        norm_rel = re.sub(r"[^a-z0-9]+", " ", release_title.lower()).strip()
        tokens = [t for t in re.sub(r"[^a-z0-9]+", " ", want_name.lower()).split() if len(t) >= 2]
        if tokens:
            hits = sum(1 for t in tokens if t in norm_rel)
            if hits < max(1, (len(tokens) + 1) // 2):
                return False
        if season_ep is not None:
            s_num, e_num = season_ep
            ep_re = re.compile(rf"(?i)(?:s0*{s_num}\s*e0*{e_num}\b|\b0*{s_num}x0*{e_num}\b)")
            if not ep_re.search(release_title):
                return False
        return True


    def fetch_prowlarr_streams(media_type, media_id):
        api_key = read_prowlarr_api_key()
        if not api_key:
            return []
        parts = media_id.split(":")
        imdb_id = parts[0]
        season_ep = None
        if media_type == "series" and len(parts) >= 3 and parts[1].isdigit() and parts[2].isdigit():
            season_ep = (int(parts[1]), int(parts[2]))

        name, year = lookup_cinemeta_title(media_type, imdb_id)
        if not name:
            return []

        if season_ep is not None:
            s_num, e_num = season_ep
            query = f"{name} S{s_num:02d}E{e_num:02d}"
            cat = "5000"
        else:
            query = f"{name} {year}".strip()
            cat = "2000"

        qs = urllib.parse.urlencode({"query": query, "categories": cat, "type": "search"})
        url = f"{PROWLARR_URL}/api/v1/search?{qs}"
        try:
            results = fetch_json(url, ttl=STREAM_CACHE_TTL, timeout=9, extra_headers={"X-Api-Key": api_key})
        except Exception:
            return []
        if not isinstance(results, list):
            return []

        out = []
        for it in results:
            if not isinstance(it, dict):
                continue
            indexer = (it.get("indexer") or "Prowlarr").strip()
            if "torrentio" in indexer.lower():
                continue
            rel_title = (it.get("title") or "").strip()
            if not rel_title or not title_matches_query(rel_title, name, season_ep):
                continue

            ih = (it.get("infoHash") or "").strip().lower()
            magnet = (it.get("magnetUrl") or "").strip()
            if not ih:
                for cand in (magnet, it.get("guid") or "", it.get("downloadUrl") or ""):
                    m = BTIH_RE.search(str(cand))
                    if m:
                        ih = m.group(1).lower()
                        break
            if not INFOHASH_RE.match(ih):
                continue

            seeders = int(it.get("seeders") or 0)
            size_bytes = int(it.get("size") or 0)
            size_str = fmt_size_str(size_bytes)
            stats_parts = [f"👤 {seeders}"]
            if size_str:
                stats_parts.append(f"💾 {size_str}")
            stats_parts.append(f"⚙️ Prowlarr/{indexer}")

            extra_sources = []
            if magnet.startswith("magnet:?"):
                mqs = urllib.parse.parse_qs(urllib.parse.urlparse(magnet).query)
                for tr in mqs.get("tr") or []:
                    if tr:
                        extra_sources.append(f"tracker:{tr}")

            out.append({
                "name": "Prowlarr",
                "title": f"{rel_title}\n{' '.join(stats_parts)}",
                "infoHash": ih,
                "sources": extra_sources,
            })
        return out


    def fetch_opensubs(media_type, media_id, extra=None):
        quoted_id = urllib.parse.quote(media_id, safe=":")
        if extra:
            url = f"{OPENSUBS_BASE}/subtitles/{media_type}/{quoted_id}/{extra}.json"
        else:
            url = f"{OPENSUBS_BASE}/subtitles/{media_type}/{quoted_id}.json"
        try:
            data = fetch_json(url, ttl=SUBS_CACHE_TTL, timeout=8)
            return data.get("subtitles") or []
        except Exception:
            return []


    def summarize_subtitles(subs):
        es_lat = 0
        es_any = 0
        en_any = 0
        for s in subs:
            lang = str(s.get("lang") or "").lower()
            meta = (s.get("subtitleFileName") or "") + " " + (s.get("releaseGroup") or "")
            if lang in ("spa", "es", "spn", "es-419", "es-es"):
                es_any += 1
                if LATINO_SUB_RE.search(meta):
                    es_lat += 1
            elif lang in ("eng", "en"):
                en_any += 1
        return {"es_lat": es_lat, "es": es_any, "en": en_any}


    def format_subs_line(sub_summary, has_embedded_subs):
        parts = []
        if sub_summary["es_lat"] > 0:
            parts.append(f"🇲🇽 LAT ({sub_summary['es_lat']})")
        if sub_summary["es"] > 0:
            parts.append(f"🇪🇸 ES ({sub_summary['es']})")
        if sub_summary["en"] > 0:
            parts.append(f"🇬🇧 EN ({sub_summary['en']})")
        if has_embedded_subs:
            parts.append("Embedded")
        if not parts:
            return "💬 Subs: None detected"
        return "💬 Subs: " + " · ".join(parts)


    def classify_stream(raw_stream, sub_summary, web_mode=False):
        info_hash = (raw_stream.get("infoHash") or "").strip().lower()
        if not info_hash or len(info_hash) < 32:
            return None

        raw_name = raw_stream.get("name") or ""
        raw_title = raw_stream.get("title") or ""
        hints = raw_stream.get("behaviorHints") or {}
        filename = hints.get("filename") or ""
        binge = hints.get("bingeGroup") or ""
        combined = f"{raw_name}\n{raw_title}\n{filename}\n{binge}"

        if AV1_RE.search(combined):
            return None

        lines = [ln.strip() for ln in raw_title.splitlines() if ln.strip()]
        if not lines:
            return None

        stats_idx = next((i for i, ln in enumerate(lines) if "👤" in ln or "💾" in ln), len(lines))
        title_lines = lines[:stats_idx]
        stats_line = lines[stats_idx] if stats_idx < len(lines) else ""
        flags_line = " ".join(lines[stats_idx + 1:]) if stats_idx + 1 < len(lines) else ""

        release = ""
        for cand in title_lines:
            if cand.lower() not in ("downloads", "download", "movies", "series", "peliculas"):
                release = cand
                break
        if not release:
            release = filename or title_lines[0]

        is_cam = bool(CAM_RE.search(combined))
        res_m = RES_RE.search(raw_name) or RES_RE.search(release)
        res = (res_m.group(1).lower() if res_m else "hd")
        is_uhd = res in ("4k", "2160p") or bool(UHD_RE.search(raw_name))
        is_remux = bool(REMUX_RE.search(combined))

        size_m = SIZE_RE.search(stats_line)
        size_bytes = 0
        size_str = ""
        if size_m:
            size_val = float(size_m.group(1))
            size_unit = size_m.group(2).upper()
            size_bytes = int(size_val * SIZE_MULT[size_unit])
            size_str = f"{size_m.group(1)} {size_unit}"
        if is_remux or size_bytes > MAX_SIZE_BYTES:
            return None

        # Keep 4K / CAM as fallback items so brand-new releases never show "No streams found"
        # when clean 1080p/720p releases haven't dropped yet.
        is_fallback = is_cam or is_uhd

        seed_m = SEED_RE.search(stats_line)
        seeders = int(seed_m.group(1)) if seed_m else 0

        prov_m = PROVIDER_RE.search(stats_line)
        provider = prov_m.group(1).strip() if prov_m else "Torrentio"

        # Codec classification for Ivy Bridge HD 4000 vs TV/phone direct play.
        is_hevc = bool(HEVC_RE.search(combined))
        is_h264 = bool(H264_RE.search(combined)) and not is_hevc
        if is_cam:
            codec_badge = "⚠️ CAM/TS"
            codec_rank = 0
        elif is_uhd:
            codec_badge = "⚠️ 4K (TV/Phone)"
            codec_rank = 0
        elif is_hevc:
            codec_badge = "⚡ HEVC (TV/Phone)"
            codec_rank = 1
        elif is_h264:
            codec_badge = "✅ H.264"
            codec_rank = 2
        else:
            codec_badge = "✅ H.264/Std"
            codec_rank = 2

        src_m = SOURCE_RE.search(combined)
        src_label = src_m.group(1).upper() if src_m else "WEB"

        # Audio / dub classification (neutral — keeps Dual, EN, LAT, ESP all visible).
        has_mx = "🇲🇽" in flags_line or bool(LATINO_RE.search(release))
        has_es = "🇪🇸" in flags_line or bool(CASTELLANO_RE.search(release))
        has_en_flag = "🇬🇧" in flags_line or "🇺🇸" in flags_line
        has_dual = "dual audio" in flags_line.lower() or bool(DUAL_RE.search(release))
        has_multi = "multi audio" in flags_line.lower()
        has_other_flag = any(fl in flags_line for fl in OTHER_LANG_FLAGS)

        if has_mx and has_es and (has_en_flag or has_dual or has_multi):
            bucket = "dual"
            short_badge = "🇲🇽+🇪🇸+🇬🇧 MULTI"
            audio_line = "🔊 Audio: 🇲🇽 Latino + 🇪🇸 Castellano + 🇬🇧 English"
            dual_bonus = 3
        elif has_mx and (has_en_flag or has_dual or has_multi):
            bucket = "dual"
            short_badge = "🇲🇽+🇬🇧 DUAL"
            audio_line = "🔊 Audio: 🇲🇽 Latino + 🇬🇧 English (Dual)"
            dual_bonus = 2
        elif has_es and (has_en_flag or has_dual or has_multi):
            bucket = "dual"
            short_badge = "🇪🇸+🇬🇧 DUAL"
            audio_line = "🔊 Audio: 🇪🇸 Castellano + 🇬🇧 English (Dual)"
            dual_bonus = 1
        elif has_mx:
            bucket = "lat"
            short_badge = "🇲🇽 LAT"
            audio_line = "🔊 Audio: 🇲🇽 Spanish (Latino)"
            dual_bonus = 0
        elif has_es:
            bucket = "esp"
            short_badge = "🇪🇸 ESP"
            audio_line = "🔊 Audio: 🇪🇸 Spanish (Castellano)"
            dual_bonus = 0
        elif has_other_flag and not has_en_flag:
            return None
        else:
            bucket = "en"
            short_badge = "🇬🇧 EN"
            audio_line = "🔊 Audio: 🇬🇧 English (Original)"
            dual_bonus = 0

        res_rank = {"1080p": 3, "720p": 2, "hd": 2, "480p": 1}.get(res, 1)
        has_embedded_subs = bool(EMBED_SUBS_RE.search(release))
        subs_line = format_subs_line(sub_summary, has_embedded_subs)

        meta_parts = [codec_badge, src_label, f"👤 {seeders}"]
        if size_str:
            meta_parts.append(f"💾 {size_str}")
        meta_parts.append(f"⚙️ {provider}")

        merged_sources = []
        for src in (raw_stream.get("sources") or []) + TRACKER_SOURCES + [f"dht:{info_hash}"]:
            if src and src not in merged_sources:
                merged_sources.append(src)
        with _SOURCES_LOCK:
            _STREAM_SOURCES[info_hash] = merged_sources
            if len(_STREAM_SOURCES) > 2048:
                _STREAM_SOURCES.pop(next(iter(_STREAM_SOURCES)), None)

        play_url = f"http://${lanIp}:8000/addon/play/{info_hash}"
        if raw_stream.get("fileIdx") is not None:
            play_url += f"?fileIdx={int(raw_stream['fileIdx'])}"

        res_display = "CAM" if is_cam else ("4K" if is_uhd else (res.upper() if res == "hd" else res))
        if web_mode:
            stream_obj = {
                "name": f"Onion · {res_display}\n{short_badge}",
                "description": f"{audio_line}\n{subs_line}\n🎞️ {' · '.join(meta_parts)}\n{release[:110]}",
                "infoHash": info_hash,
                "sources": merged_sources,
            }
            if "fileIdx" in raw_stream and raw_stream["fileIdx"] is not None:
                stream_obj["fileIdx"] = raw_stream["fileIdx"]
            if hints:
                stream_obj["behaviorHints"] = hints
        else:
            stream_obj = {
                "name": f"Onion · {res_display}\n{short_badge}",
                "description": f"{audio_line}\n{subs_line}\n🎞️ {' · '.join(meta_parts)}\n{release[:110]}",
                "url": play_url,
            }
            out_hints = dict(hints) if hints else {}
            out_hints["notWebReady"] = True
            stream_obj["behaviorHints"] = out_hints

        return {
            "bucket": bucket,
            "fallback": is_fallback,
            "fallback_rank": 1 if (is_uhd and not is_cam) else 0,
            "seeders": seeders,
            "sort_key": (
                1 if seeders > 0 else 0,
                dual_bonus,
                res_rank,
                codec_rank,
                min(seeders, 500),
            ),
            "infohash": info_hash,
            "file_idx": raw_stream.get("fileIdx"),
            "stream": stream_obj,
        }


    def get_streams(media_type, media_id, web_mode=False):
        quoted_id = urllib.parse.quote(media_id, safe=":")
        torrentio_url = f"{TORRENTIO_BASE}/stream/{media_type}/{quoted_id}.json"

        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            f_torrentio = pool.submit(fetch_json, torrentio_url, STREAM_CACHE_TTL, 10)
            f_prowlarr = pool.submit(fetch_prowlarr_streams, media_type, media_id)
            f_subs = pool.submit(fetch_opensubs, media_type, media_id, None)
            try:
                t_streams = (f_torrentio.result() or {}).get("streams") or []
            except Exception:
                t_streams = []
            try:
                p_streams = f_prowlarr.result() or []
            except Exception:
                p_streams = []
            subs = f_subs.result() or []

        raw_streams = t_streams + p_streams
        sub_summary = summarize_subtitles(subs)

        buckets = {"dual": [], "en": [], "lat": [], "esp": []}
        fallbacks = []
        seen = set()
        for raw in raw_streams:
            item = classify_stream(raw, sub_summary, web_mode=web_mode)
            if not item:
                continue
            dedup_key = (item["infohash"], item["file_idx"])
            if dedup_key in seen or (item["infohash"], None) in seen:
                continue
            seen.add(dedup_key)
            if item["fallback"]:
                fallbacks.append(item)
            else:
                buckets[item["bucket"]].append(item)

        limits = {"dual": 6, "en": 6, "lat": 5, "esp": 5}
        selected = []
        seeded_clean = 0
        for bname in ("dual", "en", "lat", "esp"):
            items = buckets[bname]
            seeded = [it for it in items if it["seeders"] > 0]
            seeded_clean += len(seeded)
            pool_items = seeded if seeded else items
            pool_items.sort(key=lambda x: x["sort_key"], reverse=True)
            selected.extend(it["stream"] for it in pool_items[:limits[bname]])

        # If a brand-new release has few/no clean 1080p/720p seeded streams yet,
        # include labeled 4K / CAM fallback streams instead of returning empty.
        if seeded_clean < 4 and fallbacks:
            fb_seeded = [it for it in fallbacks if it["seeders"] > 0]
            fb_pool = fb_seeded if fb_seeded else fallbacks
            fb_pool.sort(key=lambda x: (x["fallback_rank"], x["sort_key"]), reverse=True)
            selected.extend(it["stream"] for it in fb_pool[:8])

        return {"streams": selected}


    def get_subtitles(media_type, media_id, extra=None):
        subs = fetch_opensubs(media_type, media_id, extra)
        es_lat = []
        es_other = []
        en = []
        for s in subs:
            lang = str(s.get("lang") or "").lower()
            meta = (s.get("subtitleFileName") or "") + " " + (s.get("releaseGroup") or "")
            if lang in ("spa", "es", "spn", "es-419", "es-es"):
                if LATINO_SUB_RE.search(meta):
                    es_lat.append(s)
                else:
                    es_other.append(s)
            elif lang in ("eng", "en"):
                en.append(s)
        return {"subtitles": es_lat[:8] + es_other[:8] + en[:8]}


    def read_cached_torrent_name(cache_dir):
        meta_path = os.path.join(cache_dir, "cache")
        if not os.path.isfile(meta_path):
            return None
        try:
            with open(meta_path, "rb") as f:
                raw = f.read(262144)
            m = re.search(rb"4:name(\d+):", raw)
            if m:
                n = int(m.group(1))
                start = m.end()
                return raw[start:start + n].decode("utf-8", errors="replace").strip() or None
        except Exception:
            pass
        return None


    def dir_size_bytes(path):
        total = 0
        try:
            for root, _dirs, files in os.walk(path):
                for fn in files:
                    fp = os.path.join(root, fn)
                    try:
                        total += os.path.getsize(fp)
                    except OSError:
                        pass
        except OSError:
            pass
        return total


    def get_control_state():
        active = {}
        try:
            req = urllib.request.Request(f"{STREMIO_SERVER_URL}/stats.json", headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=4) as resp:
                loaded = json.loads(resp.read().decode("utf-8"))
                if isinstance(loaded, dict):
                    active = loaded
        except Exception:
            active = {}

        cached = {}
        total_cache_bytes = 0
        if os.path.isdir(STREMIO_CACHE_DIR):
            try:
                for entry in os.scandir(STREMIO_CACHE_DIR):
                    h = entry.name.lower()
                    if entry.is_dir() and INFOHASH_RE.match(h):
                        sz = dir_size_bytes(entry.path)
                        total_cache_bytes += sz
                        cached[h] = {
                            "sizeBytes": sz,
                            "name": read_cached_torrent_name(entry.path),
                            "mtime": entry.stat().st_mtime,
                        }
            except OSError:
                pass

        items = []
        for h in sorted(set(active.keys()) | set(cached.keys())):
            a = active.get(h)
            c = cached.get(h)
            name = (a or {}).get("name") or (c or {}).get("name") or h[:12]
            items.append({
                "hash": h,
                "name": name,
                "active": a is not None,
                "downloadSpeed": (a or {}).get("downloadSpeed") or 0,
                "uploadSpeed": (a or {}).get("uploadSpeed") or 0,
                "downloaded": (a or {}).get("downloaded") or 0,
                "peers": (a or {}).get("peers") or 0,
                "unchoked": (a or {}).get("unchoked") or 0,
                "cacheBytes": (c or {}).get("sizeBytes") or 0,
                "mtime": (c or {}).get("mtime") or 0,
            })

        items.sort(key=lambda x: (1 if x["active"] else 0, x["downloadSpeed"], x["mtime"]), reverse=True)
        return {
            "items": items,
            "totalCacheBytes": total_cache_bytes,
            "cacheLimitBytes": CACHE_LIMIT_BYTES,
        }


    def stop_stream_engine(info_hash=None):
        if info_hash:
            url = f"{STREMIO_SERVER_URL}/{info_hash}/remove"
        else:
            url = f"{STREMIO_SERVER_URL}/removeAll"
        try:
            urllib.request.urlopen(url, timeout=6).read()
            return True
        except Exception:
            return False


    def delete_cache_entry(info_hash):
        if not INFOHASH_RE.match(info_hash):
            return False
        stop_stream_engine(info_hash)
        target = os.path.join(STREMIO_CACHE_DIR, info_hash)
        if os.path.isdir(target):
            shutil.rmtree(target, ignore_errors=True)
        return True


    def clear_all_cache():
        stop_stream_engine(None)
        if os.path.isdir(STREMIO_CACHE_DIR):
            for entry in os.scandir(STREMIO_CACHE_DIR):
                if entry.is_dir() and INFOHASH_RE.match(entry.name.lower()):
                    shutil.rmtree(entry.path, ignore_errors=True)
        return True


    def ensure_torrent_stream_idx(info_hash, requested_idx=None):
        with _SOURCES_LOCK:
            sources = list(_STREAM_SOURCES.get(info_hash) or [])
        if not sources:
            sources = list(TRACKER_SOURCES) + [f"dht:{info_hash}"]
        payload = {
            "torrent": {"infoHash": info_hash},
            "guessFileIdx": requested_idx is None,
            "peerSearch": {
                "min": 40,
                "max": 150,
                "sources": sources,
            },
        }
        req = urllib.request.Request(
            f"{STREMIO_SERVER_URL}/{info_hash}/create",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception:
            stop_stream_engine(info_hash)
            return None

        files = data.get("files") or []
        if requested_idx is not None and 0 <= requested_idx < len(files):
            return requested_idx
        guessed = data.get("guessedFileIdx")
        if isinstance(guessed, int) and 0 <= guessed < len(files):
            return guessed
        video_cands = [
            (f.get("length") or 0, idx)
            for idx, f in enumerate(files)
            if str(f.get("name") or "").lower().endswith(VIDEO_EXTS)
        ]
        if video_cands:
            return max(video_cands)[1]
        if files:
            return max((f.get("length") or 0, idx) for idx, f in enumerate(files))[1]
        return 0


    def build_setup_html(host_header):
        host = (host_header or "${lanIp}:8000").split(":")[0]
        web_url = f"http://{host}:8000"
        srv_url = f"http://{host}:11470/"
        addon_url = f"{web_url}/addon/manifest.json"
        q_srv = urllib.parse.quote(srv_url, safe="")
        q_addon = urllib.parse.quote(addon_url, safe="")
        open_web_url = f"{web_url}/?streamingServerUrl={q_srv}"
        install_addon_url = f"{web_url}/#/addons?addon={q_addon}"
        backup_torrentio = (
            "https://torrentio.strem.fun/"
            "providers=yts,eztv,rarbg,1337x,thepiratebay,kickasstorrents,torrentgalaxy,"
            "magnetdl,nyaasi,cinecalidad,mejortorrent,wolfmax4k"
            "|language=latino,spanish|qualityfilter=4k,scr,cam,unknown/manifest.json"
        )
        e = html.escape
        return f"""<!doctype html>
    <html lang="en">
    <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Onion Stremio Downloads &amp; Setup</title>
    <style>
      body {{ font-family: system-ui, -apple-system, sans-serif; background: #0f1021; color: #ececf4; max-width: 820px; margin: 2rem auto; padding: 0 1.2rem; line-height: 1.55; }}
      h1, h2 {{ color: #fff; margin-top: 0; }}
      .card {{ background: #1a1b34; border: 1px solid #2d2f58; border-radius: 12px; padding: 1.1rem 1.3rem; margin: 1rem 0; }}
      .btn {{ display: inline-block; background: #7b5bf5; color: #fff; text-decoration: none; padding: 0.55rem 1rem; border-radius: 8px; font-weight: 600; margin: 0.3rem 0.4rem 0.3rem 0; border: 0; cursor: pointer; font-size: 0.92em; }}
      .btn.sec {{ background: #2d2f58; }}
      .btn.danger {{ background: #b83b5e; }}
      .btn.sm {{ padding: 0.3rem 0.65rem; font-size: 0.84em; margin: 0 0 0 0.4rem; }}
      .btn:disabled {{ opacity: 0.5; cursor: wait; }}
      code {{ background: #111226; padding: 0.2rem 0.45rem; border-radius: 6px; word-break: break-all; font-size: 0.9em; }}
      .ok {{ color: #5ce69b; font-weight: 600; }}
      .warn {{ color: #ffcc66; font-weight: 600; }}
      .row {{ display: flex; justify-content: space-between; align-items: center; gap: 0.8rem; padding: 0.65rem 0; border-top: 1px solid #2a2c52; flex-wrap: wrap; }}
      .row:first-child {{ border-top: 0; }}
      .meta {{ color: #b8b9d6; font-size: 0.88em; margin-top: 0.2rem; }}
      .badge {{ display: inline-block; font-size: 0.72em; font-weight: 700; padding: 0.12rem 0.45rem; border-radius: 999px; margin-right: 0.45rem; vertical-align: middle; }}
      .badge.live {{ background: #1f5c3e; color: #7ef7b4; }}
      .badge.cached {{ background: #2d2f58; color: #c9cbe8; }}
      .toolbar {{ display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.6rem; }}
    </style>
    </head>
    <body>
      <h1>Onion Instant Torrent Streaming</h1>
      <div class="card">
        <strong>VPN Streaming Server Status:</strong> <span id="status">Checking {e(srv_url)}...</span>
        <p>All P2P torrent traffic runs strictly inside <code>onion</code>&apos;s kill-switched Surfshark WireGuard namespace (<code>vpn</code>) with a 64 GiB rolling cache on <code>/mnt/media/cache/stremio</code>.</p>
        <a class="btn" href="{e(open_web_url)}">Open Stremio Web</a>
        <a class="btn sec" href="{e(install_addon_url)}">Install Onion ES/EN + Subs Addon</a>
      </div>

      <div class="card">
        <div class="toolbar">
          <h2 style="margin:0;">Downloads &amp; Cache Control</h2>
          <div>
            <span id="cache-summary" class="meta" style="margin-right:0.6rem;"></span>
            <button class="btn sec sm" id="btn-stop-all">Stop All</button>
            <button class="btn danger sm" id="btn-clear-all">Stop All &amp; Clear Cache</button>
          </div>
        </div>
        <p style="margin-top:0;color:#b8b9d6;font-size:0.9em;">Stremio uses its own built-in torrent engine (separate from qBittorrent). <strong>Stop</strong> disconnects peers immediately; <strong>Delete</strong> stops the stream and deletes its cached files from <code>/mnt/media/cache/stremio</code>.</p>
        <div id="streams">Loading streams &amp; cache...</div>
      </div>

      <div class="card">
        <h2>Addon URLs (synced across all devices via your Stremio account)</h2>
        <p><strong>Primary (LAN, pre-play Audio + live ES/EN Subs + HD 4000 codec badges):</strong><br>
        <code>{e(addon_url)}</code></p>
        <p><strong>Backup Public HTTPS Torrentio (if an iOS/tvOS client requires HTTPS addons):</strong><br>
        <code>{e(backup_torrentio)}</code></p>
        <p><strong>Backup Public HTTPS OpenSubtitles v3:</strong><br>
        <code>https://opensubtitles-v3.strem.io/manifest.json</code></p>
      </div>

      <div class="card">
        <h2>Client Device Setup (Keep 100% of Torrents Inside Onion&apos;s VPN)</h2>
        <ul>
          <li><strong>Desktop / Laptop Browsers:</strong> Just open <code>{e(web_url)}</code>. It automatically connects to <code>{e(srv_url)}</code> over LAN HTTP (no mixed-content errors).</li>
          <li><strong>Android TV / Google TV / Fire TV / Android Phone:</strong> In Stremio &rarr; <em>Settings &rarr; Server &rarr; Streaming Server URL</em>, set:<br>
            <code>{e(srv_url)}</code>. This routes all torrenting through <code>onion</code>&apos;s Surfshark VPN instead of the TV/phone.</li>
          <li><strong>Apple TV (tvOS) / iPhone / iPad (iOS):</strong> In <em>Stremio Lite</em>, set Streaming Server URL to <code>{e(srv_url)}</code>. If Apple ATS requires HTTPS, run <code>stremio-enable-https</code> on <code>onion</code> and use the returned <code>https://...stremio.rocks:12470</code> URL.</li>
        </ul>
      </div>
    <script>
    function fmtBytes(b){{
      if(b >= 1073741824) return (b / 1073741824).toFixed(2) + " GB";
      if(b >= 1048576) return (b / 1048576).toFixed(1) + " MB";
      if(b >= 1024) return (b / 1024).toFixed(0) + " KB";
      return b + " B";
    }}
    function postAction(url, btn){{
      if(btn) btn.disabled = true;
      fetch(url, {{ method: "POST" }})
        .then(function(){{ refreshStreams(); }})
        .finally(function(){{ if(btn) btn.disabled = false; }});
    }}
    document.getElementById("btn-stop-all").addEventListener("click", function(){{
      postAction("/setup/api/stop-all", this);
    }});
    document.getElementById("btn-clear-all").addEventListener("click", function(){{
      if(!confirm("Stop all active Stremio streams and delete all cached Stremio files from /mnt/media/cache/stremio?")) return;
      postAction("/setup/api/clear-cache", this);
    }});
    fetch({json.dumps(srv_url + "settings")})
      .then(function(r){{ if(!r.ok) throw new Error(r.status); return r.json(); }})
      .then(function(d){{
        var ver = (d && d.values && d.values.serverVersion) || "online";
        var el = document.getElementById("status");
        el.className = "ok";
        el.textContent = "Online (" + ver + ") via onion VPN namespace";
      }})
      .catch(function(){{
        var el = document.getElementById("status");
        el.className = "warn";
        el.textContent = "Unreachable from browser — check vpn-us-mia.service & stremio-server.service on onion";
      }});
    function refreshStreams(){{
      fetch("/setup/api/state")
        .then(function(r){{ if(!r.ok) throw new Error(r.status); return r.json(); }})
        .then(function(d){{
          var sum = document.getElementById("cache-summary");
          sum.textContent = "Cache: " + fmtBytes(d.totalCacheBytes || 0) + " / " + fmtBytes(d.cacheLimitBytes || 0);
          var el = document.getElementById("streams");
          var items = (d && d.items) || [];
          if(!items.length){{ el.textContent = "No active streams or cached Stremio files."; return; }}
          el.textContent = "";
          items.forEach(function(it){{
            var row = document.createElement("div");
            row.className = "row";

            var left = document.createElement("div");
            left.style.flex = "1";
            var badge = document.createElement("span");
            badge.className = "badge " + (it.active ? "live" : "cached");
            badge.textContent = it.active ? "ACTIVE" : "CACHED";
            var title = document.createElement("strong");
            title.textContent = it.name || it.hash.slice(0, 12);
            var meta = document.createElement("div");
            meta.className = "meta";
            if(it.active){{
              var dlSpd = ((it.downloadSpeed || 0) / 1048576).toFixed(2);
              var ulSpd = ((it.uploadSpeed || 0) / 1048576).toFixed(2);
              meta.textContent = "↓ " + dlSpd + " MB/s · ↑ " + ulSpd + " MB/s · peers " + (it.unchoked || 0) + "/" + (it.peers || 0) + " · on disk " + fmtBytes(it.cacheBytes || 0);
            }} else {{
              meta.textContent = "Stopped · on disk " + fmtBytes(it.cacheBytes || 0) + " · " + it.hash.slice(0, 12);
            }}
            left.appendChild(badge);
            left.appendChild(title);
            left.appendChild(meta);

            var right = document.createElement("div");
            if(it.active){{
              var stopBtn = document.createElement("button");
              stopBtn.className = "btn sec sm";
              stopBtn.textContent = "Stop";
              stopBtn.addEventListener("click", function(){{
                postAction("/setup/api/stop?hash=" + encodeURIComponent(it.hash), stopBtn);
              }});
              right.appendChild(stopBtn);
            }}
            var delBtn = document.createElement("button");
            delBtn.className = "btn danger sm";
            delBtn.textContent = "Delete";
            delBtn.addEventListener("click", function(){{
              postAction("/setup/api/delete?hash=" + encodeURIComponent(it.hash), delBtn);
            }});
            right.appendChild(delBtn);

            row.appendChild(left);
            row.appendChild(right);
            el.appendChild(row);
          }});
        }})
        .catch(function(){{}});
    }}
    refreshStreams();
    setInterval(refreshStreams, 3000);
    </script>
    </body>
    </html>
    """


    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def send_cors_headers(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")

        def send_json(self, obj, status=200, cache_max_age=120):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", f"public, max-age={cache_max_age}" if cache_max_age > 0 else "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_cors_headers()
            self.end_headers()

        def do_POST(self):
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)
            ih = ((qs.get("hash") or [""])[0]).strip().lower()

            if path == "/setup/api/stop":
                if not INFOHASH_RE.match(ih):
                    self.send_json({"ok": False, "err": "invalid hash"}, status=400, cache_max_age=0)
                    return
                ok = stop_stream_engine(ih)
                self.send_json({"ok": ok}, cache_max_age=0)
                return

            if path == "/setup/api/delete":
                if not INFOHASH_RE.match(ih):
                    self.send_json({"ok": False, "err": "invalid hash"}, status=400, cache_max_age=0)
                    return
                ok = delete_cache_entry(ih)
                self.send_json({"ok": ok}, cache_max_age=0)
                return

            if path == "/setup/api/stop-all":
                ok = stop_stream_engine(None)
                self.send_json({"ok": ok}, cache_max_age=0)
                return

            if path == "/setup/api/clear-cache":
                ok = clear_all_cache()
                self.send_json({"ok": ok}, cache_max_age=0)
                return

            self.send_json({"err": "not found"}, status=404, cache_max_age=0)

        def handle_play(self, info_hash, query_str):
            if not INFOHASH_RE.match(info_hash):
                self.send_json({"err": "invalid infoHash"}, status=400, cache_max_age=0)
                return
            qs = urllib.parse.parse_qs(query_str)
            idx_raw = (qs.get("fileIdx") or [""])[0].strip()
            requested_idx = int(idx_raw) if idx_raw.isdigit() else None
            idx = ensure_torrent_stream_idx(info_hash, requested_idx)
            if idx is None:
                self.send_json({"err": "torrent metadata timeout (no live peers)"}, status=504, cache_max_age=0)
                return
            host = (self.headers.get("Host") or "${lanIp}:8000").split(":")[0]
            target = f"http://{host}:11470/{info_hash}/{idx}"
            self.send_response(302)
            self.send_cors_headers()
            self.send_header("Location", target)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_HEAD(self):
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            if path.startswith("/addon"):
                path = path[len("/addon"):] or "/"
            m_play = re.match(r"^/play/([0-9a-fA-F]{40})$", path)
            if m_play:
                self.handle_play(m_play.group(1).lower(), parsed.query)
                return
            self.send_response(404)
            self.end_headers()

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path

            if path == "/setup/api/state":
                self.send_json(get_control_state(), cache_max_age=0)
                return

            if path in ("/setup", "/setup/"):
                body = build_setup_html(self.headers.get("Host")).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path.startswith("/addon"):
                path = path[len("/addon"):] or "/"

            if path in ("/manifest.json", "/"):
                self.send_json(MANIFEST, cache_max_age=3600)
                return

            m_play = re.match(r"^/play/([0-9a-fA-F]{40})$", path)
            if m_play:
                self.handle_play(m_play.group(1).lower(), parsed.query)
                return

            m_stream = re.match(r"^/stream/(movie|series)/([^/]+)\.json$", path)
            if m_stream:
                media_type = m_stream.group(1)
                media_id = urllib.parse.unquote(m_stream.group(2))
                referer = (self.headers.get("Referer") or "").lower()
                origin = (self.headers.get("Origin") or "").lower()
                web_mode = (":8000" in referer) or (":8000" in origin)
                self.send_json(get_streams(media_type, media_id, web_mode=web_mode), cache_max_age=0)
                return

            m_sub = re.match(r"^/subtitles/(movie|series)/([^/]+?)(?:/([^/]+))?\.json$", path)
            if m_sub:
                media_type = m_sub.group(1)
                media_id = urllib.parse.unquote(m_sub.group(2))
                extra = m_sub.group(3)
                self.send_json(get_subtitles(media_type, media_id, extra), cache_max_age=600)
                return

            self.send_json({"err": "not found"}, status=404, cache_max_age=0)


    class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = True


    if __name__ == "__main__":
        ThreadedHTTPServer((BIND_HOST, BIND_PORT), Handler).serve_forever()
  '';

  # Optional declarative Stremio account + HTTPS cert provisioner.
  # Reads credentials out-of-band from /home/daniel/vpn/stremio.json (never in git
  # or Nix store): either {"email": "...", "password": "..."} or {"authKey": "..."}.
  # If the file is absent, exits cleanly so manual setup works identically.
  stremioProvisionScript = pkgs.writeScript "onion-stremio-provision" ''
    #!${pkgs.python3}/bin/python3
    import datetime
    import json
    import os
    import time
    import urllib.parse
    import urllib.request

    CREDS_FILE = "/home/daniel/vpn/stremio.json"
    STREMIO_API = "https://api.strem.io/api"
    LOCAL_MANIFEST_URL = "http://127.0.0.1:7000/addon/manifest.json"
    LAN_MANIFEST_URL = "http://${lanIp}:8000/addon/manifest.json"
    SERVER_URL = "http://${vpnNsIp}:11470"
    CERT_FILE = "${stateDir}/httpsCert.json"
    LAN_IP = "${lanIp}"


    def log(msg):
        print(f"[stremio-provision] {msg}", flush=True)


    def http_json(url, payload=None, timeout=15):
        hdrs = {"Accept": "application/json", "User-Agent": "onion-stremio-provision/1.0"}
        data = None
        method = "GET"
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
            method = "POST"
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}


    def wait_json(url, timeout=30):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                return http_json(url, timeout=5)
            except Exception:
                time.sleep(2)
        return None


    def get_auth_key(creds):
        direct = (creds.get("authKey") or "").strip()
        if direct:
            return direct
        email = (creds.get("email") or "").strip()
        password = (creds.get("password") or "").strip()
        if not email or not password:
            return None
        resp = http_json(
            f"{STREMIO_API}/login",
            payload={"type": "Login", "email": email, "password": password, "facebook": False},
        )
        if resp.get("error"):
            raise RuntimeError(f"Stremio login failed: {resp['error']}")
        return ((resp.get("result") or {}).get("authKey") or "").strip() or None


    def ensure_addon_installed(auth_key):
        manifest = wait_json(LOCAL_MANIFEST_URL, timeout=30)
        if not isinstance(manifest, dict) or not manifest.get("id"):
            log("local addon manifest unreachable; skipping addon sync")
            return

        col_resp = http_json(
            f"{STREMIO_API}/addonCollectionGet",
            payload={"type": "AddonCollectionGet", "authKey": auth_key, "update": True},
        )
        if col_resp.get("error"):
            raise RuntimeError(f"addonCollectionGet failed: {col_resp['error']}")

        addons = list(((col_resp.get("result") or {}).get("addons")) or [])
        desired_entry = {
            "manifest": manifest,
            "transportUrl": LAN_MANIFEST_URL,
            "transportName": "http",
            "flags": {"official": False, "protected": False},
        }

        updated = []
        found = False
        changed = False
        for entry in addons:
            turl = (entry.get("transportUrl") or "").strip()
            mid = ((entry.get("manifest") or {}).get("id") or "").strip()
            if turl == LAN_MANIFEST_URL or mid == manifest["id"]:
                if not found:
                    found = True
                    if turl != LAN_MANIFEST_URL or entry.get("manifest") != manifest:
                        updated.append(desired_entry)
                        changed = True
                    else:
                        updated.append(entry)
                else:
                    changed = True
            else:
                updated.append(entry)

        if not found:
            updated.append(desired_entry)
            changed = True

        if not changed:
            log(f"account addon '{manifest['name']}' ({LAN_MANIFEST_URL}) OK")
            return

        set_resp = http_json(
            f"{STREMIO_API}/addonCollectionSet",
            payload={"type": "AddonCollectionSet", "authKey": auth_key, "addons": updated},
        )
        if set_resp.get("error"):
            raise RuntimeError(f"addonCollectionSet failed: {set_resp['error']}")
        log(f"synced '{manifest['name']}' ({LAN_MANIFEST_URL}) to Stremio account")


    def cert_needs_refresh():
        if not os.path.exists(CERT_FILE):
            return True
        try:
            with open(CERT_FILE, "r", encoding="utf-8") as f:
                cert = json.load(f)
            not_after = cert.get("notAfter")
            domain = cert.get("domain") or ""
            if not not_after or not domain.startswith(LAN_IP.replace(".", "-")):
                return True
            exp = datetime.datetime.fromisoformat(not_after.replace("Z", "+00:00"))
            now = datetime.datetime.now(datetime.timezone.utc)
            return (exp - now) < datetime.timedelta(days=14)
        except Exception:
            return True


    def ensure_https_cert(auth_key):
        if wait_json(f"{SERVER_URL}/settings", timeout=30) is None:
            log("stremio-server not reachable yet; skipping HTTPS cert check")
            return
        if not cert_needs_refresh():
            with open(CERT_FILE, "r", encoding="utf-8") as f:
                domain = (json.load(f) or {}).get("domain") or ""
            log(f"HTTPS cert OK (https://{domain}:12470)")
            return
        qs = urllib.parse.urlencode({"ipAddress": LAN_IP, "authKey": auth_key})
        resp = http_json(f"{SERVER_URL}/get-https?{qs}", timeout=20)
        domain = (resp.get("domain") or "").strip()
        if domain:
            log(f"provisioned/renewed HTTPS cert -> https://{domain}:12470")
        else:
            log(f"unexpected /get-https response: {resp}")


    def main():
        if not os.path.exists(CREDS_FILE):
            log(f"{CREDS_FILE} not found; skipping declarative account/HTTPS provisioning")
            return
        with open(CREDS_FILE, "r", encoding="utf-8") as f:
            creds = json.load(f) or {}
        auth_key = get_auth_key(creds)
        if not auth_key:
            log(f"{CREDS_FILE} missing email+password or authKey; skipping")
            return
        try:
            ensure_addon_installed(auth_key)
        except Exception as exc:
            log(f"addon sync error: {exc}")
        try:
            ensure_https_cert(auth_key)
        except Exception as exc:
            log(f"HTTPS cert provisioning error: {exc}")


    if __name__ == "__main__":
        main()
  '';

  # Helper CLI for requesting Stremio's built-in Let's Encrypt wildcard cert
  # (`https://192-168-0-187.<hash>.stremio.rocks:12470`) if iOS/tvOS requires HTTPS.
  # Reads authKey interactively or from stdin so no credentials touch git or Nix store.
  stremioEnableHttps = pkgs.writeShellScriptBin "stremio-enable-https" ''
    set -euo pipefail
    AUTH_KEY="''${STREMIO_AUTH_KEY:-}"
    if [ -z "$AUTH_KEY" ]; then
      read -r -s -p "Stremio authKey (from localStorage.profile.auth.key in Stremio Web): " AUTH_KEY
      echo ""
    fi
    if [ -z "$AUTH_KEY" ]; then
      echo "stremio-enable-https: empty authKey" >&2
      exit 1
    fi
    RESP=$(${pkgs.curl}/bin/curl -fsS --get \
      --data-urlencode "ipAddress=${lanIp}" \
      --data-urlencode "authKey=$AUTH_KEY" \
      "http://${vpnNsIp}:11470/get-https")
    DOMAIN=$(printf '%s' "$RESP" | ${pkgs.python3}/bin/python3 -c 'import json,sys; print(json.load(sys.stdin)["domain"])')
    echo "HTTPS certificate provisioned on onion!"
    echo "Streaming Server HTTPS URL (LAN only): https://$DOMAIN:12470"
  '';
in
{
  options.onion.stremio.webRoot = lib.mkOption {
    type = lib.types.path;
    readOnly = true;
    default = stremioWeb;
    description = "Static build directory for self-hosted Stremio Web served by Caddy.";
  };

  config = {
    users.users.stremio = {
      isSystemUser = true;
      group = "media";
      extraGroups = [ "render" "video" ];
      home = stateDir;
    };

    environment.systemPackages = [ stremioEnableHttps ];

    # Stremio streaming server strictly isolated inside the Surfshark WireGuard
    # namespace (`vpn`, 10.200.10.2). ConditionPathIsMountPoint prevents writing
    # torrent cache to the root SSD if the external USB drive is unplugged.
    systemd.services.stremio-server = {
      description = "Stremio streaming server (isolated in Surfshark VPN netns)";
      bindsTo = [ "vpn-us-mia.service" ];
      after = [ "vpn-us-mia.service" "mnt-media.mount" "media-dirs-init.service" ];
      wants = [ "media-dirs-init.service" ];
      wantedBy = [ "multi-user.target" ];
      path = [ pkgs.procps pkgs.jellyfin-ffmpeg ];
      unitConfig = {
        ConditionPathIsMountPoint = mediaRoot;
      };
      environment = {
        APP_PATH = stateDir;
        HOME = stateDir;
        TMPDIR = cacheTmp;
        NO_CORS = "1";
        CASTING_DISABLED = "1";
        FFMPEG_BIN = "${pkgs.jellyfin-ffmpeg}/bin/ffmpeg";
        FFPROBE_BIN = "${pkgs.jellyfin-ffmpeg}/bin/ffprobe";
        LIBVA_DRIVER_NAME = "i965";
        LIBVA_DRIVERS_PATH = "/run/opengl-driver/lib/dri";
        NODE_ENV = "production";
      };
      serviceConfig = {
        Type = "simple";
        User = "stremio";
        Group = "media";
        SupplementaryGroups = [ "render" "video" ];
        StateDirectory = "stremio-server";
        StateDirectoryMode = "0750";
        NetworkNamespacePath = "/var/run/netns/vpn";
        BindReadOnlyPaths = [ "/etc/netns/vpn/resolv.conf:/etc/resolv.conf" ];
        ExecStartPre = "${stremioPatchSettings}";
        ExecStart = "${pkgs.nodejs_22}/bin/node ${stremioServerJs}";
        Restart = "on-failure";
        RestartSec = "5s";
      };
    };

    # LAN-only TCP passthrough for Stremio's native port 12470 HTTPS endpoint
    # (`https://192-168-0-187.<hash>.stremio.rocks:12470`) into the VPN netns.
    # Bound strictly to onion's LAN IP (Tailscale untouched).
    systemd.sockets.stremio-https-proxy = {
      description = "LAN-only TCP proxy socket for Stremio server HTTPS (12470)";
      wantedBy = [ "sockets.target" ];
      socketConfig = {
        ListenStream = "${lanIp}:12470";
        FreeBind = true;
      };
    };

    systemd.services.stremio-https-proxy = {
      description = "Forward LAN HTTPS 12470 to VPN-isolated Stremio server";
      requires = [ "stremio-server.service" "stremio-https-proxy.socket" ];
      after = [ "stremio-server.service" "stremio-https-proxy.socket" ];
      serviceConfig = {
        Type = "notify";
        DynamicUser = true;
        ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd --exit-idle-time=15m ${vpnNsIp}:12470";
      };
    };

    # Local Stremio addon providing pre-play Audio/Dub + live ES/EN Subtitle badges
    # and the LAN /setup downloads & cache control page (HTTPS metadata APIs only, zero P2P traffic).
    systemd.services.onion-stremio-addon = {
      description = "Local Stremio ES/EN + Subtitles addon and LAN downloads/setup page";
      after = [ "network-online.target" "mnt-media.mount" "media-dirs-init.service" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];
      serviceConfig = {
        Type = "simple";
        User = "stremio";
        Group = "media";
        ExecStart = "${onionStremioAddonScript}";
        Restart = "on-failure";
        RestartSec = "5s";
      };
    };

    # Optional declarative Stremio account addon sync + HTTPS cert provisioning/renewal.
    # Skips cleanly if /home/daniel/vpn/stremio.json does not exist.
    systemd.services.stremio-provision = {
      description = "Declaratively sync Onion Stremio addon and renew LAN HTTPS cert";
      after = [
        "network-online.target"
        "onion-stremio-addon.service"
        "stremio-server.service"
      ];
      wants = [
        "network-online.target"
        "onion-stremio-addon.service"
        "stremio-server.service"
      ];
      wantedBy = [ "multi-user.target" ];
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${stremioProvisionScript}";
      };
    };

    systemd.timers.stremio-provision = {
      description = "Weekly Stremio addon sync and HTTPS certificate renewal";
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnCalendar = "weekly";
        Persistent = true;
      };
    };
  };
}

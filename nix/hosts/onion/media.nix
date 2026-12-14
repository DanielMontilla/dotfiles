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

  # Lightweight local Torznab bridge exposing Torrentio's Spanish/Latino/Dual
  # torrent scrapers (Cinecalidad, MejorTorrent, Wolfmax4k, TorrentGalaxy, 1337x)
  # directly to Prowlarr as standard magnet links.
  torrentioTorznabScript = pkgs.writeScript "torrentio-torznab" ''
    #!${pkgs.python3}/bin/python3
    import email.utils
    import http.server
    import json
    import re
    import socketserver
    import time
    import urllib.parse
    import urllib.request
    import xml.etree.ElementTree as ET

    BIND_HOST = "127.0.0.1"
    BIND_PORT = 9118
    TORRENTIO_BASE = (
        "https://torrentio.strem.fun/"
        "providers=cinecalidad,mejortorrent,wolfmax4k,1337x,torrentgalaxy,yts,eztv,nyaasi"
        "|language=latino,spanish"
    )
    CINEMETA_BASE = "https://v3-cinemeta.strem.io/catalog"
    TRACKERS = [
        "udp://tracker.opentrackr.org:1337/announce",
        "udp://open.stealth.si:80/announce",
        "udp://tracker.torrent.eu.org:451/announce",
        "udp://exodus.desync.com:6969/announce",
        "udp://tracker.tiny-vps.com:6969/announce",
    ]
    CACHE_TTL = 300
    _CACHE = {}

    SPANISH_RE = re.compile(
        r"(?i)\b(latino|lat|latam|es[-._ ]?419|es[-._ ]?mx|es[-._ ]?la|castellano|espanol|spanish|spa|esp|es[-._ ]?es|es[-._ ]?en|en[-._ ]?es)\b"
    )
    LATINO_RE = re.compile(
        r"(?i)\b(latino|lat|latam|es[-._ ]?419|es[-._ ]?mx|es[-._ ]?la|spa[-._ ]?mx|spa[-._ ]?la|spa[-._ ]?lat)\b"
    )
    CASTELLANO_RE = re.compile(r"(?i)\b(castellano|espanol|spanish|spa|esp|es[-._ ]?es)\b")
    DUAL_RE = re.compile(r"(?i)\b(dual[-._ ]?audio|dual|multi)\b")
    SOURCE_RE = re.compile(r"(?i)\b(bluray|blu-ray|bdremux|remux|web-dl|webdl|webrip|hdtv|dvdrip|brrip|bdrip|hdrip|uhdrip)\b")
    RES_RE = re.compile(r"(?i)\b(2160p|1080p|720p|480p|4k)\b")
    SEED_RE = re.compile(r"👤\s*(\d+)")
    SIZE_RE = re.compile(r"💾\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)", re.IGNORECASE)
    SIZE_MULT = {"KB": 1024, "MB": 1024**2, "GB": 1024**3, "TB": 1024**4}


    def fetch_json(url, timeout=12):
        now = time.time()
        hit = _CACHE.get(url)
        if hit and (now - hit[0]) < CACHE_TTL:
            return hit[1]
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) onion-torznab/1.0",
                "Accept": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        _CACHE[url] = (now, data)
        if len(_CACHE) > 256:
            oldest = min(_CACHE, key=lambda k: _CACHE[k][0])
            _CACHE.pop(oldest, None)
        return data


    def normalize_imdb(raw):
        if not raw:
            return None
        s = raw.strip()
        if s.startswith("tt"):
            return s
        if s.isdigit():
            return "tt" + s.zfill(7)
        return None


    def lookup_cinemeta_imdb(kind, query):
        if not query or not query.strip():
            return None
        q = urllib.parse.quote(query.strip())
        url = f"{CINEMETA_BASE}/{kind}/top/search={q}.json"
        try:
            data = fetch_json(url, timeout=8)
            metas = data.get("metas") or []
            if metas and metas[0].get("imdb_id"):
                return metas[0]["imdb_id"]
            if metas and str(metas[0].get("id", "")).startswith("tt"):
                return metas[0]["id"]
        except Exception:
            pass
        return None


    def parse_stream(stream, is_tv, imdb_id):
        info_hash = (stream.get("infoHash") or "").strip().lower()
        if not info_hash or len(info_hash) < 32:
            return None

        raw_name = stream.get("name") or ""
        raw_title = stream.get("title") or ""
        lines = [ln.strip() for ln in raw_title.splitlines() if ln.strip()]
        if not lines:
            return None

        stats_idx = next((i for i, ln in enumerate(lines) if "👤" in ln or "💾" in ln), len(lines))
        title_lines = lines[:stats_idx]
        stats_line = lines[stats_idx] if stats_idx < len(lines) else ""
        flags_line = " ".join(lines[stats_idx + 1:]) if stats_idx + 1 < len(lines) else ""

        # Pick the actual release title (skipping generic folder names like "Downloads").
        release = ""
        for cand in title_lines:
            if cand.lower() not in ("downloads", "download", "movies", "series", "peliculas"):
                release = cand
                break
        if not release:
            release = (stream.get("behaviorHints") or {}).get("filename") or title_lines[0]

        release = re.sub(r"\.(mkv|mp4|avi|mov)$", "", release, flags=re.IGNORECASE).strip()

        has_mx = "🇲🇽" in flags_line
        has_es = "🇪🇸" in flags_line
        has_en = "🇬🇧" in flags_line or "🇺🇸" in flags_line
        has_dual_flag = "dual audio" in flags_line.lower()
        has_es_en_tag = bool(re.search(r"(?i)(es[-._ /]?en|en[-._ /]?es|ingles.*castellano|castellano.*ingles|ingles.*latino|latino.*ingles)", release))

        # Keep only releases that actually include Spanish audio (Latino or Castellano).
        if not (has_mx or has_es or SPANISH_RE.search(release)):
            return None

        seed_m = SEED_RE.search(stats_line)
        seeders = int(seed_m.group(1)) if seed_m else 0

        size_m = SIZE_RE.search(stats_line)
        size_bytes = 0
        if size_m:
            size_bytes = int(float(size_m.group(1)) * SIZE_MULT[size_m.group(2).upper()])

        # Normalize title so Radarr/Sonarr recognize quality & Spanish/Dual tags cleanly.
        norm = release
        if re.search(r"(?i)\bmicrohd\b", norm) and not re.search(r"(?i)\bbluray\b", norm):
            norm = re.sub(r"(?i)\bmicrohd\b", "BluRay MicroHD", norm, count=1)

        if not RES_RE.search(norm):
            res_m = RES_RE.search(raw_name)
            if res_m:
                res_val = "2160p" if res_m.group(1).lower() == "4k" else res_m.group(1).lower()
                norm = f"{norm} {res_val}"

        if not SOURCE_RE.search(norm):
            binge = (stream.get("behaviorHints") or {}).get("bingeGroup") or ""
            if "remux" in binge.lower():
                norm = f"{norm} BluRay Remux"
            elif "bluray" in binge.lower():
                norm = f"{norm} BluRay"
            else:
                norm = f"{norm} WEBDL"

        is_dual = has_dual_flag or has_es_en_tag or (has_en and (has_mx or has_es))
        if is_dual and not DUAL_RE.search(norm):
            norm = f"{norm} Dual"
        if has_mx and not LATINO_RE.search(norm):
            norm = f"{norm} Latino"
        elif has_es and not CASTELLANO_RE.search(norm) and not LATINO_RE.search(norm):
            norm = f"{norm} Castellano"

        is_uhd = bool(re.search(r"(?i)\b(2160p|4k)\b", norm))
        is_hd = bool(re.search(r"(?i)\b(1080p|720p)\b", norm))
        if is_tv:
            cat = "5045" if is_uhd else ("5040" if is_hd else "5030")
        else:
            cat = "2045" if is_uhd else ("2040" if is_hd else "2030")

        dn = urllib.parse.quote(norm)
        tr = "".join(f"&tr={urllib.parse.quote(t, safe="")}" for t in TRACKERS)
        magnet = f"magnet:?xt=urn:btih:{info_hash}&dn={dn}{tr}"

        return {
            "title": norm,
            "guid": info_hash,
            "infohash": info_hash,
            "magnet": magnet,
            "size": size_bytes,
            "seeders": seeders,
            "category": cat,
            "imdb": (imdb_id or "").lstrip("t"),
        }


    def query_torrentio(kind, stream_id, imdb_id):
        url = f"{TORRENTIO_BASE}/stream/{kind}/{stream_id}.json"
        try:
            data = fetch_json(url)
        except Exception:
            return []
        raw_streams = data.get("streams") or []
        is_tv = kind == "series"
        parsed = []
        seen = set()
        for s in raw_streams:
            item = parse_stream(s, is_tv=is_tv, imdb_id=imdb_id)
            if item and item["infohash"] not in seen:
                seen.add(item["infohash"])
                parsed.append(item)
        seeded = [p for p in parsed if p["seeders"] > 0]
        return seeded if seeded else parsed


    def build_caps_xml():
        return (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            "<caps>\n"
            '  <server title="Torrentio Spanish/Dual Bridge" />\n'
            '  <limits max="100" default="100" />\n'
            "  <searching>\n"
            '    <search available="yes" supportedParams="q" />\n'
            '    <tv-search available="yes" supportedParams="q,imdbid,season,ep" />\n'
            '    <movie-search available="yes" supportedParams="q,imdbid" />\n'
            "  </searching>\n"
            "  <categories>\n"
            '    <category id="2000" name="Movies">\n'
            '      <subcat id="2030" name="Movies/SD" />\n'
            '      <subcat id="2040" name="Movies/HD" />\n'
            '      <subcat id="2045" name="Movies/UHD" />\n'
            "    </category>\n"
            '    <category id="5000" name="TV">\n'
            '      <subcat id="5030" name="TV/SD" />\n'
            '      <subcat id="5040" name="TV/HD" />\n'
            '      <subcat id="5045" name="TV/UHD" />\n'
            '      <subcat id="5070" name="TV/Anime" />\n'
            "    </category>\n"
            "  </categories>\n"
            "</caps>\n"
        ).encode("utf-8")


    def build_rss_xml(items):
        rss = ET.Element("rss", {"version": "2.0", "xmlns:torznab": "http://torznab.com/schemas/2015/feed"})
        channel = ET.SubElement(rss, "channel")
        ET.SubElement(channel, "title").text = "Torrentio (Spanish/Dual)"
        ET.SubElement(channel, "description").text = "Spanish/Latino/Dual torrents via Torrentio"
        pub_date = email.utils.formatdate(usegmt=True)

        for it in items:
            el = ET.SubElement(channel, "item")
            ET.SubElement(el, "title").text = it["title"]
            guid = ET.SubElement(el, "guid", {"isPermaLink": "false"})
            guid.text = it["guid"]
            ET.SubElement(el, "pubDate").text = pub_date
            ET.SubElement(el, "size").text = str(it["size"])
            ET.SubElement(el, "link").text = it["magnet"]
            ET.SubElement(
                el,
                "enclosure",
                {
                    "url": it["magnet"],
                    "length": str(it["size"]),
                    "type": "application/x-bittorrent",
                },
            )
            attrs = [
                ("category", it["category"]),
                ("seeders", str(it["seeders"])),
                ("peers", str(it["seeders"] + 1)),
                ("infohash", it["infohash"]),
                ("downloadvolumefactor", "0"),
                ("uploadvolumefactor", "1"),
            ]
            if it["imdb"]:
                attrs.append(("imdb", it["imdb"]))
            for name, val in attrs:
                ET.SubElement(el, "torznab:attr", {"name": name, "value": val})

        return b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(rss, encoding="utf-8")


    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def do_GET(self):
            parsed_url = urllib.parse.urlparse(self.path)
            if parsed_url.path.rstrip("/") not in ("/api", ""):
                self.send_response(404)
                self.end_headers()
                return

            qs = urllib.parse.parse_qs(parsed_url.query)
            t = (qs.get("t") or ["search"])[0].lower()
            q = (qs.get("q") or [""])[0].strip()
            imdb_id = normalize_imdb((qs.get("imdbid") or [""])[0])
            season = (qs.get("season") or [""])[0].strip()
            ep = (qs.get("ep") or [""])[0].strip()
            try:
                limit = min(int((qs.get("limit") or ["100"])[0]), 100)
            except ValueError:
                limit = 100

            if t == "caps":
                body = build_caps_xml()
            elif t == "movie":
                if not imdb_id and q:
                    imdb_id = lookup_cinemeta_imdb("movie", q)
                items = query_torrentio("movie", imdb_id, imdb_id) if imdb_id else []
                body = build_rss_xml(items[:limit])
            elif t == "tvsearch":
                if not imdb_id and q:
                    imdb_id = lookup_cinemeta_imdb("series", q)
                if imdb_id and season:
                    ep_num = ep if ep else "1"
                    items = query_torrentio("series", f"{imdb_id}:{season}:{ep_num}", imdb_id)
                elif imdb_id:
                    items = query_torrentio("series", f"{imdb_id}:1:1", imdb_id)
                else:
                    items = []
                body = build_rss_xml(items[:limit])
            else:
                # Generic search / Prowlarr connectivity test.
                items = []
                if q:
                    m_id = lookup_cinemeta_imdb("movie", q)
                    if m_id:
                        items.extend(query_torrentio("movie", m_id, m_id))
                    s_id = lookup_cinemeta_imdb("series", q)
                    if s_id:
                        items.extend(query_torrentio("series", f"{s_id}:1:1", s_id))
                else:
                    # Empty test query from Prowlarr indexer validation.
                    items = query_torrentio("movie", "tt1160419", "tt1160419")[:5]
                body = build_rss_xml(items[:limit])

            self.send_response(200)
            self.send_header("Content-Type", "application/rss+xml; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)


    class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = True


    if __name__ == "__main__":
        ThreadedHTTPServer((BIND_HOST, BIND_PORT), Handler).serve_forever()
  '';
in
{
  # Intel Ivy Bridge (HD Graphics 4000) VA-API hardware transcoding.
  # Uses legacy intel-vaapi-driver (i965); intel-media-driver is Broadwell+.
  hardware.graphics = {
    enable = true;
    extraPackages = with pkgs; [
      intel-vaapi-driver
      libvdpau-va-gl
    ];
  };
  environment.systemPackages = with pkgs; [ libva-utils ];

  # --- Torrent Indexer Aggregator: Prowlarr + Torrentio Spanish/Dual Bridge ---
  services.prowlarr = {
    enable = true;
    openFirewall = false;
    settings.server = {
      bindaddress = "127.0.0.1";
      port = 9696;
      urlbase = "/prowlarr";
    };
  };

  # Local Torznab bridge serving Spanish/Latino/Dual torrents (Cinecalidad,
  # MejorTorrent, Wolfmax4k, TorrentGalaxy, 1337x) from Torrentio to Prowlarr.
  systemd.services.torrentio-torznab = {
    description = "Local Torznab bridge for Torrentio Spanish/Latino/Dual torrents";
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "simple";
      DynamicUser = true;
      ExecStart = "${torrentioTorznabScript}";
      Restart = "on-failure";
      RestartSec = "5s";
    };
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

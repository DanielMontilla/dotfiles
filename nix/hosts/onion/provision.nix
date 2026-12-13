{
  config,
  pkgs,
  lib,
  ...
}:

let
  # Declarative, idempotent infrastructure-as-code provisioner for the entire
  # media stack (Sonarr, Radarr, Prowlarr, Bazarr, Jellyfin, and Jellyseerr).
  # Reads auto-generated API keys from /var/lib/<service> and optional Jellyfin
  # admin password from /home/daniel/vpn/jellyfin.pass at runtime so ZERO secrets
  # or SQLite databases ever enter git or the Nix store.
  provisionPython = pkgs.python3.withPackages (p: [ p.pyyaml ]);

  desiredSpec = pkgs.writeText "onion-media-spec.json" (
    builtins.toJSON {
      mediaRoot = "/mnt/media";
      qbt = {
        name = "qBittorrent (VPN)";
        host = "10.200.10.2";
        port = 8080;
        tvCategory = "tv";
        movieCategory = "movies";
      };
      sonarr = {
        url = "http://127.0.0.1:8989/sonarr";
        configXml = "${config.services.sonarr.dataDir}/config.xml";
        rootFolder = "/mnt/media/library/tv";
      };
      radarr = {
        url = "http://127.0.0.1:7878/radarr";
        configXml = "${config.services.radarr.dataDir}/config.xml";
        rootFolder = "/mnt/media/library/movies";
      };
      prowlarr = {
        url = "http://127.0.0.1:9696/prowlarr";
        configXmlCandidates = [
          "/var/lib/private/prowlarr/config.xml"
          "/var/lib/prowlarr/config.xml"
        ];
        starterIndexers = [
          "Knaben"
          "TorrentsCSV"
          "BitSearch"
          "LimeTorrents"
          "YTS"
          "Nyaa.si"
          "The Pirate Bay"
        ];
        maxSpanishIndexers = 6;
      };
      bazarr = {
        configYaml = "${config.services.bazarr.dataDir}/config/config.yaml";
      };
      jellyfin = {
        url = "http://127.0.0.1:8096";
        serverName = "Montilla";
        adminUser = "daniel";
        adminEmail = "daniel@montilla.media";
        passwordFile = "/home/daniel/vpn/jellyfin.pass";
        encodingXml = "${config.services.jellyfin.configDir}/encoding.xml";
        libraries = [
          {
            name = "Movies";
            collectionType = "movies";
            path = "/mnt/media/library/movies";
          }
          {
            name = "TV Shows";
            collectionType = "tvshows";
            path = "/mnt/media/library/tv";
          }
        ];
      };
      jellyseerr = {
        url = "http://127.0.0.1:5055";
      };
      extraFileExtensions = "srt,ass,ssa,sub,idx,mka";
      customFormats = [
        {
          name = "Spanish-Latino";
          score = 1500;
          regex = "(?i)\\b(latino|lat|es[-._ ]?419|espanol[-._ ]?latino|spa[-._ ]?lat)\\b";
        }
        {
          name = "Dual-Multi-Audio";
          score = 1000;
          regex = "(?i)\\b(dual[-._ ]?audio|dual|multi)\\b";
        }
        {
          name = "Spanish-Castellano";
          score = 800;
          regex = "(?i)\\b(castellano|espanol|spanish|spa)\\b";
        }
      ];
    }
  );

  provisionScript = pkgs.writeScript "onion-media-provision" ''
    #!${provisionPython}/bin/python3
    import http.cookiejar
    import json
    import os
    import subprocess
    import time
    import urllib.error
    import urllib.parse
    import urllib.request
    import xml.etree.ElementTree as ET
    import yaml

    with open("${desiredSpec}", "r", encoding="utf-8") as f:
        SPEC = json.load(f)


    def log(msg):
        print(f"[media-provision] {msg}", flush=True)


    def read_api_key(candidates, timeout=45):
        if isinstance(candidates, str):
            candidates = [candidates]
        deadline = time.time() + timeout
        while time.time() < deadline:
            for path in candidates:
                if os.path.exists(path):
                    try:
                        root = ET.parse(path).getroot()
                        key = root.findtext("ApiKey")
                        if key and key.strip():
                            return key.strip()
                    except Exception:
                        pass
            time.sleep(1)
        return None


    def read_secret_file(path):
        if not os.path.exists(path):
            return None
        with open(path, "r", encoding="utf-8") as f:
            val = f.read().strip()
        return val or None


    def http_json(url, method="GET", payload=None, headers=None, opener=None, timeout=15):
        hdrs = {"Accept": "application/json"}
        if headers:
            hdrs.update(headers)
        data = None
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        fn = opener.open if opener is not None else urllib.request.urlopen
        with fn(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None


    def api_req(base_url, api_key, endpoint, method="GET", payload=None):
        return http_json(
            base_url.rstrip("/") + endpoint,
            method=method,
            payload=payload,
            headers={"X-Api-Key": api_key},
        )


    def wait_api(base_url, api_key, version="v3", timeout=45):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                api_req(base_url, api_key, f"/api/{version}/system/status")
                return True
            except Exception:
                time.sleep(2)
        return False


    def wait_url(url, timeout=45):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                http_json(url)
                return True
            except Exception:
                time.sleep(2)
        return False


    def set_field(fields, name, value):
        for field in fields:
            if field.get("name") == name:
                field["value"] = value
                return True
        return False


    def ensure_root_folder(app_name, base_url, api_key, path):
        if not os.path.isdir(path):
            log(f"{app_name}: skipping root folder {path} (not mounted/present)")
            return
        existing = api_req(base_url, api_key, "/api/v3/rootfolder") or []
        if any(r.get("path", "").rstrip("/") == path.rstrip("/") for r in existing):
            log(f"{app_name}: root folder {path} OK")
            return
        api_req(base_url, api_key, "/api/v3/rootfolder", "POST", {"path": path})
        log(f"{app_name}: added root folder {path}")


    def ensure_qbt_client(app_name, base_url, api_key, category_field, category_val):
        qbt = SPEC["qbt"]
        clients = api_req(base_url, api_key, "/api/v3/downloadclient") or []
        for c in clients:
            if c.get("implementation") == "QBittorrent" and c.get("name") == qbt["name"]:
                changed = False
                for k, v in [("host", qbt["host"]), ("port", qbt["port"]), (category_field, category_val)]:
                    for f in c.get("fields", []):
                        if f.get("name") == k and f.get("value") != v:
                            f["value"] = v
                            changed = True
                if not c.get("enable", False):
                    c["enable"] = True
                    changed = True
                if changed:
                    api_req(base_url, api_key, f"/api/v3/downloadclient/{c['id']}", "PUT", c)
                    log(f"{app_name}: updated download client {qbt['name']}")
                else:
                    log(f"{app_name}: download client {qbt['name']} OK")
                return

        schemas = api_req(base_url, api_key, "/api/v3/downloadclient/schema") or []
        schema = next((s for s in schemas if s.get("implementation") == "QBittorrent"), None)
        if not schema:
            log(f"{app_name}: QBittorrent schema not found")
            return
        schema["name"] = qbt["name"]
        schema["enable"] = True
        schema["priority"] = 1
        schema["removeCompletedDownloads"] = True
        schema["removeFailedDownloads"] = True
        fields = schema.get("fields", [])
        set_field(fields, "host", qbt["host"])
        set_field(fields, "port", qbt["port"])
        set_field(fields, "useSsl", False)
        set_field(fields, "username", "")
        set_field(fields, "password", "")
        set_field(fields, category_field, category_val)
        api_req(base_url, api_key, "/api/v3/downloadclient", "POST", schema)
        log(f"{app_name}: created download client {qbt['name']} ({qbt['host']}:{qbt['port']})")


    def ensure_media_management(app_name, base_url, api_key):
        cfg = api_req(base_url, api_key, "/api/v3/config/mediamanagement")
        if not cfg:
            return
        changed = False
        if not cfg.get("importExtraFiles"):
            cfg["importExtraFiles"] = True
            changed = True
        if cfg.get("extraFileExtensions") != SPEC["extraFileExtensions"]:
            cfg["extraFileExtensions"] = SPEC["extraFileExtensions"]
            changed = True
        if changed:
            api_req(base_url, api_key, f"/api/v3/config/mediamanagement/{cfg['id']}", "PUT", cfg)
            log(f"{app_name}: enabled extra file imports ({SPEC['extraFileExtensions']})")


    def ensure_spanish_custom_formats(app_name, base_url, api_key, set_radarr_language_any=False):
        existing = api_req(base_url, api_key, "/api/v3/customformat") or []
        by_name = {cf["name"]: cf for cf in existing}
        cf_scores = {}

        for desired in SPEC["customFormats"]:
            name = desired["name"]
            spec_body = {
                "name": name,
                "includeCustomFormatWhenRenaming": False,
                "specifications": [
                    {
                        "name": f"{name}-Title",
                        "implementation": "ReleaseTitleSpecification",
                        "negate": False,
                        "required": True,
                        "fields": [{"name": "value", "value": desired["regex"]}],
                    }
                ],
            }
            if name in by_name:
                cf_id = by_name[name]["id"]
            else:
                created = api_req(base_url, api_key, "/api/v3/customformat", "POST", spec_body)
                cf_id = created["id"]
                log(f"{app_name}: created custom format {name}")
            cf_scores[cf_id] = desired["score"]

        profiles = api_req(base_url, api_key, "/api/v3/qualityprofile") or []
        hd_profile = None
        for prof in profiles:
            if prof.get("name") == "HD-1080p":
                hd_profile = prof
            if prof.get("name") not in ("HD-1080p", "Any"):
                continue
            changed = False
            format_items = prof.get("formatItems") or []
            for item in format_items:
                fmt_id = item.get("format")
                if fmt_id in cf_scores and item.get("score") != cf_scores[fmt_id]:
                    item["score"] = cf_scores[fmt_id]
                    changed = True
            if set_radarr_language_any and isinstance(prof.get("language"), dict):
                if prof["language"].get("id") != -1:
                    prof["language"] = {"id": -1, "name": "Any"}
                    changed = True

            # Disable massive 25-40 GB Blu-ray Remuxes on HD-1080p so downloads
            # target crisp 2-8 GB Bluray-1080p / WEBDL-1080p encodes instead.
            if prof.get("name") == "HD-1080p":
                bluray_id = None
                remux_ids = set()
                for qitem in prof.get("items") or []:
                    q = qitem.get("quality") or {}
                    qname = (q.get("name") or qitem.get("name") or "")
                    if qname == "Bluray-1080p" and q.get("id"):
                        bluray_id = q["id"]
                    if "Remux" in qname:
                        if q.get("id"):
                            remux_ids.add(q["id"])
                        if qitem.get("allowed"):
                            qitem["allowed"] = False
                            changed = True
                    for sub in qitem.get("items") or []:
                        sq = sub.get("quality") or {}
                        if "Remux" in (sq.get("name") or "") and sub.get("allowed"):
                            sub["allowed"] = False
                            changed = True
                if bluray_id and prof.get("cutoff") in remux_ids:
                    prof["cutoff"] = bluray_id
                    changed = True

            if changed:
                api_req(base_url, api_key, f"/api/v3/qualityprofile/{prof['id']}", "PUT", prof)
                log(f"{app_name}: updated quality profile '{prof['name']}' (Spanish/Dual priority, no Remux)")
        if hd_profile is None and profiles:
            hd_profile = profiles[0]
        return hd_profile


    def ensure_prowlarr_app(base_url, api_key, app_impl, app_name, target_url, target_key):
        apps = api_req(base_url, api_key, "/api/v1/applications") or []
        for a in apps:
            if a.get("implementation") == app_impl:
                changed = False
                for k, v in [("prowlarrUrl", base_url), ("baseUrl", target_url), ("apiKey", target_key)]:
                    for f in a.get("fields", []):
                        if f.get("name") == k and f.get("value") != v:
                            f["value"] = v
                            changed = True
                if changed:
                    api_req(base_url, api_key, f"/api/v1/applications/{a['id']}", "PUT", a)
                    log(f"prowlarr: updated {app_name} sync")
                else:
                    log(f"prowlarr: {app_name} sync OK")
                return

        schemas = api_req(base_url, api_key, "/api/v1/applications/schema") or []
        schema = next((s for s in schemas if s.get("implementation") == app_impl), None)
        if not schema:
            log(f"prowlarr: {app_impl} schema not found")
            return
        schema["name"] = app_name
        schema["syncLevel"] = "fullSync"
        fields = schema.get("fields", [])
        set_field(fields, "prowlarrUrl", base_url)
        set_field(fields, "baseUrl", target_url)
        set_field(fields, "apiKey", target_key)
        api_req(base_url, api_key, "/api/v1/applications", "POST", schema)
        log(f"prowlarr: wired fullSync -> {app_name}")


    def ensure_prowlarr_indexers(base_url, api_key):
        existing = api_req(base_url, api_key, "/api/v1/indexer") or []
        existing_names = {i.get("name", "").lower() for i in existing}
        existing_es = sum(1 for i in existing if (i.get("language") or "").lower().startswith("es"))

        schemas = api_req(base_url, api_key, "/api/v1/indexer/schema") or []
        public_torrents = [
            s for s in schemas
            if s.get("privacy") == "public" and s.get("protocol") == "torrent"
        ]
        by_name = {s.get("name", "").lower(): s for s in public_torrents}

        added = 0
        # 1. Ensure general/multi-audio public torrent indexers (live-tested).
        for wanted in SPEC["prowlarr"]["starterIndexers"]:
            if wanted.lower() in existing_names:
                continue
            schema = by_name.get(wanted.lower())
            if not schema:
                continue
            schema["enable"] = True
            schema["appProfileId"] = 1
            try:
                api_req(base_url, api_key, "/api/v1/indexer", "POST", schema)
                log(f"prowlarr: added verified public indexer '{schema['name']}'")
                existing_names.add(schema["name"].lower())
                added += 1
            except Exception:
                pass

        # 2. Auto-discover & live-test public Spanish (es-ES / es-419) torrent indexers
        #    so Spanish dubs / Latino / Castellano releases are actually found.
        max_es = SPEC["prowlarr"].get("maxSpanishIndexers", 6)
        if existing_es < max_es:
            es_candidates = [
                s for s in public_torrents
                if (s.get("language") or "").lower().startswith("es")
                and s.get("name", "").lower() not in existing_names
            ]
            # Prefer well-known Spanish trackers first.
            preferred = ("dontorrent", "mejortorrent", "elitetorrent", "divxtotal", "subtorrents", "wolfmax", "grantorrent", "cinecalidad")
            es_candidates.sort(key=lambda s: (
                0 if any(p in s.get("name", "").lower() for p in preferred) else 1,
                s.get("name", "").lower(),
            ))
            for schema in es_candidates:
                if existing_es >= max_es:
                    break
                # Skip schemas requiring credentials/cookies.
                req_empty = [
                    f for f in (schema.get("fields") or [])
                    if f.get("name") in ("username", "password", "cookie", "apikey")
                ]
                if req_empty:
                    continue
                schema["enable"] = True
                schema["appProfileId"] = 1
                try:
                    api_req(base_url, api_key, "/api/v1/indexer", "POST", schema)
                    log(f"prowlarr: added verified Spanish indexer '{schema['name']}' ({schema.get('language')})")
                    existing_names.add(schema["name"].lower())
                    existing_es += 1
                    added += 1
                except Exception:
                    pass

        if added:
            try:
                api_req(base_url, api_key, "/api/v1/command", "POST", {"name": "ApplicationIndexerSync"})
                log(f"prowlarr: synced {added} new indexer(s) to Sonarr & Radarr")
            except Exception as e:
                log(f"prowlarr: sync command skipped ({e})")
        else:
            log(f"prowlarr: {len(existing)} indexer(s) active ({existing_es} Spanish)")


    def ensure_bazarr_wiring(sonarr_key, radarr_key):
        path = SPEC["bazarr"]["configYaml"]
        if not os.path.exists(path):
            log("bazarr: config.yaml not present yet; skipping")
            return
        with open(path, "r", encoding="utf-8") as f:
            data = yaml.safe_load(f) or {}
        if not isinstance(data, dict):
            return

        changed = False
        gen = data.setdefault("general", {})
        if sonarr_key and not gen.get("use_sonarr"):
            gen["use_sonarr"] = True
            changed = True
        if radarr_key and not gen.get("use_radarr"):
            gen["use_radarr"] = True
            changed = True

        if sonarr_key:
            s = data.setdefault("sonarr", {})
            desired_s = {"ip": "127.0.0.1", "port": 8989, "base_url": "/sonarr", "apikey": sonarr_key, "ssl": False}
            for k, v in desired_s.items():
                if s.get(k) != v:
                    s[k] = v
                    changed = True

        if radarr_key:
            r = data.setdefault("radarr", {})
            desired_r = {"ip": "127.0.0.1", "port": 7878, "base_url": "/radarr", "apikey": radarr_key, "ssl": False}
            for k, v in desired_r.items():
                if r.get(k) != v:
                    r[k] = v
                    changed = True

        if changed:
            st = os.stat(path)
            tmp = path + ".provision.tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                yaml.safe_dump(data, f, sort_keys=False)
            os.chown(tmp, st.st_uid, st.st_gid)
            os.chmod(tmp, st.st_mode & 0o777)
            os.replace(tmp, path)
            subprocess.run(["${pkgs.systemd}/bin/systemctl", "restart", "bazarr.service"], check=False)
            log("bazarr: wired Sonarr & Radarr in config.yaml and restarted bazarr")
        else:
            log("bazarr: Sonarr & Radarr wiring OK")


    def ensure_jellyfin_vaapi():
        path = SPEC["jellyfin"]["encodingXml"]
        if not os.path.exists(path):
            log("jellyfin: encoding.xml not created yet; skipping VA-API patch")
            return
        tree = ET.parse(path)
        root = tree.getroot()
        desired = {
            "HardwareAccelerationType": "vaapi",
            "VaapiDevice": "/dev/dri/renderD128",
            "EnableHardwareEncoding": "true",
        }
        changed = False
        for tag, val in desired.items():
            el = root.find(tag)
            if el is None:
                el = ET.SubElement(root, tag)
            if (el.text or "").strip() != val:
                el.text = val
                changed = True

        codecs_el = root.find("HardwareDecodingCodecs")
        if codecs_el is None:
            codecs_el = ET.SubElement(root, "HardwareDecodingCodecs")
        existing_codecs = [c.text for c in codecs_el.findall("string") if c.text]
        if not existing_codecs:
            for codec in ("h264", "mpeg2video", "vc1"):
                s = ET.SubElement(codecs_el, "string")
                s.text = codec
            changed = True

        if changed:
            st = os.stat(path)
            tmp = path + ".provision.tmp"
            tree.write(tmp, encoding="utf-8", xml_declaration=True)
            os.chown(tmp, st.st_uid, st.st_gid)
            os.chmod(tmp, st.st_mode & 0o777)
            os.replace(tmp, path)
            subprocess.run(["${pkgs.systemd}/bin/systemctl", "restart", "jellyfin.service"], check=False)
            log("jellyfin: configured Intel Ivy Bridge VA-API (/dev/dri/renderD128) and restarted jellyfin")
        else:
            log("jellyfin: VA-API config OK")


    def ensure_jellyfin_wizard_and_libraries():
        jf = SPEC["jellyfin"]
        pw = read_secret_file(jf["passwordFile"])
        if not pw:
            log(f"jellyfin: {jf['passwordFile']} not found; skipping automated wizard/library provisioning")
            return False

        base = jf["url"].rstrip("/")
        if not wait_url(f"{base}/System/Info/Public"):
            log("jellyfin: API not reachable")
            return False

        info = http_json(f"{base}/System/Info/Public") or {}
        if not info.get("StartupWizardCompleted", False):
            log("jellyfin: completing startup wizard declaratively")
            http_json(
                f"{base}/Startup/Configuration",
                method="POST",
                payload={
                    "ServerName": jf["serverName"],
                    "UICulture": "en-US",
                    "MetadataCountryCode": "US",
                    "PreferredMetadataLanguage": "en",
                },
            )
            http_json(f"{base}/Startup/FirstUser", method="GET")
            http_json(
                f"{base}/Startup/User",
                method="POST",
                payload={"Name": jf["adminUser"], "Password": pw},
            )
            http_json(
                f"{base}/Startup/RemoteAccess",
                method="POST",
                payload={"EnableRemoteAccess": False, "EnableAutomaticPortMapping": False},
            )
            http_json(f"{base}/Startup/Complete", method="POST", payload={})
            log(f"jellyfin: startup wizard completed (ServerName='{jf['serverName']}', admin='{jf['adminUser']}')")
            time.sleep(2)
        else:
            log("jellyfin: startup wizard already completed")

        auth_header = 'MediaBrowser Client="onion-provision", Device="onion", DeviceId="onion-provision-1", Version="1.0.0"'
        auth = http_json(
            f"{base}/Users/AuthenticateByName",
            method="POST",
            headers={"Authorization": auth_header},
            payload={"Username": jf["adminUser"], "Pw": pw},
        )
        token = (auth or {}).get("AccessToken")
        if not token:
            log("jellyfin: failed to authenticate admin user")
            return False

        token_hdr = {"Authorization": f'{auth_header}, Token="{token}"'}
        existing = http_json(f"{base}/Library/VirtualFolders", headers=token_hdr) or []
        existing_names = {v.get("Name") for v in existing}

        for lib_spec in jf["libraries"]:
            if lib_spec["name"] in existing_names:
                log(f"jellyfin: library '{lib_spec['name']}' OK")
                continue
            if not os.path.isdir(lib_spec["path"]):
                log(f"jellyfin: skipping library '{lib_spec['name']}' ({lib_spec['path']} not mounted)")
                continue
            qs = urllib.parse.urlencode({
                "name": lib_spec["name"],
                "collectionType": lib_spec["collectionType"],
                "paths": lib_spec["path"],
                "refreshLibrary": "true",
            })
            http_json(
                f"{base}/Library/VirtualFolders?{qs}",
                method="POST",
                headers=token_hdr,
                payload={"LibraryOptions": {"EnableRealtimeMonitor": True}},
            )
            log(f"jellyfin: added library '{lib_spec['name']}' -> {lib_spec['path']}")
        return True


    def ensure_jellyseerr(sonarr_key, sonarr_prof, radarr_key, radarr_prof):
        jf = SPEC["jellyfin"]
        pw = read_secret_file(jf["passwordFile"])
        if not pw:
            return
        base = SPEC["jellyseerr"]["url"].rstrip("/")
        if not wait_url(f"{base}/api/v1/settings/public"):
            log("jellyseerr: API not reachable")
            return
        pub = http_json(f"{base}/api/v1/settings/public") or {}
        if pub.get("initialized", False):
            log("jellyseerr: already initialized")
            return

        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

        http_json(
            f"{base}/api/v1/auth/jellyfin",
            method="POST",
            opener=opener,
            payload={
                "username": jf["adminUser"],
                "password": pw,
                "hostname": "127.0.0.1",
                "port": 8096,
                "useSsl": False,
                "urlBase": "",
                "email": jf["adminEmail"],
                "serverType": 2,
            },
        )
        log("jellyseerr: linked Jellyfin admin account")

        libs = http_json(f"{base}/api/v1/settings/jellyfin/library?sync=true", opener=opener) or []
        lib_ids = [str(l["id"]) for l in libs if l.get("id")]
        if lib_ids:
            http_json(
                f"{base}/api/v1/settings/jellyfin/library?enable={','.join(lib_ids)}",
                opener=opener,
            )
            log(f"jellyseerr: enabled {len(lib_ids)} Jellyfin library(ies)")

        if sonarr_key and sonarr_prof:
            existing_s = http_json(f"{base}/api/v1/settings/sonarr", opener=opener) or []
            if not existing_s:
                http_json(
                    f"{base}/api/v1/settings/sonarr",
                    method="POST",
                    opener=opener,
                    payload={
                        "name": "Sonarr",
                        "hostname": "127.0.0.1",
                        "port": 8989,
                        "apiKey": sonarr_key,
                        "useSsl": False,
                        "baseUrl": "/sonarr",
                        "activeProfileId": sonarr_prof["id"],
                        "activeProfileName": sonarr_prof["name"],
                        "activeDirectory": SPEC["sonarr"]["rootFolder"],
                        "is4k": False,
                        "isDefault": True,
                        "externalUrl": "http://montilla.media/sonarr",
                        "syncEnabled": True,
                        "preventSearch": False,
                        "enableSeasonFolders": True,
                    },
                )
                log("jellyseerr: wired Sonarr")

        if radarr_key and radarr_prof:
            existing_r = http_json(f"{base}/api/v1/settings/radarr", opener=opener) or []
            if not existing_r:
                http_json(
                    f"{base}/api/v1/settings/radarr",
                    method="POST",
                    opener=opener,
                    payload={
                        "name": "Radarr",
                        "hostname": "127.0.0.1",
                        "port": 7878,
                        "apiKey": radarr_key,
                        "useSsl": False,
                        "baseUrl": "/radarr",
                        "activeProfileId": radarr_prof["id"],
                        "activeProfileName": radarr_prof["name"],
                        "activeDirectory": SPEC["radarr"]["rootFolder"],
                        "minimumAvailability": "released",
                        "is4k": False,
                        "isDefault": True,
                        "externalUrl": "http://montilla.media/radarr",
                        "syncEnabled": True,
                        "preventSearch": False,
                    },
                )
                log("jellyseerr: wired Radarr")

        http_json(f"{base}/api/v1/settings/initialize", method="POST", opener=opener, payload={})
        log("jellyseerr: initialization completed declaratively")


    def main():
        sonarr_key = read_api_key(SPEC["sonarr"]["configXml"])
        radarr_key = read_api_key(SPEC["radarr"]["configXml"])
        prowlarr_key = read_api_key(SPEC["prowlarr"]["configXmlCandidates"])
        sonarr_prof = None
        radarr_prof = None

        if sonarr_key and wait_api(SPEC["sonarr"]["url"], sonarr_key, "v3"):
            try:
                ensure_root_folder("sonarr", SPEC["sonarr"]["url"], sonarr_key, SPEC["sonarr"]["rootFolder"])
                ensure_qbt_client("sonarr", SPEC["sonarr"]["url"], sonarr_key, "tvCategory", SPEC["qbt"]["tvCategory"])
                ensure_media_management("sonarr", SPEC["sonarr"]["url"], sonarr_key)
                sonarr_prof = ensure_spanish_custom_formats("sonarr", SPEC["sonarr"]["url"], sonarr_key, set_radarr_language_any=False)
            except Exception as e:
                log(f"sonarr: provisioning error: {e}")

        if radarr_key and wait_api(SPEC["radarr"]["url"], radarr_key, "v3"):
            try:
                ensure_root_folder("radarr", SPEC["radarr"]["url"], radarr_key, SPEC["radarr"]["rootFolder"])
                ensure_qbt_client("radarr", SPEC["radarr"]["url"], radarr_key, "movieCategory", SPEC["qbt"]["movieCategory"])
                ensure_media_management("radarr", SPEC["radarr"]["url"], radarr_key)
                radarr_prof = ensure_spanish_custom_formats("radarr", SPEC["radarr"]["url"], radarr_key, set_radarr_language_any=True)
            except Exception as e:
                log(f"radarr: provisioning error: {e}")

        if prowlarr_key and wait_api(SPEC["prowlarr"]["url"], prowlarr_key, "v1"):
            try:
                if sonarr_key:
                    ensure_prowlarr_app(SPEC["prowlarr"]["url"], prowlarr_key, "Sonarr", "Sonarr", SPEC["sonarr"]["url"], sonarr_key)
                if radarr_key:
                    ensure_prowlarr_app(SPEC["prowlarr"]["url"], prowlarr_key, "Radarr", "Radarr", SPEC["radarr"]["url"], radarr_key)
                ensure_prowlarr_indexers(SPEC["prowlarr"]["url"], prowlarr_key)
            except Exception as e:
                log(f"prowlarr: provisioning error: {e}")

        try:
            ensure_bazarr_wiring(sonarr_key, radarr_key)
        except Exception as e:
            log(f"bazarr: provisioning error: {e}")

        try:
            ensure_jellyfin_vaapi()
        except Exception as e:
            log(f"jellyfin: VA-API provisioning error: {e}")

        jf_ready = False
        try:
            jf_ready = ensure_jellyfin_wizard_and_libraries()
        except Exception as e:
            log(f"jellyfin: wizard/library provisioning error: {e}")

        if jf_ready:
            try:
                ensure_jellyseerr(sonarr_key, sonarr_prof, radarr_key, radarr_prof)
            except Exception as e:
                log(f"jellyseerr: provisioning error: {e}")

        log("provisioning pass complete")


    if __name__ == "__main__":
        main()
  '';
in
{
  systemd.services.media-provision = {
    description = "Declaratively wire Sonarr, Radarr, Prowlarr, Bazarr, qBittorrent, Jellyfin, and Jellyseerr";
    after = [
      "mnt-media.mount"
      "media-dirs-init.service"
      "vpn-us-mia.service"
      "qbittorrent.service"
      "sonarr.service"
      "radarr.service"
      "prowlarr.service"
      "bazarr.service"
      "jellyfin.service"
      "jellyseerr.service"
    ];
    wants = [
      "sonarr.service"
      "radarr.service"
      "prowlarr.service"
      "bazarr.service"
      "jellyfin.service"
      "jellyseerr.service"
      "qbittorrent.service"
    ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${provisionScript}";
    };
  };
}

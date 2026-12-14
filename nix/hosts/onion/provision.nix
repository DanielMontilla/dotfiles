{
  pkgs,
  ...
}:

let
  # Declarative, idempotent infrastructure-as-code provisioner for Prowlarr.
  # Exports Prowlarr's auto-generated API key to /var/lib/media-provision/prowlarr.key
  # (root:media 0640) and provisions starter, Spanish, and Torrentio Torznab indexers
  # at runtime so ZERO secrets or SQLite databases ever enter git or the Nix store.
  desiredSpec = pkgs.writeText "onion-media-spec.json" (
    builtins.toJSON {
      prowlarr = {
        url = "http://127.0.0.1:9696/prowlarr";
        apiKeyFile = "/var/lib/media-provision/prowlarr.key";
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
        torrentioBridge = {
          name = "Torrentio (Spanish/Dual)";
          baseUrl = "http://127.0.0.1:9118";
          apiPath = "/api";
        };
      };
    }
  );

  provisionScript = pkgs.writeScript "onion-media-provision" ''
    #!${pkgs.python3}/bin/python3
    import copy
    import grp
    import json
    import os
    import time
    import urllib.request
    import xml.etree.ElementTree as ET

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


    def http_json(url, method="GET", payload=None, headers=None, timeout=15):
        hdrs = {"Accept": "application/json"}
        if headers:
            hdrs.update(headers)
        data = None
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None


    def api_req(base_url, api_key, endpoint, method="GET", payload=None):
        return http_json(
            base_url.rstrip("/") + endpoint,
            method=method,
            payload=payload,
            headers={"X-Api-Key": api_key},
        )


    def wait_api(base_url, api_key, version="v1", timeout=45):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                api_req(base_url, api_key, f"/api/{version}/system/status")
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


    def export_shared_api_key(key_file, api_key, label):
        if not key_file or not api_key:
            return
        key_dir = os.path.dirname(key_file)
        os.makedirs(key_dir, exist_ok=True)
        media_gid = grp.getgrnam("media").gr_gid
        os.chown(key_dir, 0, media_gid)
        os.chmod(key_dir, 0o750)
        if os.path.exists(key_file):
            with open(key_file, "r", encoding="utf-8") as f:
                if f.read().strip() == api_key:
                    os.chown(key_file, 0, media_gid)
                    os.chmod(key_file, 0o640)
                    log(f"{label}: API key file {key_file} OK")
                    return
        tmp = key_file + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(api_key + "\n")
        os.chown(tmp, 0, media_gid)
        os.chmod(tmp, 0o640)
        os.replace(tmp, key_file)
        log(f"{label}: exported API key to {key_file} (root:media 0640)")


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
        # 0. Wire local Torrentio Spanish/Latino/Dual Torznab bridge (Cinecalidad,
        #    MejorTorrent, Wolfmax4k, TorrentGalaxy, 1337x).
        bridge = SPEC["prowlarr"].get("torrentioBridge") or {}
        if bridge.get("name") and bridge.get("baseUrl"):
            bname = bridge["name"]
            burl = bridge["baseUrl"]
            bpath = bridge.get("apiPath", "/api")
            # Wait briefly for local torrentio-torznab.service to accept connections.
            bridge_up = False
            deadline = time.time() + 15
            while time.time() < deadline:
                try:
                    with urllib.request.urlopen(f"{burl}{bpath}?t=caps", timeout=3) as resp:
                        if resp.status == 200:
                            bridge_up = True
                            break
                except Exception:
                    time.sleep(1)

            if bridge_up:
                existing_bridge = next((i for i in existing if i.get("name") == bname), None)
                if existing_bridge is not None:
                    updated_b = copy.deepcopy(existing_bridge)
                    updated_b["enable"] = True
                    updated_b["priority"] = 15
                    set_field(updated_b.get("fields") or [], "baseUrl", burl)
                    set_field(updated_b.get("fields") or [], "apiPath", bpath)
                    if updated_b != existing_bridge:
                        api_req(base_url, api_key, f"/api/v1/indexer/{existing_bridge['id']}", "PUT", updated_b)
                        log(f"prowlarr: updated '{bname}' Torznab bridge")
                        added += 1
                    else:
                        log(f"prowlarr: '{bname}' Torznab bridge OK")
                else:
                    torznab_schema = next((s for s in schemas if s.get("implementation") == "Torznab"), None)
                    if torznab_schema:
                        t_body = copy.deepcopy(torznab_schema)
                        t_body["name"] = bname
                        t_body["enable"] = True
                        t_body["priority"] = 15
                        t_body["appProfileId"] = 1
                        fields = t_body.get("fields") or []
                        set_field(fields, "baseUrl", burl)
                        set_field(fields, "apiPath", bpath)
                        set_field(fields, "apiKey", "")
                        set_field(fields, "minimumSeeders", 1)
                        try:
                            api_req(base_url, api_key, "/api/v1/indexer", "POST", t_body)
                            log(f"prowlarr: added '{bname}' Torznab bridge ({burl}{bpath})")
                            existing_names.add(bname.lower())
                            added += 1
                        except Exception as e:
                            log(f"prowlarr: failed adding '{bname}' Torznab bridge: {e}")
            else:
                log(f"prowlarr: local {burl}{bpath} not reachable yet; skipping '{bname}'")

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
            log(f"prowlarr: provisioned {added} indexer change(s) ({existing_es} Spanish)")
        else:
            log(f"prowlarr: {len(existing)} indexer(s) active ({existing_es} Spanish)")


    def main():
        prowlarr_key = read_api_key(SPEC["prowlarr"]["configXmlCandidates"])

        if prowlarr_key:
            try:
                export_shared_api_key(SPEC["prowlarr"].get("apiKeyFile"), prowlarr_key, "prowlarr")
            except Exception as e:
                log(f"prowlarr: API key export error: {e}")

        if prowlarr_key and wait_api(SPEC["prowlarr"]["url"], prowlarr_key, "v1"):
            try:
                ensure_prowlarr_indexers(SPEC["prowlarr"]["url"], prowlarr_key)
            except Exception as e:
                log(f"prowlarr: provisioning error: {e}")
        elif not prowlarr_key:
            log("prowlarr: config.xml ApiKey not found; skipping provisioning")
        else:
            log("prowlarr: API not reachable; skipping provisioning")

        log("provisioning pass complete")


    if __name__ == "__main__":
        main()
  '';
in
{
  systemd.services.media-provision = {
    description = "Declaratively provision Prowlarr indexers and export Prowlarr API key";
    after = [
      "mnt-media.mount"
      "media-dirs-init.service"
      "vpn-us-mia.service"
      "qbittorrent.service"
      "prowlarr.service"
      "torrentio-torznab.service"
    ];
    wants = [
      "prowlarr.service"
      "torrentio-torznab.service"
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

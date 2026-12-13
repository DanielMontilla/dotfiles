#!/usr/bin/env python3
"""Merge keys from a tracked JSON overlay into a local JSON file.

Used for apps (like Antigravity CLI) that store user preferences and
per-machine state (selected model, trusted workspaces) in the same file.
Symlinking would dirty the repo; merging updates only the managed keys
while preserving everything else on the host.
"""

import json
import os
import sys
import tempfile


def deep_merge(base: dict, overlay: dict) -> dict:
    result = dict(base)
    for key, value in overlay.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = deep_merge(result[key], value)
        else:
            result[key] = value
    return result


def main() -> int:
    if len(sys.argv) != 3:
        print(f"Usage: {sys.argv[0]} <overlay.json> <target.json>", file=sys.stderr)
        return 1

    overlay_path = os.path.expanduser(sys.argv[1])
    target_path = os.path.expanduser(sys.argv[2])

    with open(overlay_path, "r", encoding="utf-8") as f:
        overlay = json.load(f)

    existing = {}
    if os.path.exists(target_path):
        with open(target_path, "r", encoding="utf-8") as f:
            raw = f.read().strip()
            if raw:
                existing = json.loads(raw)

    merged = deep_merge(existing, overlay)

    if os.path.islink(target_path):
        os.unlink(target_path)

    os.makedirs(os.path.dirname(target_path), exist_ok=True)
    rendered = json.dumps(merged, indent=2) + "\n"

    if os.path.exists(target_path):
        with open(target_path, "r", encoding="utf-8") as f:
            if f.read() == rendered:
                return 0

    fd, tmp_path = tempfile.mkstemp(dir=os.path.dirname(target_path), prefix=".merge-json.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(rendered)
        os.replace(tmp_path, target_path)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

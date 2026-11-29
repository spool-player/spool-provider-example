#!/usr/bin/env python3
import hashlib
import json
import pathlib
import re

root = pathlib.Path(__file__).resolve().parents[1]
lock = json.loads((root / "sdk.lock.json").read_text(encoding="utf-8"))
manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
if any(not isinstance(document, dict) or type(document.get("format")) is not int or document["format"] != 3
       for document in (lock, manifest)):
    raise SystemExit("SDK lock and manifest must both declare format 3")
if lock.get("upstream") != "https://github.com/spool-player/spool":
    raise SystemExit("SDK lock must identify the upstream Spool repository")
if not isinstance(lock.get("revision"), str) or not re.fullmatch(r"[0-9a-f]{40}", lock["revision"]):
    raise SystemExit("SDK lock must pin a full upstream revision")
files = lock.get("files")
sdk_dir = root / "sdk"
sdk = set()
for path in [sdk_dir, *sdk_dir.rglob("*")]:
    name = path.relative_to(root).as_posix()
    if path.is_symlink():
        raise SystemExit(f"SDK pin cannot include symlinks: {name}")
    if path.is_file():
        sdk.add(name)
if not isinstance(files, dict) or not files or files.keys() != sdk:
    raise SystemExit("SDK lock must list every vendored SDK file")
for name, expected in sorted(files.items()):
    if not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise SystemExit(f"Invalid SDK SHA-256: {name}")
    actual = hashlib.sha256((root / name).read_bytes()).hexdigest()
    if actual != expected:
        raise SystemExit(f"SDK pin mismatch: {name}")
print(f"Verified {len(files)} pinned Spool SDK files at {lock['revision']}")

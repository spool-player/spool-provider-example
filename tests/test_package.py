#!/usr/bin/env python3
"""Offline release checks using the pinned packager."""

import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
PACKAGER = ROOT / "sdk" / "spool-provider.py"
SDK_CHECK = ROOT / "tools" / "check-sdk.py"
MANIFEST = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
PACKAGE_NAME = f"{MANIFEST['id']}-{MANIFEST['version']}.szo"
SDK = runpy.run_path(str(PACKAGER))


def pack(*args):
    return subprocess.run([sys.executable, str(PACKAGER), *args], check=True, capture_output=True, text=True)


class PackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        workspace = tempfile.TemporaryDirectory()
        cls.addClassCleanup(workspace.cleanup)
        cls.workspace = Path(workspace.name)
        cls.package = cls.workspace / PACKAGE_NAME
        pack("build", ROOT, "--output", cls.package)

    def test_package_uses_canonical_archive_metadata(self):
        expected = {"manifest.json", "LICENSE", "NOTICE", "logic/films.mjs", "logic/listing.mjs",
                    "logic/provider.mjs", "ui/Files.qml", "assets/icon.svg"}
        tar = SDK["decompress"](self.package.read_bytes())
        with tarfile.open(fileobj=io.BytesIO(tar), mode="r:") as archive:
            self.assertEqual(archive.getnames(), sorted(expected))
            for member in archive:
                self.assertTrue(member.isfile(), member.name)
                self.assertEqual((member.mode, member.mtime, member.uid, member.gid), (0o644, 0, 0, 0), member.name)
                self.assertEqual((member.uname, member.gname), ("", ""), member.name)
                self.assertEqual(archive.extractfile(member).read(), (ROOT / member.name).read_bytes())

    def test_identical_bytes_from_a_different_checkout(self):
        other = self.workspace / "copy"
        other.mkdir()
        for root in SDK["ROOTS"]:
            src, dst = ROOT / root, other / root
            if src.is_dir():
                shutil.copytree(src, dst)
            else:
                shutil.copyfile(src, dst)
        for path in other.rglob("*"):
            if path.is_file():
                path.chmod(0o600)
                os.utime(path, (123456789, 123456789))
        (other / "tests").mkdir()
        (other / "tests" / "fixture.txt").write_text("local fixture", encoding="utf-8")
        second = other / "dist" / PACKAGE_NAME
        pack("build", other)
        self.assertEqual(second.read_bytes(), self.package.read_bytes())

    def test_manifest_describes_the_public_source_and_picker(self):
        self.assertEqual(MANIFEST["id"], "example.open-movies")
        self.assertEqual(MANIFEST["format"], 3)
        self.assertEqual(MANIFEST["entry"], "logic/provider.mjs")
        self.assertEqual(MANIFEST["origins"], ["https://download.blender.org", "https://upload.wikimedia.org"])
        self.assertCountEqual(MANIFEST["capabilities"], ["search", "downloads"])
        self.assertEqual(MANIFEST["ui"], {"picker": "ui/Files.qml"})

    def test_validation_and_feed_match_the_manifest_and_archive(self):
        self.assertEqual(pack("validate", self.package).stdout.strip(), f"{MANIFEST['id']} {MANIFEST['version']} ok")
        url = f"https://example.invalid/releases/{PACKAGE_NAME}"
        feed = json.loads(pack("feed", self.package, "--url", url).stdout)
        data = self.package.read_bytes()
        self.assertEqual(feed, {
            **{key: MANIFEST[key] for key in ("format", "id", "name", "version", "summary", "publisher", "homepage")},
            "url": url, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
        })

    def test_invalid_manifests_and_qml_imports_fail_validation(self):
        source = SDK["collect"](ROOT)
        for change, reason in [({"format": 2}, "format 3"), ({"api": 3}, "manifest.api"),
                               ({"capabilities": ["search", "search"]}, "duplicate capability"),
                               ({"capabilities": ["madeUpFeature"]}, "known capability"),
                               ({"summary": []}, "summary must be a string"),
                               ({"icon": {}}, "icon must be a string"),
                               ({"origins": "https://example.invalid"}, "origins must be an array"),
                               ({"ui": {"picker": []}}, "missing QML file"),
                               ({"ui": {"picker": "ui/Missing.qml"}}, "missing QML file")]:
            with self.subTest(change=change):
                candidate = {**source, "manifest.json": json.dumps({**MANIFEST, **change}).encode()}
                with self.assertRaisesRegex(ValueError, reason):
                    SDK["validate"](candidate)
        with self.assertRaisesRegex(ValueError, "modules Spool does not provide"):
            SDK["validate"]({**source, "ui/Files.qml": b"import QtWebEngine\n"})

    def test_validation_rejects_duplicate_archive_members(self):
        tar = io.BytesIO()
        entries = SDK["collect"](ROOT)
        with tarfile.open(fileobj=tar, mode="w:", format=tarfile.USTAR_FORMAT) as archive:
            for name in [*entries, "manifest.json"]:
                member = tarfile.TarInfo(name)
                member.size = len(entries[name])
                archive.addfile(member, io.BytesIO(entries[name]))
        duplicate = self.workspace / "duplicate.szo"
        duplicate.write_bytes(SDK["compress"](tar.getvalue()))
        with self.assertRaisesRegex(ValueError, "duplicate or case-colliding path: manifest.json"):
            SDK["read"](duplicate)


class SdkPinTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.checkout = Path(workspace.name)
        self.check = self.checkout / "tools" / SDK_CHECK.name
        self.check.parent.mkdir()
        shutil.copyfile(SDK_CHECK, self.check)
        shutil.copytree(ROOT / "sdk", self.checkout / "sdk")
        for filename in ("sdk.lock.json", "manifest.json"):
            shutil.copyfile(ROOT / filename, self.checkout / filename)

    def verify(self):
        return subprocess.run([sys.executable, str(self.check)], capture_output=True, text=True)

    def test_pin_verifies_the_original_and_detects_changed_bytes(self):
        self.assertEqual(self.verify().returncode, 0)
        (self.checkout / "sdk" / "provider.d.ts").write_text("changed", encoding="utf-8")
        result = self.verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SDK pin mismatch: sdk/provider.d.ts", result.stderr)

    def test_pin_covers_every_vendored_file(self):
        locked_path = self.checkout / "sdk" / "LICENSE"
        content = locked_path.read_bytes()
        locked_path.unlink()
        self.assertIn("must list every vendored SDK file", self.verify().stderr)
        locked_path.write_bytes(content)
        (self.checkout / "sdk" / "new.txt").touch()
        self.assertIn("must list every vendored SDK file", self.verify().stderr)

    @unittest.skipUnless(os.name == "posix", "creating symlinks may require elevated privileges on Windows")
    def test_pin_does_not_follow_symbolic_links(self):
        (self.checkout / "sdk" / "alias").symlink_to(ROOT / "sdk", target_is_directory=True)
        result = self.verify()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SDK pin cannot include symlinks: sdk/alias", result.stderr)


if __name__ == "__main__":
    unittest.main()

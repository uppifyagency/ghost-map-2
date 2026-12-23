"""Audit the public checkout and build a ZIP from the verified extension directory."""
import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import zipfile

ICONS = {str(n): f"icons/{n}.png" for n in (16, 32, 48, 128)}
FILES = {"manifest.json", "panel.html", "panel.css", "panel.js", "sw.js",
         "content.js", "main-world.js", *ICONS.values()}
STATIC = {"static/" + f for f in ({"manifest.json", "panel.html"} | set(ICONS.values()))}
PRIVATE = re.compile(
    rb"/(?:Users|home)/[^/\s]+/|\.evidence/[a-z0-9]|nativeMessagin[g]|"
    rb"-----BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[a-z0-9]{30,}|"
    rb"github_pat_[a-z0-9_]{50,}|(?:AKIA|ASIA)[A-Z0-9]{16}|"
    rb"(?i:Bearer\s+[a-z0-9._-]{20,}|(?:api_key|password|token)[\"']?\s*[:=]\s*[\"'][^\s\"']{12,})",
    re.I,
)
PUBLIC = re.compile(
    r"README\.md|LICENSE|\.gitignore|package(?:-lock)?\.json|tsconfig\.json|"
    r"\.github/workflows/(?:ci|release)\.yml|docs/[\w.-]+\.md|docs/assets/[\w-]+\.svg|"
    r"scripts/(?:build\.mjs|package\.mjs|manifest\.test\.mjs|(?:test_)?release\.py)|"
    r"src/(?:[\w-]+/)*[\w.-]+\.(?:tsx?|css)|src/export/AREA-RUN\.md|src/core/mutation-check\.py"
)


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def audit_source():
    tracked = subprocess.check_output(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"]).decode().split("\0")[:-1]
    require("package.json" in tracked, "Run from the public repository root")
    scripts = json.loads(Path("package.json").read_bytes())["scripts"]
    require("smoke" in scripts and "e2e" not in scripts, "Expected the public build scripts")
    for name in tracked:
        path = Path(name)
        require(PUBLIC.fullmatch(name) or name in STATIC,
                "Unexpected source path: " + name)
        require(not path.is_symlink() and path.is_file(), "Invalid source: " + name)
        require(not PRIVATE.search(path.read_bytes()), "Private marker in " + name)
    print(f"Checked {len(tracked)} source files")


def package(tag):
    root = Path("extension")
    require(root.is_dir() and not root.is_symlink(), "Run npm run verify first")
    files = {}
    for path in root.rglob("*"):
        name = path.relative_to(root).as_posix()
        require(not path.is_symlink(), "Symlink in extension")
        if path.is_dir() and name == "icons":
            continue
        require(name in FILES and path.is_file(), "Unexpected package entry: " + name)
        data = path.read_bytes()
        require(data and not PRIVATE.search(data), "Empty or private content in " + name)
        if name.endswith(".png"):
            size = int(path.stem)
            require(data.startswith(b"\x89PNG\r\n\x1a\n") and data[16:24] == struct.pack(">II", size, size),
                    "Wrong icon: " + name)
        else:
            emails = set(re.findall(rb"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}", data))
            require(not emails - {b"user@domain.com", b"abc@xxx.com"}, "Unexpected address in " + name)
            data = re.sub(rb"(?m)^(?://#|/\*#) sourceMappingURL=[^\r\n]+$", b"", data)
        files[name] = data
    require(files.keys() == FILES, "Incomplete package")
    manifest = json.loads(files["manifest.json"])
    require(manifest["icons"] == manifest["action"]["default_icon"] == ICONS, "Icon mismatch")
    require(manifest["manifest_version"] == 3 and "key" not in manifest, "Unexpected manifest")
    version = manifest["version"]
    require(re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}", version)
            and all(int(n) <= 65535 for n in version.split(".")) and version != "0.0.0",
            "Invalid version")
    require(version == json.loads(Path("package.json").read_bytes())["version"]
            and tag == "v" + version, "Tag, manifest and package version must agree")
    archive = Path(f"ghost-map-2-{tag}.zip")
    with zipfile.ZipFile(archive, "w") as out:
        for name in sorted(files):
            out.writestr(zipfile.ZipInfo(name, (2020, 1, 1, 0, 0, 0)), files[name], zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(archive) as check:
        require(check.namelist() == sorted(files) and all(check.read(n) == files[n] for n in files),
                "ZIP verification failed")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    Path(str(archive) + ".sha256").write_text(f"{digest}  {archive.name}\n")
    print(f"Verified {len(files)} entries in {archive}")


if __name__ == "__main__":
    require(len(sys.argv) == 2, "Usage: python3 scripts/release.py --audit or vX.Y.Z")
    if sys.argv[1] == "--audit":
        audit_source()
    else:
        package(sys.argv[1])

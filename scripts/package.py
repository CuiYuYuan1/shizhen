"""Build the same installable extension ZIP locally and on GitHub Releases."""
import hashlib
import json
import os
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "extension"
manifest = json.loads((EXT / "manifest.json").read_bytes())
version = manifest["version"]
if version != json.loads((ROOT / "package.json").read_bytes())["version"]:
    raise SystemExit("package.json and manifest.json versions differ")
if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ["GITHUB_REF_NAME"] != f"v{version}":
    raise SystemExit("Release tag must match manifest version")

dist = ROOT / "dist"
dist.mkdir(exist_ok=True)
archive = dist / f"shizhen-{version}.zip"
entries = {"LICENSE": ROOT / "LICENSE"}
for path in EXT.rglob("*"):
    if path.is_file() and not any(p.startswith(".") for p in path.relative_to(EXT).parts):
        if path.is_symlink():
            raise SystemExit(f"Unexpected symlink in extension: {path.name}")
        entries[path.relative_to(EXT).as_posix()] = path
with zipfile.ZipFile(archive, "w") as package:
    for name, path in sorted(entries.items()):
        info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        package.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)

with zipfile.ZipFile(archive) as package:
    assert package.testzip() is None
    for name in [manifest["background"]["service_worker"], manifest["action"]["default_popup"],
                 *manifest["icons"].values(), *manifest["content_scripts"][0]["js"]]:
        assert name in package.namelist(), name
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
(dist / "SHA256SUMS").write_text(f"{digest}  {archive.name}\n", encoding="ascii")
print(f"{archive.name}  SHA-256 {digest}")

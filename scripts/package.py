"""Build deterministic GitHub and Chrome Web Store distributions."""
import argparse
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

parser = argparse.ArgumentParser(description=__doc__)
channel = parser.add_mutually_exclusive_group()
channel.add_argument("--connectors", action="store_true", help="Build the optional native connectors")
channel.add_argument("--store", action="store_true", help="Build the restricted Chrome Web Store distribution")
parser.add_argument("--output-dir", type=Path, default=ROOT / "dist")
args = parser.parse_args()
store = args.store
dist = args.output_dir
dist.mkdir(parents=True, exist_ok=True)
prefix, checksums = "shizhen", "SHA256SUMS"
if store:
    prefix, checksums = "shizhen-store", "STORE-SHA256SUMS"
elif args.connectors:
    prefix, checksums = "shizhen-connectors", "CONNECTORS-SHA256SUMS"
archive = dist / f"{prefix}-{version}.zip"
entries = {"LICENSE": ROOT / "LICENSE"}
if args.connectors:
    entries.update({"README.md": ROOT / "docs/native-connector.md", "README.en.md": ROOT / "docs/native-connector.en.md",
                    "package.json": ROOT / "package.json",
                    "scripts/install-native.mjs": ROOT / "scripts/install-native.mjs"})
    for name in ("remix-instructions.js", "publish-kinds.js", "remix-file-type.js", "link-formats.js"):
        entries[f"extension/{name}"] = EXT / name
    for path in (ROOT / "native").glob("*.mjs"):
        entries[path.relative_to(ROOT).as_posix()] = path
else:
    for path in EXT.rglob("*"):
        if path.is_file() and not any(p.startswith(".") for p in path.relative_to(EXT).parts):
            if path.is_symlink():
                raise SystemExit(f"Unexpected symlink in extension: {path.name}")
            entries[path.relative_to(EXT).as_posix()] = path
if store:
    # Never ship either playback extractor. Static exclusions also drive runtime URL validation.
    domains = ["youtube.com", "youtube-nocookie.com", "youtu.be", "googlevideo.com",
               "youtubeeducation.com", "youtubekids.com", "ytimg.com", "youtube.googleapis.com",
               "youtubei.googleapis.com", "pornhub.com", "pornhub.org", "pornhubpremium.com", "phncdn.com"]
    content = manifest["content_scripts"][0]
    content["exclude_matches"] = [f"*://*.{domain}/*" for domain in domains]
    content["js"].remove("link-formats.js")
    content["js"].insert(0, "link-formats.js")
    manifest["version_name"] = f"{version} (Chrome Web Store)"
    entries["watch-page.js"] = ROOT / "store" / "watch-page.js"
    for name in ["publish.html", "publish.js", "publish-entry.js", "publish.css"]:
        entries.pop(name)
with zipfile.ZipFile(archive, "w") as package:
    for name, path in sorted(entries.items()):
        info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        data = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode() if store and name == "manifest.json" else path.read_bytes()
        package.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)

with zipfile.ZipFile(archive) as package:
    assert package.testzip() is None
    required = ["scripts/install-native.mjs", "native/bridge.mjs", "native/publish-bridge.mjs"] if args.connectors else [
        manifest["background"]["service_worker"], manifest["action"]["default_popup"],
        *manifest["icons"].values(), *manifest["content_scripts"][0]["js"]]
    for name in required:
        assert name in package.namelist(), name
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
(dist / checksums).write_text(f"{digest}  {archive.name}\n", encoding="ascii")
print(f"{archive.name}  SHA-256 {digest}")

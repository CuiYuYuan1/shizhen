"""Register a local connector for this user's unpacked Chrome extension on macOS."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NAME = "com.shizhen.chatgpt"


def install_file(path, data, mode):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        try:
            temp.write(data.encode("utf-8"))
            temp.flush()
            os.fchmod(temp.fileno(), mode)
            os.replace(temp.name, path)
        finally:
            Path(temp.name).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extension-id", help="Chrome extension ID (defaults to this checkout's extension directory)")
    parser.add_argument("--node", default=shutil.which("node"), help="Absolute path to Node.js 24+")
    parser.add_argument("--publisher", action="store_true", help="Install the saved-file connector")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("This installer targets Google Chrome on macOS.")
    digest = hashlib.sha256(os.fsencode(str((ROOT / "extension").resolve()))).hexdigest()[:32]
    extension_id = args.extension_id or digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
    if not re.fullmatch("[a-p]{32}", extension_id):
        parser.error("Invalid extension ID.")
    if not args.node or subprocess.run([args.node, "-e", "process.exit(parseInt(process.versions.node) >= 24 ? 0 : 1)"]).returncode:
        parser.error("Specify a working Node.js 24+ with --node.")
    origin = "chrome-extension://" + extension_id + "/"
    support = Path.home() / "Library/Application Support"
    name = "com.shizhen.publisher" if args.publisher else NAME
    launcher = support / "Shizhen/NativeMessaging" / ("publish-host" if args.publisher else "chatgpt-host")
    manifest = support / "Google/Chrome/NativeMessagingHosts" / (name + ".json")
    config = {"name": name, "description": "拾帧读取已保存文件" if args.publisher else "拾帧 ChatGPT 套餐登录与分析", "path": str(launcher),
              "type": "stdio", "allowed_origins": [origin]}
    if manifest.exists() and json.loads(manifest.read_text()).get("path") != str(launcher):
        parser.error("A different connector already uses this name.")
    entry = "publish-bridge.mjs" if args.publisher else "bridge.mjs"
    argv = [str(Path(args.node).resolve()), str(ROOT / "native" / entry), origin]
    install_file(launcher, "#!/bin/sh\nexec " + shlex.join(argv) + ' "$@"\n', 0o700)
    install_file(manifest, json.dumps(config, ensure_ascii=False, indent=2) + "\n", 0o600)
    print(f"已注册拾帧本机连接器，允许的扩展为 {extension_id}。")


if __name__ == "__main__":
    main()

"""Submit an already verified Chrome extension archive to its existing store item."""
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ACTIVE = {"PENDING_REVIEW", "STAGED"}
PUBLISHED = {"PUBLISHED", "PUBLISHED_TO_TESTERS"}


def submit(call, archive, version, pause=time.sleep):
    status = call("fetchStatus")
    pending = status.get("submittedItemRevisionStatus", {})
    for revision in (pending, status.get("publishedItemRevisionStatus", {})):
        state = revision.get("state")
        versions = {channel.get("crxVersion") for channel in revision.get("distributionChannels", [])}
        if (state in ACTIVE or state in PUBLISHED) and version in versions:
            return f"Version {version} already has store state {state}."
    if pending.get("state") in ACTIVE:
        raise ValueError("Another revision is awaiting review or release. Check the developer dashboard.")

    upload = call("upload", archive.read_bytes())
    state = upload.get("uploadState")
    if state == "SUCCEEDED" and upload.get("crxVersion") != version:
        raise ValueError("The version reported by the store does not match the verified archive.")
    for _ in range(36):
        if state != "IN_PROGRESS":
            break
        pause(5)
        state = call("fetchStatus").get("lastAsyncUploadState")
    if state != "SUCCEEDED":
        raise ValueError(f"Store upload state: {state}. Check the developer dashboard before retrying.")

    result = call("publish", b'{"publishType":"DEFAULT_PUBLISH"}')
    state = result.get("state")
    if state not in ACTIVE | PUBLISHED:
        raise ValueError(f"Unexpected submission state: {state}. Check the developer dashboard.")
    return f"Chrome Web Store returned {state} for version {version}."


def main():
    publisher, item = os.environ["CWS_PUBLISHER_ID"], os.environ["CWS_ITEM_ID"]
    if not re.fullmatch(r"[A-Za-z0-9_-]+", publisher) or not re.fullmatch(r"[a-p]{32}", item):
        raise ValueError("Configure CWS_PUBLISHER_ID and the 32-letter CWS_ITEM_ID.")
    endpoint = f"v2/publishers/{publisher}/items/{item}"

    def call(method, body=None):
        prefix = "upload/" if method == "upload" else ""
        url = f"https://chromewebstore.googleapis.com/{prefix}{endpoint}:{method}"
        headers = {"Authorization": "Bearer " + os.environ["CWS_ACCESS_TOKEN"]}
        if body is not None:
            headers["Content-Type"] = "application/zip" if method == "upload" else "application/json"
        request = Request(url, data=body, headers=headers)
        try:
            with urlopen(request, timeout=50) as response:
                return json.load(response)
        except HTTPError as error:
            detail = error.read(4096).decode(errors="replace")
            raise ValueError(f"Store {method} failed (HTTP {error.code}): {detail}") from error

    message = submit(call, Path(sys.argv[1]), sys.argv[2])
    print(message)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        print(message, file=summary)


if __name__ == "__main__":
    main()

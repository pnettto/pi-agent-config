#!/usr/bin/env python3
"""Build-time only: stage hash-verified universal Python wheels, never a host venv."""
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import sys
import urllib.request
import zipfile

# Wheel and sdist SHA-256 values from the pinned PyPI releases. Only universal
# wheels may be extracted; both hashes are also recorded for upgrade review.
PACKAGES = {
    "lizard": ("1.17.31", {"af6b35d06bcc9718ff3db1ad7ce1f7645f2d8e07c2348e8873817f61d6592888", "e2a87b0a6be04c2db41a0708fc81ac7ef50694c92360233b7b81088a9695076f"}),
    "pathspec": ("0.12.1", {"a0d503e138a4c123b27490a4f7beda6a01c6f288df0e4a8b79c7eb0dc7b4cc08", "a482d51503a1ab33b1c67a6c3813a26953dbdc71c31dacaef9a838c4e29f5712"}),
    "pygments": ("2.19.2", {"636cb2477cec7f8952536970bc533bc43743542f70392ae026374600add5b887", "86540386c03d588bb81d44bc3928634ff26449851e99741617ecb9037ee5ec0b"}),
}


def download(url, limit):
    if not url.startswith("https://"):
        raise ValueError("HTTPS required")
    with urllib.request.urlopen(url, timeout=60) as response:
        content = response.read(limit + 1)
    if len(content) > limit:
        raise ValueError("Download size limit exceeded")
    return content


def extract(data, target):
    with zipfile.ZipFile(io.BytesIO(data)) as wheel:
        if sum(item.file_size for item in wheel.infolist()) > 16 * 1024 * 1024:
            raise ValueError("Wheel expansion limit exceeded")
        for item in wheel.infolist():
            path = PurePosixPath(item.filename)
            if path.is_absolute() or ".." in path.parts or (item.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError("Unsafe wheel entry")
            if ".data" in path.parts[0]:
                raise ValueError("Wheel requires platform installation")
        wheel.extractall(target)


def main():
    if len(sys.argv) != 2:
        raise ValueError("Usage: stage-lizard.py OVERLAY")
    overlay = Path(sys.argv[1])
    target = overlay / "opt/pi-audit"
    target.mkdir(parents=True, exist_ok=True)
    for name, (version, hashes) in PACKAGES.items():
        metadata = json.loads(download(f"https://pypi.org/pypi/{name}/{version}/json", 2 * 1024 * 1024))
        wheels = [entry for entry in metadata["urls"] if entry["filename"].endswith(("-py3-none-any.whl", "-py2.py3-none-any.whl"))]
        if len(wheels) != 1:
            raise ValueError(f"Expected exactly one universal wheel: {name}")
        entry = wheels[0]
        if entry["digests"]["sha256"] not in hashes or not entry["url"].startswith("https://files.pythonhosted.org/"):
            raise ValueError(f"Unapproved distribution: {name}")
        data = download(entry["url"], 4 * 1024 * 1024)
        if hashlib.sha256(data).hexdigest() != entry["digests"]["sha256"]:
            raise ValueError(f"Hash mismatch: {name}")
        extract(data, target)
        print(f"Staged {name}=={version} (hash verified)")
    binary = overlay / "usr/local/bin/lizard"
    binary.parent.mkdir(parents=True, exist_ok=True)
    binary.write_text('#!/usr/bin/python3 -I\nimport sys\nsys.path.insert(0, "/opt/pi-audit")\nfrom lizard import main\nmain()\n', encoding="utf8")
    binary.chmod(0o755)


if __name__ == "__main__":
    main()

"""Serve the ordinary preview and optionally expose local fixtures to their owner."""

import argparse
from functools import lru_cache, partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import subprocess
import time


class PreviewHandler(SimpleHTTPRequestHandler):
    fixture_route = Path("test-projects/tiny-swords")

    def __init__(self, *args, root, fixture_root, owner, **kwargs):
        self.root = root
        self.fixture_root = fixture_root
        self.owner = owner
        self.private_response = False
        super().__init__(*args, directory=str(root), **kwargs)

    def send_head(self):
        self.private_response = False
        public_path = Path(super().translate_path(self.path)).resolve()
        if not public_path.is_relative_to(self.root):
            self.send_error(404)
            return None
        relative = public_path.relative_to(self.root)
        if relative.is_relative_to(self.fixture_route):
            self.private_response = True
            if not self.has_owner_access():
                self.send_error(404)
                return None
            path = (self.fixture_root / relative.relative_to(self.fixture_route)).resolve()
            if not path.is_relative_to(self.fixture_root) or not path.is_file() or (
                path.name != "catalog.json" and path.suffix not in {".png", ".aseprite", ".md"}
            ):
                self.send_error(404)
                return None
            self.request_file = path
        elif relative == Path("GameSparker-ui.html"):
            self.private_response = True
            if self.has_owner_access():
                return self.owner_preview(public_path)
            self.request_file = public_path
        else:
            self.request_file = public_path
        return super().send_head()

    def translate_path(self, path):
        return str(self.request_file)

    def has_owner_access(self):
        address, port = self.server.server_address
        return self.headers.get("Host") == f"{address}:{port}" and self.owner(self.client_address[0])

    def owner_preview(self, public_path):
        original = public_path.read_bytes()
        marker = b"const prototypeFixture=null;"
        if marker not in original:
            self.request_file = public_path
            return super().send_head()
        catalog = json.loads((self.fixture_root / "catalog.json").read_text(encoding="utf-8"))
        prefix = "/" + self.fixture_route.as_posix() + "/"
        for asset in catalog["assets"]:
            file = asset["localFile"]
            file["url"] = prefix + file["url"]
            if file.get("previewUrl"):
                file["previewUrl"] = prefix + file["previewUrl"]
        payload = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
        html = original.replace(marker, ("const prototypeFixture=" + payload + ";").encode(), 1)
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.end_headers()
        return BytesIO(html)

    def end_headers(self):
        if self.private_response:
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        super().end_headers()


def tailscale_owner(owner_id):
    @lru_cache(maxsize=64)
    def check(address, minute):
        try:
            result = subprocess.run(
                ["tailscale", "whois", "--json", address],
                check=True, capture_output=True, text=True, timeout=2,
            )
            identity = json.loads(result.stdout)
            return (
                identity["UserProfile"]["ID"] == owner_id
                and identity["Node"]["User"] == owner_id
                and not identity["Node"].get("Tags")
            )
        except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
            return False

    return lambda address: check(address, int(time.monotonic()) // 60)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", required=True)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--fixture-root", type=Path, required=True)
    parser.add_argument("--owner-id", type=int, required=True)
    args = parser.parse_args()
    root, fixture = (path.resolve(strict=True) for path in (args.directory, args.fixture_root))
    if fixture.is_relative_to(root):
        parser.error("Owner-only files must be outside the public preview directory.")
    if not (root / "GameSparker-ui.html").is_file() or not (fixture / "catalog.json").is_file():
        parser.error("The preview or fixture catalog is missing.")
    handler = partial(PreviewHandler, root=root, fixture_root=fixture,
                      owner=tailscale_owner(args.owner_id))
    with ThreadingHTTPServer((args.bind, args.port), handler) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()

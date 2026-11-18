"""Serve the ordinary preview and optionally expose local fixtures to their owner."""

import argparse
from functools import lru_cache, partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import logging
import os
from pathlib import Path
import subprocess
import time
from urllib.parse import parse_qs, urlsplit

from svn_pilot import ASSET_ID, MAX_REQUEST_BYTES, PilotError, SvnPilot


class PreviewHandler(SimpleHTTPRequestHandler):
    fixture_route = Path("test-projects/tiny-swords")
    pilot_route = "/svn-pilot/"

    def __init__(self, *args, root, fixture_root, owner, pilot=None, **kwargs):
        self.root = root
        self.fixture_root = fixture_root
        self.owner = owner
        self.pilot = pilot
        self.private_response = False
        super().__init__(*args, directory=str(root), **kwargs)

    def send_head(self):
        self.private_response = False
        url = urlsplit(self.path)
        if url.path.startswith(self.pilot_route):
            return self.pilot_get(url)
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
        if self.pilot:
            html = html.replace(b"const svnPilotAssetId=null;",
                                ("const svnPilotAssetId=" + json.dumps(ASSET_ID) + ";").encode(), 1)
        return self.response_body(200, "text/html; charset=utf-8", html)

    def response_body(self, status, content_type, data):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        return BytesIO(data)

    def json_body(self, status, data):
        return self.response_body(status, "application/json; charset=utf-8",
                                  json.dumps(data, ensure_ascii=False).encode())

    def pilot_get(self, url):
        self.private_response = True
        if not self.pilot or not self.has_owner_access():
            self.send_error(404)
            return None
        try:
            if url.path == self.pilot_route + "state":
                return self.json_body(200, self.pilot.state())
            if url.path == self.pilot_route + "image":
                args = parse_qs(url.query)
                if set(args) == {"revision"} and len(args["revision"]) == 1:
                    value = args["revision"][0]
                    if value.isascii() and value.isdecimal() and len(value) <= 12:
                        return self.response_body(200, "image/png", self.pilot.image(revision=int(value)))
                elif set(args) == {"draft"} and len(args["draft"]) == 1:
                    return self.response_body(200, "image/png", self.pilot.image(draft_id=args["draft"][0]))
                raise PilotError("无效的 PNG 标识。", 400)
            self.send_error(404)
            return None
        except PilotError as error:
            return self.json_body(error.status, {"error": str(error)})
        except (OSError, ValueError):
            logging.exception("SVN pilot read failed")
            return self.json_body(500, {"error": "读取 SVN 试点状态失败，请重试。"})

    def do_POST(self):
        url = urlsplit(self.path)
        self.private_response = True
        if not url.path.startswith(self.pilot_route) or not self.pilot or not self.has_owner_access():
            self.send_error(404)
            return
        actions = {"draft": self.pilot.save_draft, "commit": self.pilot.commit, "sync": self.pilot.sync}
        action = actions.get(url.path.removeprefix(self.pilot_route))
        if not action:
            self.send_error(404)
            return
        origin = "http://" + self.headers["Host"]
        try:
            if self.headers.get("Origin") != origin or self.headers.get_content_type() != "application/json":
                raise PilotError("请从当前预览页面操作。", 403)
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdecimal() or len(lengths[0]) > 9:
                raise PilotError("请求长度无效。", 400)
            size = int(lengths[0])
            if not 0 < size <= MAX_REQUEST_BYTES:
                raise PilotError("上传内容超出大小限制。", 413)
            try:
                payload = json.loads(self.rfile.read(size))
            except (UnicodeError, ValueError, RecursionError) as error:
                raise PilotError("请求格式无效。", 400) from error
            if not isinstance(payload, dict):
                raise PilotError("请求格式无效。", 400)
            body = self.json_body(200, action(payload))
        except PilotError as error:
            body = self.json_body(error.status, {"error": str(error)})
        except (OSError, ValueError):
            logging.exception("SVN pilot write failed")
            body = self.json_body(500, {"error": "暂时无法完成 SVN 操作，请重新载入状态。"})
        with body:
            self.copyfile(body, self.wfile)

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
    parser.add_argument("--svn-pilot-root", type=Path, default=os.environ.get("GAMESPARKER_SVN_PILOT_ROOT"))
    parser.add_argument("--svn-bin", default=os.environ.get("GAMESPARKER_SVN", "svn"))
    parser.add_argument("--svnadmin-bin", default=os.environ.get("GAMESPARKER_SVNADMIN", "svnadmin"))
    parser.add_argument("--godot-bin", default=os.environ.get("GAMESPARKER_GODOT", "godot"))
    args = parser.parse_args()
    root, fixture = (path.resolve(strict=True) for path in (args.directory, args.fixture_root))
    if fixture.is_relative_to(root):
        parser.error("Owner-only files must be outside the public preview directory.")
    if not (root / "GameSparker-ui.html").is_file() or not (fixture / "catalog.json").is_file():
        parser.error("The preview or fixture catalog is missing.")
    pilot = None
    if args.svn_pilot_root:
        pilot_root = args.svn_pilot_root.resolve()
        if pilot_root.is_relative_to(root) or pilot_root.is_relative_to(fixture):
            parser.error("The SVN pilot requires a separate private state directory.")
        pilot = SvnPilot(pilot_root, fixture, args.svn_bin, args.svnadmin_bin, args.godot_bin)
    handler = partial(PreviewHandler, root=root, fixture_root=fixture,
                      owner=tailscale_owner(args.owner_id), pilot=pilot)
    with ThreadingHTTPServer((args.bind, args.port), handler) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()

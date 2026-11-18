"""Single-asset SVN pilot for the owner-only deployment_host preview."""

from base64 import b64decode
from binascii import Error as Base64Error
from datetime import datetime, timezone
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
import threading
from uuid import uuid4
from xml.etree import ElementTree


ASSET_ID = "TS-310AA7C706A4"
ASSET_NAME = "Regular_07"
ASSET_PATH = "game_project/source/ui/legacy_update_010/icons/regular_07.png"
GODOT_PATH = "assets/gamesparker/ui/regular_07.png"
ASSET_MANIFEST = ".gamesparker/asset.json"
GODOT_MANIFEST = ".gamesparker/source.json"
MAX_PNG_BYTES = 8 * 1024 * 1024
MAX_REQUEST_BYTES = (MAX_PNG_BYTES + 2) // 3 * 4 + 4096
TEMPLATE = Path(__file__).resolve().parent / "test-projects" / "svn-pilot-godot"


class PilotError(Exception):
    def __init__(self, message, status=409):
        super().__init__(message)
        self.status = status


def png_record(data):
    if (len(data) < 33 or len(data) > MAX_PNG_BYTES
            or data[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR"):
        raise PilotError("请选择不超过 8 MiB 的有效 PNG。", 400)
    width, height = struct.unpack_from(">II", data, 16)
    if not 1 <= width <= 4096 or not 1 <= height <= 4096:
        raise PilotError("PNG 的宽和高须在 1–4096 像素之间。", 400)
    return {
        "width": width, "height": height, "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def now():
    return datetime.now(timezone.utc).isoformat()


def write_file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def json_bytes(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


class SvnPilot:
    def __init__(self, root, fixture, svn="svn", svnadmin="svnadmin", godot="godot"):
        self.root = Path(root).resolve()
        self.fixture = Path(fixture).resolve()
        self.asset_repo = self.root / "assets.svn"
        self.godot_repo = self.root / "godot.svn"
        self.draft_dir = self.root / "drafts"
        self.svn_bin = svn
        self.svnadmin_bin = svnadmin
        self.godot = godot
        self.lock = threading.RLock()
        self.history_cache = (None, [])
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.draft_dir.mkdir(mode=0o700, exist_ok=True)
        # A project checkout is isolated from developer workspaces and Godot's shared editor settings.
        self.command("Godot 自检", [self.godot, "--headless", "--version"])
        self.bootstrap()

    def command(self, task, args, cwd=None, timeout=45, failure_status=502):
        try:
            completed = subprocess.run(
                args, cwd=cwd, capture_output=True, timeout=timeout, check=True,
                env={**os.environ, "LC_ALL": "C.UTF-8"},
            )
        except (OSError, subprocess.SubprocessError) as error:
            output = getattr(error, "stderr", b"") or getattr(error, "stdout", b"") or b""
            logging.error("%s: %s", task, output.decode("utf-8", errors="replace")[-3000:] or error)
            raise PilotError(f"{task}失败。请检查文件或服务后重试。", failure_status) from error
        return completed.stdout

    def svn(self, task, *args, cwd=None):
        return self.command(task, [self.svn_bin, str(args[0]), "--non-interactive", "--no-auth-cache",
                                   *map(str, args[1:])], cwd=cwd)

    def head(self, repo):
        return int(self.svn("读取 SVN 提交号", "info", "--show-item", "revision", repo.as_uri()))

    def url(self, repo, path=""):
        return repo.as_uri() + "/trunk" + ("/" + path if path else "")

    def checkout(self, repo, path, revision):
        self.svn("检出 SVN 工作副本", "checkout", "--ignore-externals", "-r", revision,
                 f"{self.url(repo)}@{revision}", path)

    def cat(self, repo, path, revision):
        url = self.url(repo, path)
        return self.svn("读取 SVN 文件", "cat", "-r", revision, f"{url}@{revision}")

    def changed_revision(self, repo, path, head):
        url = self.url(repo, path)
        return int(self.svn("读取文件提交号", "info", "--show-item", "last-changed-revision",
                            "-r", head, f"{url}@{head}"))

    def apply_commit(self, path, note, files):
        self.svn("提交 SVN 版本", "commit", "-m", note, "--", *files, cwd=path)

    def template_files(self, path):
        files = ["project.godot", "preview.tscn", "verify.gd"]
        for name in files:
            shutil.copyfile(TEMPLATE / name, path / name)
        return files

    def godot_verify(self, path, mode, record):
        args = [self.godot, "--headless", "--path", str(path)]
        if mode == "scene":
            self.command("Godot 导入工程", [*args, "--import"], timeout=90)
        output = self.command(
            "PNG 解码" if mode == "draft" else "Godot 场景加载验证",
            [*args, "--script", "res://verify.gd", "--", mode, record["sha256"],
             str(record["width"]), str(record["height"])],
            failure_status=400 if mode == "draft" else 502,
        )
        if b"GAMESPARKER_PNG_VERIFIED" not in output:
            raise PilotError("Godot 无法确认图片已正确加载。", 502)

    def bootstrap(self):
        for repo in (self.asset_repo, self.godot_repo):
            if not repo.exists():
                self.command("创建 SVN 仓库", [self.svnadmin_bin, "create", str(repo)])
            if self.head(repo) == 0:
                self.svn("创建 SVN 主干", "mkdir", self.url(repo), "-m", "Create Tiny Swords pilot trunk")
        if self.head(self.asset_repo) == 1:
            data = (self.fixture / ASSET_PATH).read_bytes()
            initial = {**png_record(data), "version": 1, "time": now(), "note": "Tiny Swords 初始素材"}
            with tempfile.TemporaryDirectory(prefix="asset-init-", dir=self.root) as temporary:
                working = Path(temporary)
                self.checkout(self.asset_repo, working, 1)
                write_file(working / ASSET_PATH, data)
                write_file(working / ASSET_MANIFEST, json_bytes(initial))
                self.svn("添加资产库基线", "add", "--parents", "--", ASSET_PATH, ASSET_MANIFEST, cwd=working)
                self.apply_commit(working, "Initialize Tiny Swords Regular_07 asset", ["game_project", ".gamesparker"])
        if self.head(self.godot_repo) == 1:
            source = self.versions()[0]
            data = self.cat(self.asset_repo, ASSET_PATH, source["revision"])
            with tempfile.TemporaryDirectory(prefix="godot-init-", dir=self.root) as temporary:
                working = Path(temporary)
                self.checkout(self.godot_repo, working, 1)
                files = self.template_files(working)
                write_file(working / GODOT_PATH, data)
                self.godot_verify(working, "scene", source)
                write_file(working / GODOT_MANIFEST, json_bytes(self.godot_record(source)))
                uid = working / "verify.gd.uid"
                if uid.is_file():
                    files.append(uid.name)
                self.svn("添加 Godot 工程", "add", "--parents", "--", *files, GODOT_PATH,
                         GODOT_PATH + ".import", GODOT_MANIFEST, cwd=working)
                self.svn("忽略 Godot 缓存", "propset", "svn:ignore", ".godot", ".", cwd=working)
                self.apply_commit(working, "Initialize Tiny Swords Godot project and source link", ["."])

    def versions(self):
        head = self.head(self.asset_repo)
        latest = self.changed_revision(self.asset_repo, ASSET_MANIFEST, head)
        if latest != self.history_cache[0]:
            log = self.svn("读取资产 SVN 历史", "log", "--xml", f"{self.url(self.asset_repo, ASSET_MANIFEST)}@{latest}")
            revisions = [int(entry.attrib["revision"]) for entry in ElementTree.fromstring(log)]
            records = [
                {**json.loads(self.cat(self.asset_repo, ASSET_MANIFEST, revision)), "revision": revision}
                for revision in revisions
            ]
            self.history_cache = latest, records
        return self.history_cache[1]

    def godot_record(self, source):
        return {**{key: source[key] for key in ("version", "sha256", "width", "height", "bytes")},
                "assetId": ASSET_ID, "sourceRevision": source["revision"], "time": now()}

    def adopted(self):
        head = self.head(self.godot_repo)
        revision = self.changed_revision(self.godot_repo, GODOT_MANIFEST, head)
        return {**json.loads(self.cat(self.godot_repo, GODOT_MANIFEST, revision)), "revision": revision}

    def draft(self):
        path = self.draft_dir / "active.json"
        return json.loads(path.read_bytes()) if path.is_file() else None

    def draft_path(self, key):
        return self.draft_dir / (key + ".png")

    def matching_draft(self, key):
        draft = self.draft()
        if not draft or draft["id"] != key:
            raise PilotError("草稿已变化，请重新载入后确认。")
        return draft

    def state(self):
        with self.lock:
            versions = self.versions()
            draft = self.draft()
            if draft and any(row.get("draftId") == draft["id"] for row in versions):
                draft = None
            return {"assetId": ASSET_ID, "assetName": ASSET_NAME, "sourcePath": ASSET_PATH,
                    "targetPath": "res://" + GODOT_PATH, "versions": versions,
                    "draft": draft, "godot": self.adopted()}

    def image(self, revision=None, draft_id=None):
        with self.lock:
            if draft_id is not None:
                self.matching_draft(draft_id)
                return self.draft_path(draft_id).read_bytes()
            if not any(row["revision"] == revision for row in self.versions()):
                raise PilotError("找不到该 SVN 版本。", 404)
            return self.cat(self.asset_repo, ASSET_PATH, revision)

    def save_draft(self, payload):
        try:
            data = b64decode(payload.get("png", ""), validate=True)
        except (Base64Error, ValueError, TypeError) as error:
            raise PilotError("PNG 上传数据无效。", 400) from error
        info = png_record(data)
        with self.lock:
            snapshot = self.state()
            published, old = snapshot["versions"][0], snapshot["draft"]
            if (type(payload.get("baseRevision")) is not int or payload["baseRevision"] != published["revision"]
                    or payload.get("previousDraft") != (old and old["id"])):
                raise PilotError("入库版本或已有草稿已变化，请重新载入后保存。")
            if info["sha256"] == published["sha256"]:
                raise PilotError("文件和当前入库版本相同，请选择修改后的 PNG。", 400)
            if old and info["sha256"] == old["sha256"]:
                return snapshot
            with tempfile.TemporaryDirectory(prefix="draft-check-", dir=self.root) as temporary:
                working = Path(temporary)
                self.template_files(working)
                write_file(working / "draft.png", data)
                self.godot_verify(working, "draft", info)
            key = uuid4().hex
            record = {**info, "id": key, "baseRevision": published["revision"],
                      "version": published["version"] + 1, "time": now()}
            write_file(self.draft_path(key), data)
            manifest = self.draft_dir / (key + ".json")
            write_file(manifest, json_bytes(record))
            os.replace(manifest, self.draft_dir / "active.json")
            if old:
                self.draft_path(old["id"]).unlink(missing_ok=True)
            return {**snapshot, "draft": record}

    def ensure_image_unchanged(self, repo, path, head, record):
        if hashlib.sha256(self.cat(repo, path, head)).hexdigest() != record["sha256"]:
            raise PilotError("SVN 目标文件有独立改动，请先处理冲突。")

    def commit(self, payload):
        key, note = payload.get("draftId"), payload.get("note")
        if not isinstance(key, str) or not re.fullmatch("[0-9a-f]{32}", key):
            raise PilotError("草稿标识无效。", 400)
        if not isinstance(note, str) or not 1 <= len(note.strip()) <= 200 or "\0" in note:
            raise PilotError("请填写 1–200 字的提交说明。", 400)
        with self.lock:
            versions = self.versions()
            if any(row.get("draftId") == key for row in versions):
                return self.state()
            draft = self.matching_draft(key)
            published = versions[0]
            head = self.head(self.asset_repo)
            if draft["baseRevision"] != published["revision"] or self.changed_revision(
                    self.asset_repo, ASSET_MANIFEST, head) != published["revision"]:
                raise PilotError("资产库版本已更新，请重新载入并保存草稿。")
            self.ensure_image_unchanged(self.asset_repo, ASSET_PATH, head, published)
            data = self.draft_path(key).read_bytes()
            if png_record(data)["sha256"] != draft["sha256"]:
                raise PilotError("草稿文件校验失败，请重新保存草稿。")
            new = {**png_record(data), "version": draft["version"], "draftId": key,
                   "time": now(), "note": note.strip()}
            with tempfile.TemporaryDirectory(prefix="asset-commit-", dir=self.root) as temporary:
                working = Path(temporary)
                self.checkout(self.asset_repo, working, head)
                write_file(working / ASSET_PATH, data)
                write_file(working / ASSET_MANIFEST, json_bytes(new))
                self.apply_commit(working, f"GameSparker: publish {ASSET_NAME} V{new['version']}\n\n{new['note']}",
                                  [ASSET_PATH, ASSET_MANIFEST])
            receipt = self.state()
            if receipt["versions"][0].get("draftId") != key:
                raise PilotError("未能核实资产库 SVN 提交，请重新载入状态。", 502)
            (self.draft_dir / "active.json").unlink(missing_ok=True)
            self.draft_path(key).unlink(missing_ok=True)
            return receipt

    def sync(self, payload):
        source_revision = payload.get("sourceRevision")
        if type(source_revision) is not int:
            raise PilotError("请选择已提交的 SVN 版本。", 400)
        with self.lock:
            snapshot = self.state()
            source, adopted = snapshot["versions"][0], snapshot["godot"]
            if source["revision"] != source_revision:
                raise PilotError("资产库已发布更新版本，请重新确认同步。")
            head = self.head(self.godot_repo)
            if self.changed_revision(self.godot_repo, GODOT_MANIFEST, head) != adopted["revision"]:
                raise PilotError("Godot 采用版本已变化，请重新确认同步。")
            self.ensure_image_unchanged(self.godot_repo, GODOT_PATH, head, adopted)
            if adopted["sourceRevision"] == source_revision:
                return snapshot
            data = self.cat(self.asset_repo, ASSET_PATH, source_revision)
            if hashlib.sha256(data).hexdigest() != source["sha256"]:
                raise PilotError("入库 PNG 校验失败，请检查资产库。")
            with tempfile.TemporaryDirectory(prefix="godot-sync-", dir=self.root) as temporary:
                working = Path(temporary)
                self.checkout(self.godot_repo, working, head)
                write_file(working / GODOT_PATH, data)
                self.godot_verify(working, "scene", source)
                write_file(working / GODOT_MANIFEST, json_bytes(self.godot_record(source)))
                self.apply_commit(working, f"GameSparker: adopt {ASSET_NAME} from asset SVN r{source_revision}",
                                  [GODOT_PATH, GODOT_PATH + ".import", GODOT_MANIFEST])
            receipt = self.state()
            if receipt["godot"]["sourceRevision"] != source_revision:
                raise PilotError("未能核实 Godot SVN 提交，请重新载入状态。", 502)
            return receipt

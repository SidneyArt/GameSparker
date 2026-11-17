"""Build a local GameSparker test project from the owner's Tiny Swords downloads."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
import struct
import subprocess
from zipfile import ZipFile


PACKS = {
    "Tiny Swords (Free Pack).zip": ("free_pack", "免费包"),
    "Tiny Swords (Enemy Pack).zip": ("enemy_pack", "敌人包"),
    "Tiny Swords.zip": ("legacy_update_010", "旧版 Update 010"),
}
CATEGORIES = {
    "buildings": ("environments/buildings", "2D 场景", "map", "建筑"),
    "particle fx": ("vfx", "2D 场景", "map", "特效"),
    "effects": ("vfx", "2D 场景", "map", "特效"),
    "deco": ("environments/decorations", "2D 场景", "map", "装饰"),
    "resources": ("environments/resources", "2D 场景", "map", "场景资源"),
    "terrain": ("tilemaps", "Tilemap", "tile", "地形"),
    "ui elements": ("ui", "UI 资源", "ui", "界面"),
    "ui": ("ui", "UI 资源", "ui", "界面"),
    "units": ("characters", "2D 角色原画", "hero", "角色"),
    "enemy pack": ("characters", "2D 角色原画", "hero", "敌人"),
    "factions": ("characters", "2D 角色原画", "hero", "角色"),
}
PNG = b"\x89PNG\r\n\x1a\n"
DESIGN = """# Tiny Swords 测试工程

使用 Pixel Frog 的本机授权素材测试 GameSparker。

- 在资产库查看地形图集、角色动画、UI 和 Aseprite 源文件。
- 搜索 `Skull` 或切换“敌人包”标签，检查跨子目录筛选。
- 查看一项待评审的 PNG，写批注并通过评审，核对 Godot 交付路径。
- 在 Godot 桥接页检查像素纹理预设。新版地形按作者说明使用 64 × 64 网格，动画以 10 FPS 为起点。

评审状态和版本号是本工程的测试数据。引擎交付页生成示例清单。

[Tiny Swords 作者页面与授权](https://pixelfrog-assets.itch.io/tiny-swords)
"""


def slug(name):
    result = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "asset"
    if result in {"con", "prn", "aux", "nul"} or re.fullmatch(r"(com|lpt)[1-9]", result):
        return f"asset_{result}"
    return result


def read_entries(archive, prefix=(), nested=False):
    for entry in archive.infolist():
        parts = PurePosixPath(entry.filename).parts
        if entry.is_dir() or any(
            part.startswith(".") or part == "__MACOSX" or "\\" in part
            for part in parts
        ):
            continue
        suffix = PurePosixPath(entry.filename).suffix.lower()
        if suffix in {".png", ".aseprite"}:
            yield prefix + parts, archive.read(entry)
        elif suffix == ".zip" and not nested:
            with ZipFile(BytesIO(archive.read(entry))) as child:
                yield from read_entries(child, prefix + parts, nested=True)


def measures(data, extension):
    if extension == ".png" and data[:8] == PNG and data[12:16] == b"IHDR":
        width, height = struct.unpack_from(">II", data, 16)
    elif extension == ".aseprite" and data[4:6] == b"\xe0\xa5":
        width, height = struct.unpack_from("<HH", data, 8)
    else:
        raise ValueError("The file header does not match its extension")
    if not width or not height:
        raise ValueError("The asset is missing its dimensions")
    return width, height


def add_asset(output, used, path, data, category, tags, name, source):
    if path in used:
        tail = sha256(source["entry"].encode()).hexdigest()[:8]
        path = path.with_stem(f"{path.stem}_{tail}")
    if path in used:
        raise ValueError(f"Duplicate output path {path}")
    used.add(path)
    destination = output.joinpath(*path.parts)
    if not destination.resolve().is_relative_to(output):
        raise ValueError(f"Output escaped the test project: {path}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists() and destination.read_bytes() != data:
        raise FileExistsError(f"Existing file differs: {destination}")
    destination.write_bytes(data)
    extension = path.suffix
    asset_id = "TS-" + sha256(str(path).encode()).hexdigest()[:12].upper()
    width, height = measures(data, extension) if extension != ".md" else (0, 0)
    return {
        "id": asset_id, "name": name, "type": category[1], "kind": category[2],
        "format": extension[1:].upper(), "version": "V1", "status": "草稿",
        "tags": tags, "author": "Pixel Frog" if source else "GameSparker",
        "dim": f"{width} × {height}" if width else "Markdown", "folder": str(path.parent),
        "size": f"{len(data) / 1024:.1f} KiB", "source": source,
        "description": " / ".join((source["archive"], source["entry"])) if source else "测试流程与验收说明。",
        "projectVersions": [{"id": "V1", "status": "草稿", "at": "测试基线", "note": "首次入库"}],
        "localFile": {
            "ownerId": asset_id, "name": path.name, "url": str(path), "size": len(data),
            "width": width, "height": height, "hash": sha256(data).hexdigest(),
        },
    }


def link_aseprite_previews(assets):
    previews = defaultdict(list)
    for asset in assets:
        if asset["format"] == "PNG":
            previews[asset["folder"]].append(asset["localFile"])
    for asset in assets:
        if asset["format"] != "ASEPRITE":
            continue
        file = asset["localFile"]
        stem = PurePosixPath(file["name"]).stem
        options = [png for png in previews[asset["folder"]]
                   if PurePosixPath(png["name"]).stem == stem or png["name"].startswith(stem + "_")]
        if options:
            best = min(options, key=lambda png: (
                "avatar" not in png["name"], "idle" not in png["name"], png["name"]
            ))
            file.update(previewUrl=best["url"], previewWidth=best["width"], previewHeight=best["height"])


def pick_samples(assets):
    samples = []
    for file_name, pack, status in [
        ("tinyroundbluebutton.png", "free_pack", "待评审"),
        ("tilemap_color1.png", "free_pack", "待评审"),
        ("skull_avatar.png", "enemy_pack", "已通过"),
        ("castle.png", "free_pack", "待评审"),
    ]:
        index = next(i for i, asset in enumerate(assets)
                     if asset["localFile"]["name"] == file_name and f"/{pack}/" in asset["folder"])
        asset = assets[index]
        asset["status"] = asset["projectVersions"][0]["status"] = status
        samples.append((index, asset))
    reviews = [
        [asset["name"], asset["type"], "V1", asset["status"], "林青", "清单齐全", "—", index]
        for index, asset in samples
    ]
    bindings = [
        [asset["name"], asset["id"], "V1", "V1", asset["localFile"]["name"], index]
        for index, asset in samples
    ]
    return reviews, bindings


def build(source, output):
    matches = {name: list(source.rglob(name)) for name in PACKS}
    for name, paths in matches.items():
        if len(paths) != 1:
            raise ValueError(f"Expected exactly one copy of {name} under {source}")

    output.mkdir(parents=True, exist_ok=True)
    used = set()
    assets = []
    for archive_name, (pack, tag) in PACKS.items():
        with ZipFile(matches[archive_name][0]) as archive:
            for parts, data in sorted(read_entries(archive), key=lambda entry: entry[0]):
                category = CATEGORIES.get(parts[1].lower(), ("environments/misc", "2D 场景", "map", "其他"))
                parts_lower = [part.lower() for part in parts[2:-1]]
                if any("buildings" in part or part.endswith(" hut") or part == "wooden fence" for part in parts_lower):
                    category = CATEGORIES["buildings"]
                name = PurePosixPath(parts[-1])
                extension = name.suffix.lower()
                parent = PurePosixPath("game_project/source") / category[0] / pack
                file_path = parent.joinpath(*(slug(part) for part in parts[2:-1]), slug(name.stem) + extension)
                tags = [tag, category[3]]
                if extension == ".aseprite":
                    tags.append("可编辑源文件")
                elif "avatar" in name.stem.lower():
                    tags.append("头像")
                asset = add_asset(output, used, file_path, data, category, tags, name.stem,
                                  {"archive": archive_name, "entry": "/".join(parts)})
                assets.append(asset)
    design_path = PurePosixPath("game_project/design/game_design/test_plan.md")
    assets.append(add_asset(output, used, design_path, DESIGN.encode(), ("", "策划设计", "doc", "测试"),
                            ["测试"], "Tiny Swords 测试说明", None))
    link_aseprite_previews(assets)
    assets.sort(key=lambda asset: (asset["format"] != "PNG", asset["folder"], asset["name"].casefold()))
    reviews, bindings = pick_samples(assets)
    catalog = {
        "title": "Tiny Swords · 测试工程", "shortName": "Tiny Swords",
        "tags": {"来源": [label for _, label in PACKS.values()],
                 "用途": ["角色", "敌人", "地形", "界面", "建筑", "特效", "头像", "可编辑源文件", "测试"]},
        "assets": assets, "reviews": reviews, "bindings": bindings,
    }
    catalog_path = output / "catalog.json"
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (output / ".gitignore").write_text("*\n!.gitignore\n", encoding="utf-8")
    (output / "README.md").write_text(DESIGN, encoding="utf-8")
    prototype = Path(__file__).resolve().parents[1]
    subprocess.run(["node", str(prototype / "build.mjs"), "--test-project", str(catalog_path),
                    str(output / "GameSparker-ui.html")], check=True)
    print(json.dumps({"directory": str(output), "files": dict(Counter(asset["format"] for asset in assets))},
                     ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("downloads", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.downloads.resolve(), args.output.resolve())

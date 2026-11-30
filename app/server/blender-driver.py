"""GameSparker's background Blender driver. Its input is scene data, never Python code."""
import json
import math
import re
import sys
from pathlib import Path

import bpy


def installed_importers():
    # Blender exposes native import operators and Python importers through RNA.
    result = []
    namespaces = ("wm", "import_scene", "import_mesh", "import_curve")
    defaults = {"wm.alembic_import": ".abc", "wm.collada_import": ".dae",
                "wm.usd_import": ".usd;.usda;.usdc;.usdz", "wm.obj_import": ".obj",
                "wm.fbx_import": ".fbx", "wm.stl_import": ".stl", "wm.ply_import": ".ply",
                "import_scene.gltf": ".glb;.gltf", "import_scene.fbx": ".fbx"}
    for ns in namespaces:
        operators = getattr(bpy.ops, ns)
        for name in dir(operators):
            if ns == "wm" and not name.endswith("_import"):
                continue
            op = getattr(operators, name)
            props = op.get_rna_type().properties
            if "filepath" not in props:
                continue
            pattern = props["filter_glob"].default if "filter_glob" in props else ""
            supported = set(re.findall(r"\.[a-z0-9]+", (pattern + ";" + defaults.get(ns + "." + name, "")).lower()))
            if supported:
                result.append((supported, op))
    handlers = bpy.types.FileHandler.__subclasses__() if hasattr(bpy.types, "FileHandler") else []
    for handler in handlers:
        operator = getattr(handler, "bl_import_operator", "")
        if not isinstance(operator, str):
            continue
        namespace, separator, name = operator.partition(".")
        if not separator and "_OT_" in operator:
            namespace, name = operator.split("_OT_", 1)
            namespace = namespace.lower()
        if not name or not getattr(handler, "bl_file_extensions", ""):
            continue
        op = getattr(getattr(bpy.ops, namespace), name)
        if "filepath" in op.get_rna_type().properties:
            result.append((set(handler.bl_file_extensions.lower().split(";")), op))
    return result


def guess_format(header):
    text = header.decode("utf-8-sig", "replace").lstrip()
    if header.startswith(b"glTF"):
        return ".glb"
    if header.startswith(b"BLENDER"):
        return ".blend"
    if header.startswith(b"Kaydara FBX Binary") or "FBXHeaderExtension" in text:
        return ".fbx"
    if header.startswith(b"PXR-USDC") or text.startswith("#usda"):
        return ".usd"
    if text.startswith("ply"):
        return ".ply"
    if "<COLLADA" in text:
        return ".dae"
    if text.startswith("{") and '"asset"' in text:
        return ".gltf"
    if text.startswith("solid") and "facet" in text:
        return ".stl"
    if re.search(r"(?m)^\s*(?:v\s+[-.\d]|mtllib\s|usemtl\s)", text):
        return ".obj"
    if "<svg" in text:
        return ".svg"
    return ""


def clear_scene():
    # Keep the user's enabled importer add-ons while starting with empty scene data.
    bpy.data.batch_remove(list(bpy.data.objects))
    bpy.data.orphans_purge(do_recursive=True)


def import_file(file):
    clear_scene()
    if not file:
        return
    with open(file, "rb") as stream:
        guess = guess_format(stream.read(65536))
    suffix = Path(file).suffix.lower()
    if guess == ".blend" or suffix == ".blend":
        bpy.ops.wm.open_mainfile(filepath=file, load_ui=False, use_scripts=False)
        for text in bpy.data.texts:
            text.use_module = False
        return
    if bpy.app.version[:2] == (3, 4) and (guess or suffix) in (".glb", ".gltf"):
        # The glTF add-on shipped with Blender 3.4 still uses this pre-NumPy-1.24 alias.
        import numpy
        if "bool" not in vars(numpy):
            numpy.bool = bool
    importers = installed_importers()
    candidates = [op for extensions, op in importers if guess in extensions or suffix in extensions]
    if not candidates:
        # Let the installed importers examine an unlabelled or unfamiliar file.
        candidates = [op for _, op in importers]
    for op in candidates:
        try:
            result = op(filepath=file)
            if "FINISHED" in result and any(obj.type in ("MESH", "CURVE", "SURFACE", "FONT") for obj in bpy.context.scene.objects):
                return
        except (RuntimeError, ValueError, TypeError):
            pass
        clear_scene()
    raise ValueError("当前 Blender 的导入器无法读取该文件。")


def apply(operation):
    action = operation["action"]
    name = operation["name"]
    if action in ("modify", "delete", "duplicate"):
        obj = bpy.context.scene.objects.get(operation.get("target", name))
        if not obj:
            raise ValueError("场景中找不到对象：" + operation.get("target", name))
        if action == "delete":
            bpy.data.objects.remove(obj, do_unlink=True)
            return
        if action == "duplicate":
            obj = obj.copy()
            if obj.data:
                obj.data = obj.data.copy()
            bpy.context.collection.objects.link(obj)
    elif action == "mesh":
        vertices = operation.get("vertices", [])
        faces = operation.get("faces", [])
        if not faces or not vertices or any(i >= len(vertices) for face in faces for i in face):
            raise ValueError("自定义网格的顶点或面索引无效。")
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], faces)
        mesh.validate()
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
    else:
        operators = {"cube": "primitive_cube_add", "sphere": "primitive_uv_sphere_add", "cylinder": "primitive_cylinder_add",
                     "cone": "primitive_cone_add", "torus": "primitive_torus_add", "plane": "primitive_plane_add"}
        getattr(bpy.ops.mesh, operators[action])()
        obj = bpy.context.object
    obj.name = name
    if "location" in operation:
        obj.location = operation["location"]
    if "rotation" in operation:
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = [math.radians(v) for v in operation["rotation"]]
    if "scale" in operation:
        obj.scale = operation["scale"]
    if "color" in operation and obj.type == "MESH":
        mat = bpy.data.materials.new(name + " Material")
        mat.diffuse_color = [*operation["color"], 1]
        mat.use_nodes = True
        mat.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = mat.diffuse_color
        obj.data.materials.clear()
        obj.data.materials.append(mat)
    if "smooth" in operation and obj.type == "MESH":
        for polygon in obj.data.polygons:
            polygon.use_smooth = operation["smooth"]
    if operation.get("bevel") and obj.type == "MESH":
        bevel = obj.modifiers.new("Bevel", "BEVEL")
        bevel.width = operation["bevel"]
        bevel.segments = 3


def run(recipe, output):
    root = Path(recipe["root"]).resolve()
    import_file(recipe["file"])
    for operation in recipe["operations"]:
        apply(operation)
    meshes = [obj.name for obj in bpy.context.scene.objects if obj.type in ("MESH","CURVE","SURFACE","FONT")]
    if not meshes:
        raise ValueError("场景中没有可导出的模型。")
    for collection in (bpy.data.images, bpy.data.libraries, bpy.data.movieclips, bpy.data.sounds, bpy.data.fonts, bpy.data.volumes,
                       bpy.data.cache_files):
        for item in collection:
            if getattr(item, "packed_file", None) or getattr(item, "source", None) == "GENERATED":
                continue
            path = getattr(item, "filepath", "")
            if path and path != "<builtin>":
                absolute = Path(bpy.path.abspath(path, library=item.library)).resolve()
                paths = [absolute]
                if getattr(item, "source", None) == "TILED":
                    paths = [Path(str(absolute).replace("<UDIM>", str(tile.number))
                                  .replace("<UVTILE>", "u%d_v%d" % ((tile.number - 1001) % 10 + 1, (tile.number - 1001) // 10 + 1))).resolve()
                             for tile in item.tiles]
                for dependency in paths:
                    if not dependency.is_relative_to(root):
                        raise ValueError("模型使用了工程目录外的外部资源。请将依赖移入工程并更新引用。")
                    if not dependency.is_file():
                        raise ValueError("找不到模型依赖：" + dependency.name)
    bpy.ops.file.pack_all()
    for image in bpy.data.images:
        if image.filepath and image.source in ("FILE", "TILED", "SEQUENCE", "MOVIE") and not image.packed_file:
            raise ValueError("无法将贴图打包到 Blender 源文件：" + image.name)
    if bpy.data.libraries:
        bpy.ops.file.pack_libraries()
    if recipe.get("exportFbx"):
        bpy.ops.export_scene.fbx(filepath=str(output / "result.fbx"), path_mode="COPY", embed_textures=True, add_leaf_bones=False)
        return
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output / "result.blend"), compress=False)
    bpy.ops.export_scene.gltf(filepath=str(output / "result.glb"), export_format="GLB", export_yup=True, export_apply=True)


recipe = Path(sys.argv[sys.argv.index("--") + 1])
try:
    run(json.loads(recipe.read_text(encoding="utf-8")), recipe.parent)
except Exception as exc:
    (recipe.parent / "failure.txt").write_text(str(exc)[:300], encoding="utf-8")
    raise

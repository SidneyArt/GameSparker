import base64
import errno
import fcntl
import gzip
import hashlib
import json
import locale
import os
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import uuid
import xml.etree.ElementTree as ET
from contextlib import contextmanager, suppress
from functools import lru_cache
from urllib.parse import urlsplit


UNLIMITED_ASSETS = sys.argv[1:] == ['unlimited-assets']
MAX_BYTES = 24 * 1024**2
MAX_GIT_STATUS_BYTES = 32 * 1024**2
MAX_REQUEST = 128 * 1024**2
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


def canonical_directory(value, require_unchanged=False):
    if not isinstance(value, str) or not value or len(value) > 4096 or '\0' in value:
        raise ValueError('远程目录路径无效。')
    expanded = os.path.expanduser(value)
    if not os.path.isabs(expanded):
        raise ValueError('请输入远程主机上的绝对路径。')
    resolved = os.path.realpath(expanded, strict=True)
    if require_unchanged and resolved != value:
        raise ValueError('远程项目目录已变更，请重新选择。')
    if not os.path.isdir(resolved):
        raise ValueError('此路径不是远程目录。')
    return resolved


def valid_part(value, allow_hidden=False):
    return (
        bool(value) and (allow_hidden or not value.startswith('.')) and not value.endswith((' ', '.'))
        and not re.search(r'[<>:"/\\|?*\x00-\x1f]', value)
        and not re.match(r'^(?:con|nul|prn|aux|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)', value, re.I)
    )


def relative_parts(value, allow_hidden=False):
    if not isinstance(value, str) or len(value) > 420:
        raise ValueError('文件路径无效。')
    parts = value.split('/')
    if not all(valid_part(part, allow_hidden) for part in parts):
        raise ValueError('远程文件路径无效。')
    return parts


def asset_parts(value, extensions):
    parts = relative_parts(value)
    if os.path.splitext(parts[-1])[1].lower() not in extensions:
        raise ValueError('远程文件类型不受支持。')
    return parts


def checksum(value):
    if not isinstance(value, str) or not re.fullmatch('[0-9a-f]{64}', value):
        raise ValueError('文件校验值无效。')
    return value


def object_store(directory):
    state = os.environ.get('XDG_STATE_HOME') or os.path.expanduser('~/.local/state')
    store = os.path.join(state, 'gamesparker', 'directory-history', hashlib.sha256(os.fsencode(directory)).hexdigest())
    os.makedirs(store, mode=0o700, exist_ok=True)
    return store


def preserve(store, digest, content):
    target = os.path.join(store, digest)
    if os.path.isfile(target):
        return
    with tempfile.NamedTemporaryFile(dir=store) as tmp:
        tmp.write(content)
        tmp.flush()
        os.fsync(tmp.fileno())
        try:
            os.link(tmp.name, target)
        except FileExistsError:
            pass


def image_size(content, extension):
    if extension == '.png' and content.startswith(b'\x89PNG\r\n\x1a\n'):
        return (*struct.unpack_from('>II', content, 16), content[25] in (4, 6) or b'tRNS' in content)
    if extension == '.gif' and content.startswith((b'GIF87a', b'GIF89a')) and len(content) >= 14 and content[-1] == 59:
        width, height = struct.unpack_from('<HH', content, 6)
        if width and height and width * height <= 64_000_000:
            return (width, height, True)
    if extension in ('.ase', '.aseprite') and content[4:6] == b'\xe0\xa5':
        return (*struct.unpack_from('<HH', content, 8), True)
    if extension == '.webp' and content[8:12] == b'WEBP':
        kind = content[12:16]
        if kind == b'VP8X':
            return (1 + int.from_bytes(content[24:27], 'little'), 1 + int.from_bytes(content[27:30], 'little'), bool(content[20] & 16))
        if kind == b'VP8L' and content[20] == 47:
            size = struct.unpack_from('<I', content, 21)[0]
            return (1 + (size & 16383), 1 + ((size >> 14) & 16383), bool(size & (1 << 28)))
        if kind == b'VP8 ' and content[23:26] == b'\x9d\x01\x2a':
            width, height = struct.unpack_from('<HH', content, 26)
            return (width & 16383, height & 16383, False)
    if extension in ('.jpg', '.jpeg') and content.startswith(b'\xff\xd8'):
        pos = 2
        while pos + 8 <= len(content) and content[pos] == 255:
            marker = content[pos + 1]
            if marker == 255:
                pos += 1
                continue
            if marker in (192,193,194,195,197,198,199,201,202,203,205,206,207):
                height, width = struct.unpack_from('>HH', content, pos + 5)
                return (width, height, False)
            length = struct.unpack_from('>H', content, pos + 2)[0]
            if length < 2 or marker == 218:
                break
            pos += 2 + length
    if extension in ('.jpg', '.jpeg', '.png', '.webp', '.gif', '.ase', '.aseprite'):
        raise ValueError('无法读取图片尺寸。')
    return (0, 0, False)


def catalog(root, directory, extensions):
    store = object_store(directory)
    index = os.path.join(store, 'catalog.json')
    try:
        with open(index, encoding='utf-8') as f:
            previous = json.load(f)
    except (FileNotFoundError, ValueError):
        previous = {}
    entries = {}
    folders = []
    oversized = []
    visited = 0

    def walk(parent, prefix):
        nonlocal visited
        with os.scandir(parent) as children:
            for entry in children:
                visited += 1
                if visited > 20000:
                    raise ValueError('工程文件数超出限制。')
                relative = prefix + entry.name
                if not valid_part(entry.name) or len(relative) > 420:
                    continue
                if entry.is_dir(follow_symlinks=False):
                    try:
                        child = os.open(entry.name, DIR_FLAGS, dir_fd=parent)
                    except (FileNotFoundError, NotADirectoryError):
                        continue
                    try:
                        folders.append(relative)
                        walk(child, relative + '/')
                    finally:
                        os.close(child)
                    continue
                extension = os.path.splitext(entry.name)[1].lower()
                if extension not in extensions or not entry.is_file(follow_symlinks=False):
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if not UNLIMITED_ASSETS and info.st_size > MAX_BYTES:
                    # Keep cached entries from a desktop scan without exposing them in this scan.
                    oversized.append(relative)
                    if relative in previous:
                        entries[relative] = previous[relative]
                    continue
                if info.st_size == 0 and extension not in ('.md', '.markdown'):
                    continue
                stamp = [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]
                known = previous.get(relative)
                if known and known[0] == stamp:
                    entries[relative] = known
                    continue
                try:
                    content, _ = read_regular(parent, entry.name)
                except OSError as error:
                    if error.errno not in (errno.ENOENT, errno.EISDIR, errno.ELOOP):
                        raise
                    continue
                try:
                    width, height, alpha = image_size(content, extension)
                    if width < 0 or height < 0 or width * height > 33554432:
                        continue
                except (ValueError, IndexError, struct.error):
                    continue
                digest = hashlib.sha256(content).hexdigest()
                preserve(store, digest, content)
                entries[relative] = [stamp, {'relative': relative, 'sha256': digest, 'bytes': len(content),
                                              'width': width, 'height': height, 'alpha': alpha}]

    walk(root, '')
    if entries != previous:
        with tempfile.NamedTemporaryFile(dir=store, mode='w', encoding='utf-8', delete=False) as f:
            json.dump(entries, f, separators=(',', ':'))
        os.replace(f.name, index)
    skipped = set(oversized)
    return {'files': [entry[1] for relative, entry in entries.items() if relative not in skipped], 'folders': sorted(folders),
            **({'oversized': oversized} if oversized else {})}


@contextmanager
def open_directory(root, parts=(), create=False):
    directory = os.dup(root)
    try:
        for part in parts:
            if create:
                try:
                    os.mkdir(part, dir_fd=directory)
                except FileExistsError:
                    pass
            child = os.open(part, DIR_FLAGS, dir_fd=directory)
            os.close(directory)
            directory = child
        yield directory
    finally:
        os.close(directory)


@contextmanager
def open_root(path, lock=fcntl.LOCK_SH):
    anchor = os.open('/', DIR_FLAGS)
    try:
        with open_directory(anchor, path.split('/')[1:] if path != '/' else []) as root:
            if lock is not None:
                fcntl.flock(root, lock)
            yield root
    finally:
        os.close(anchor)


def read_regular(directory, name):
    descriptor = os.open(name, FILE_FLAGS, dir_fd=directory)
    try:
        info = os.fstat(descriptor)
        if stat.S_ISDIR(info.st_mode):
            raise IsADirectoryError(errno.EISDIR, os.strerror(errno.EISDIR), name)
        if not stat.S_ISREG(info.st_mode) or (not UNLIMITED_ASSETS and info.st_size > MAX_BYTES):
            raise ValueError('文件不受支持或超过 24 MiB。')
        with os.fdopen(descriptor, 'rb', closefd=False) as file:
            content = file.read() if UNLIMITED_ASSETS else file.read(MAX_BYTES + 1)
        if not UNLIMITED_ASSETS and len(content) > MAX_BYTES:
            raise ValueError('文件不受支持或超过 24 MiB。')
        return content, stat.S_IMODE(info.st_mode)
    finally:
        os.close(descriptor)


def browse(payload):
    directory = canonical_directory(payload.get('directory') or '~')
    directories = []
    with os.scandir(directory) as contents:
        for entry in contents:
            if entry.name.startswith('.') or not entry.is_dir(follow_symlinks=False):
                continue
            if len(directories) >= 2000:
                raise ValueError('这个目录的子目录过多，请直接输入完整路径。')
            directories.append({'name': entry.name, 'path': entry.path})
    parent = os.path.dirname(directory)
    return {'directory': directory, 'parent': parent if parent != directory else None,
            'directories': sorted(directories, key=lambda entry: (entry['name'].casefold(), entry['name']))}


def scan(root, extensions):
    files = []
    visited = 0

    def walk(directory, prefix=''):
        nonlocal visited
        with os.scandir(directory) as contents:
            for entry in contents:
                visited += 1
                if visited > 20000:
                    raise ValueError('此工程目录的文件过多，请选择更小的目录。')
                if not valid_part(entry.name):
                    continue
                relative = prefix + entry.name
                if len(relative) > 420:
                    continue
                if entry.is_dir(follow_symlinks=False):
                    with open_directory(directory, [entry.name]) as child:
                        walk(child, relative + '/')
                elif entry.is_file(follow_symlinks=False) and os.path.splitext(relative)[1].lower() in extensions:
                    if len(files) >= 5000:
                        raise ValueError('此工程目录的素材过多，请选择更小的目录。')
                    try:
                        content, _ = read_regular(directory, entry.name)
                        files.append({'relative': relative, 'bytes': len(content), 'sha256': hashlib.sha256(content).hexdigest()})
                    except (OSError, ValueError):
                        files.append({'relative': relative, 'error': '文件不可读或超过 24 MiB。'})

    walk(root)
    return sorted(files, key=lambda entry: entry['relative'])


def read_asset(root, payload, extensions, verify_only=False):
    *parents, name = asset_parts(payload.get('relative'), extensions)
    expected = checksum(payload.get('sha256'))
    with open_directory(root, parents) as directory:
        content, _ = read_regular(directory, name)
    if hashlib.sha256(content).hexdigest() != expected:
        raise ValueError('主机文件已更改，请重新打开最新版本。')
    return True if verify_only else content


def write_asset(root, payload, extensions):
    *parents, name = asset_parts(payload.get('relative'), extensions)
    expected = checksum(payload.get('sha256'))
    previous = payload.get('previousSha256')
    if previous is not None:
        previous = checksum(previous)
    data = payload.get('bytes')
    if not isinstance(data, str):
        raise ValueError('文件内容无效。')
    content = base64.b64decode(data, validate=True)
    if (not UNLIMITED_ASSETS and len(content) > MAX_BYTES) or hashlib.sha256(content).hexdigest() != expected:
        raise ValueError('远程文件内容校验失败。')
    with open_directory(root, parents, create=previous is None) as directory:
        try:
            current, mode = read_regular(directory, name)
            current_hash = hashlib.sha256(current).hexdigest()
        except FileNotFoundError:
            current_hash = None
            mode = 0o600
        if current_hash == expected:
            return None
        if current_hash != previous:
            raise ValueError('远程同名文件已变更，已保留原文件。')
        temporary = '.gamesparker-' + uuid.uuid4().hex
        descriptor = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode & 0o777, dir_fd=directory)
        try:
            with os.fdopen(descriptor, 'wb') as file:
                file.write(content)
                file.flush()
                os.fsync(file.fileno())
            if current_hash is None:
                os.link(temporary, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
            else:
                current, _ = read_regular(directory, name)
                if hashlib.sha256(current).hexdigest() != current_hash:
                    raise ValueError('远程同名文件已变更，已保留原文件。')
                os.replace(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)
        finally:
            try:
                os.unlink(temporary, dir_fd=directory)
            except FileNotFoundError:
                pass
    return None


def svn_url(value):
    if not isinstance(value, str) or not value or len(value) > 2048 or re.search(r'\s|[\x00-\x1f]', value):
        raise ValueError('SVN 仓库地址无效。')
    url = urlsplit(value)
    if url.scheme == 'file':
        valid = url.netloc in ('', 'localhost') and url.path.startswith('/')
    else:
        valid = url.scheme in ('http', 'https', 'svn', 'svn+ssh') and bool(url.hostname) and url.password is None
    if not valid or url.query or url.fragment:
        raise ValueError('请输入有效的 SVN 仓库地址。')
    return value


@lru_cache(maxsize=1)
def svn_environment():
    environment = os.environ.copy()
    current = locale.setlocale(locale.LC_CTYPE)
    try:
        for candidate in ('', 'C.UTF-8', 'en_US.UTF-8', 'UTF-8'):
            try:
                name = locale.setlocale(locale.LC_CTYPE, candidate)
            except locale.Error:
                continue
            if locale.nl_langinfo(locale.CODESET).lower().replace('-', '') == 'utf8':
                if candidate:
                    # SSH sessions may start in the C locale, even for a UTF-8 repository.
                    environment['LC_ALL'] = name
                break
    finally:
        locale.setlocale(locale.LC_CTYPE, current)
    return environment


def svn(*args, cwd):
    # Non-interactive SSH sessions can omit the user's installed command-line tools.
    binary = shutil.which('svn') or shutil.which('svn', path=os.path.expanduser('~/.local/bin'))
    if binary is None:
        raise ValueError('远程主机未安装 SVN 命令行客户端。')
    as_xml = '--xml' in args
    selected_commit = args[0] == 'commit' and '--targets' in args
    limit = 65536
    if as_xml:
        limit = (32 if args[0] == 'status' else 4) * 1024**2
    with tempfile.TemporaryFile() as output:
        result = subprocess.run([binary, args[0], '--non-interactive', '--no-auth-cache', *args[1:]],
                                cwd=cwd, env=svn_environment(), stdin=subprocess.DEVNULL, stdout=output,
                                stderr=subprocess.STDOUT, timeout=600 if selected_commit else 90, check=False)
        output.seek(0)
        raw = output.read(limit + 1)
        if as_xml and len(raw) > limit:
            raise ValueError('版本状态过大。')
        if selected_commit and len(raw) > limit:
            output.seek(-2048, os.SEEK_END)
            raw = raw[:limit] + b'\n...\n' + output.read()
        detail = raw.decode('utf-8', errors='replace')
        detail = detail.rstrip('\r\n') if args[0] == 'status' else detail.strip()
    if result.returncode:
        excerpt = detail[-2000:] if selected_commit else detail[:2000]
        raise ValueError('SVN 操作失败。' + ('\n' + excerpt if excerpt else ''))
    return detail if as_xml or selected_commit or len(detail) < 65537 else detail[:65536] + '\n…'


def working_copy(directory, url):
    marker = os.path.join(directory, '.svn')
    if os.path.islink(marker) or not os.path.isdir(marker):
        raise ValueError('请选择 SVN 工作副本的根目录。')
    if svn('info', '--show-item', 'wc-root', '--', '.', cwd=directory) != directory:
        raise ValueError('请选择 SVN 工作副本的根目录。')
    if svn('info', '--show-item', 'url', '--', '.', cwd=directory) != url:
        raise ValueError('此目录关联的 SVN 仓库已变更。')


def git(directory, argv, *, raw=False):
    result = subprocess.run(['git', '--literal-pathspecs', *argv], cwd=directory,
                            env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'}, stdin=subprocess.DEVNULL,
                            capture_output=True, text=not raw, timeout=90)
    if result.returncode:
        detail = result.stderr.strip() or result.stdout.strip()
        if raw:
            detail = detail.decode('utf-8', errors='replace')
        raise ValueError(detail or 'Git 操作失败。')
    if raw and len(result.stdout) > MAX_GIT_STATUS_BYTES:
        raise ValueError('版本状态过大。')
    return result.stdout


def git_file_status(directory, known_tracking):
    changes = git(directory, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames',
                             '--untracked-files=all', '--ignored=matching'], raw=True)
    tracked = git(directory, ['ls-files', '--cached', '-z'], raw=True)
    status = {'changes': changes.decode('utf-8'),
              'branch': git(directory, ['branch', '--show-current']).strip()}
    if not known_tracking:
        status['tracked'] = tracked.decode('utf-8')
    else:
        digest = hashlib.sha256(tracked).hexdigest()
        status['trackedHash'] = digest
        if digest != known_tracking:
            status['trackedGzip'] = base64.b64encode(gzip.compress(tracked, compresslevel=1, mtime=0)).decode('ascii')
    return status

def ensure_git(directory):
    if os.path.lexists(os.path.join(directory, '.svn')):
        raise ValueError('此目录已关联 SVN。')
    if not os.path.lexists(os.path.join(directory, '.git')):
        return git(directory, ['init', '-b', 'main', '.'])
    if os.path.realpath(git(directory, ['rev-parse', '--show-toplevel']).strip()) != directory:
        raise ValueError('请选择 Git 仓库根目录。')
    return ''


def prepare(directory, payload, resume_checkout=False):
    url = payload.get('svnUrl')
    if payload.get('initializeGit') is True:
        if url is not None:
            raise ValueError('每个工程只能关联一种版本管理。')
        ensure_git(directory)
    if url is None:
        return {'directory': directory, 'svnUrl': None}
    requested = svn_url(url)
    marker = os.path.join(directory, '.svn')
    with os.scandir(directory) as entries:
        empty = next(entries, None) is None
    if not empty and (os.path.islink(marker) or not os.path.isdir(marker)):
        raise ValueError('请为 SVN 选择空目录或此仓库已有的工作副本。')
    canonical = svn('info', '--show-item', 'url', '--', requested + '@', cwd=directory)
    if empty:
        with os.scandir(directory) as entries:
            if next(entries, None) is not None:
                raise ValueError('目录已有文件，请选择空目录。')
    elif resume_checkout:
        working_copy(directory, canonical)
    if empty or resume_checkout:
        svn('checkout', '--ignore-externals', '--', canonical + '@', '.', cwd=directory)
    working_copy(directory, canonical)
    return {'directory': directory, 'svnUrl': canonical}


def save_creation_receipt(path, receipt):
    with tempfile.NamedTemporaryFile(dir=os.path.dirname(path), mode='w', encoding='utf-8', delete=False) as file:
        try:
            json.dump(receipt, file)
            file.flush()
            os.fsync(file.fileno())
            os.replace(file.name, path)
        finally:
            with suppress(FileNotFoundError):
                os.unlink(file.name)


class ProjectPreparationIncomplete(Exception):
    pass


def prepare_project_root(parent, directory, payload):
    name, project_id = payload.get('projectName'), payload.get('projectId')
    if (not isinstance(name, str) or not valid_part(name) or name != name.strip().strip('\ufeff')
            or re.search(r'[\x7f-\x9f]', name) or len(name.encode('utf-16-le')) > 160):
        raise ValueError('项目名称不能用作远程文件夹名称。')
    if not isinstance(project_id, str) or not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', project_id, re.I):
        raise ValueError('项目编号无效。')
    requested = payload.get('svnUrl')
    template = payload.get('templateSeed')
    if template is not None and (requested is not None or not isinstance(template, dict)
                                 or template.get('relative') != 'index.html'):
        raise ValueError('模板工程需要新的目录，可选 Git。')
    template_assets = template.get('assets', []) if template is not None else []
    template_extensions = {'.canvas', '.glb', '.md', '.mp3', '.png', '.wav', '.webp'}
    if (not isinstance(template_assets, list) or len(template_assets) > 64
            or any(not isinstance(asset, dict) for asset in template_assets)):
        raise ValueError('模板工程的资源清单无效。')
    template_digests = {}
    for asset in template_assets:
        relative = asset.get('relative')
        asset_parts(relative, template_extensions)
        if relative in template_digests:
            raise ValueError('模板工程的资源路径重复。')
        template_digests[relative] = checksum(asset.get('sha256'))
    if requested is not None:
        svn_url(requested)

    directory = os.path.join(directory, name)
    replay = 'expectedDirectory' in payload
    if replay and payload['expectedDirectory'] != directory:
        raise ValueError('项目已绑定到另一个远程工程目录。')
    state = os.environ.get('XDG_STATE_HOME') or os.path.expanduser('~/.local/state')
    store = os.path.join(state, 'gamesparker', 'project-creation')
    record = os.path.join(store, hashlib.sha256(os.fsencode(directory)).hexdigest() + '.json')
    conflict = '远程父目录中已存在同名文件或文件夹，请更换项目名称。'
    created = False
    if not replay:
        try:
            os.mkdir(name, dir_fd=parent)
            created = True
        except FileExistsError:
            pass
    receipt = None
    if not created:
        with suppress(FileNotFoundError, ValueError):
            with os.fdopen(os.open(record, FILE_FLAGS), 'rb') as file:
                if stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                    receipt = json.loads(file.read(4097))
        if not isinstance(receipt, dict) or not isinstance(receipt.get('claim'), dict):
            raise ValueError(conflict)

    identity = None
    preparing = False
    try:
        with open_directory(parent, [name]) as child:
            fcntl.flock(child, fcntl.LOCK_EX)
            identity = os.fstat(child)
            if not os.path.samestat(identity, os.stat(directory, follow_symlinks=False)):
                raise ValueError('远程工程目录已变更，请重新选择。')
            claim = {'projectId': project_id.lower(), 'svnUrl': requested, 'device': identity.st_dev, 'inode': identity.st_ino}
            if payload.get('initializeGit') is True:
                claim['initializeGit'] = True
            if template is not None:
                claim['template'] = checksum(template.get('sha256'))
                if template_digests:
                    listing = json.dumps(template_digests, sort_keys=True).encode('utf-8')
                    claim['templateAssets'] = hashlib.sha256(listing).hexdigest()
            if created:
                os.makedirs(store, mode=0o700, exist_ok=True)
                receipt = {'claim': claim}
                save_creation_receipt(record, receipt)
            elif receipt['claim'] != claim:
                raise ValueError(conflict)
            if 'preparedSvnUrl' in receipt:
                return {'directory': directory, 'svnUrl': receipt['preparedSvnUrl']}
            if replay:
                raise ValueError('无法确认远程工程目录已准备完成。')
            preparing = True
            result = prepare(directory, payload, resume_checkout=not created)
            if template is not None:
                for asset in template_assets:
                    write_asset(child, {**asset, 'previousSha256': None}, template_extensions)
                write_asset(child, {**template, 'previousSha256': None}, {'.html'})
            save_creation_receipt(record, {**receipt, 'preparedSvnUrl': result['svnUrl']})
            return result
    except Exception as error:
        if created and identity is not None:
            with suppress(OSError):
                if os.path.samestat(identity, os.stat(name, dir_fd=parent, follow_symlinks=False)):
                    # Only remove an empty directory made by this attempt. SVN may have left material to recover.
                    os.rmdir(name, dir_fd=parent)
                    preparing = False
                    os.unlink(record)
        if preparing:
            detail = '远程 SVN 操作超时。' if isinstance(error, subprocess.TimeoutExpired) else str(error)
            raise ProjectPreparationIncomplete('远程工程目录已保留，请重试同一次创建。\n' + detail) from error
        raise


def svn_add_parts(root, file, checked=None):
    *parents, name = relative_parts(file, allow_hidden=True)
    if any(part.lower() in ('.svn', '.git') for part in (*parents, name)):
        raise ValueError('请输入工程内的相对路径。')
    with open_directory(root, parents) as parent:
        mode = os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode
        if not stat.S_ISREG(mode) and not stat.S_ISDIR(mode):
            raise ValueError('请选择工程目录中的普通文件或文件夹。')
    parts = (*parents, name)
    directories = parts if stat.S_ISDIR(mode) else parents
    checked = set() if checked is None else checked
    for depth in range(1, len(directories) + 1):
        folder = parts[:depth]
        if folder in checked:
            continue
        with open_directory(root, folder) as child:
            try:
                os.stat('.svn', dir_fd=child, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise ValueError('所选路径位于另一份 SVN 工作副本中。')
        checked.add(folder)
    return parts


def check_svn_commit_status(status, file):
    if status and (status['item'] not in ('normal', 'modified', 'added', 'deleted', 'missing', 'replaced', 'unversioned')
                   or status.get('props') == 'conflicted' or status.get('tree-conflicted') == 'true'
                   or status.get('file-external') == 'true'):
        raise ValueError('无法提交所选路径，请检查忽略规则、外部工作副本或冲突。\n' + file)


def commit_svn_selection(root, directory, message, files):
    report = svn('status', '--xml', '--no-ignore', '--ignore-externals', '--', '.', cwd=directory)
    try:
        document = ET.fromstring(report)
    except ET.ParseError as error:
        raise ValueError('无法解析 SVN 返回的数据。') from error
    if document.find('target') is None:
        raise ValueError('无法解析 SVN 返回的数据。')
    changes = {entry.attrib['path']: status.attrib for entry in document.iter('entry')
               if (status := entry.find('wc-status')) is not None}
    selected = dict.fromkeys(files)
    targets, additions, deletions = {}, [], []
    for file in selected:
        status = changes.get(file, {})
        check_svn_commit_status(status, file)
        parents, omitted = [], []
        unversioned = status.get('item') == 'unversioned'
        parent_deleted = False
        parent = os.path.dirname(file)
        while parent:
            ancestor = changes.get(parent)
            if ancestor:
                check_svn_commit_status(ancestor, parent)
                item = ancestor['item']
                if item in ('deleted', 'missing') and parent in selected:
                    parent_deleted = True
                if (item == 'added' and ancestor.get('copied') == 'true' or item == 'replaced') and parent not in selected:
                    raise ValueError('请同时选择复制、移动或替换的上级目录。\n' + parent)
                if item == 'unversioned':
                    unversioned = True
                    parents.extend(omitted)
                    parents.append(parent)
                    omitted.clear()
                if item == 'added':
                    parents.append(parent)
            else:
                omitted.append(parent)
            parent = os.path.dirname(parent)
        if parent_deleted or (not unversioned and (not status or status['item'] == 'normal' and status.get('props') != 'modified')):
            continue
        if unversioned:
            additions.append(file)
        if status.get('item') == 'missing':
            deletions.append(file)
        targets[file] = None
        targets.update(dict.fromkeys(parents))
    if not targets:
        raise ValueError('所选文件没有可提交的改动，请刷新后重选。')

    checked = set()
    for file in additions:
        svn_add_parts(root, file, checked)
    with tempfile.TemporaryDirectory(prefix='gamesparker-svn-') as temporary:
        target_file = os.path.join(temporary, 'targets')
        message_file = os.path.join(temporary, 'message')

        def set_targets(paths):
            with open(target_file, 'wb') as contents:
                contents.write(os.fsencode(''.join('./' + file + '@\n' for file in paths)))

        if additions:
            set_targets(additions)
            svn('add', '--quiet', '--force', '--depth', 'empty', '--parents', '--targets', target_file, cwd=directory)
        if deletions:
            set_targets(deletions)
            svn('delete', '--quiet', '--keep-local', '--targets', target_file, cwd=directory)
        set_targets(targets)
        with open(message_file, 'w', encoding='utf-8', newline='\n') as contents:
            contents.write(message)
        return svn('commit', '--depth', 'empty', '--encoding', 'UTF-8', '-F', message_file, '--targets', target_file,
                   cwd=directory)


def manage_svn(root, directory, payload):
    url = svn_url(payload.get('svnUrl'))
    action = payload.get('action')
    working_copy(directory, url)
    if action == 'status':
        output = svn('status', '--ignore-externals', '--', '.', cwd=directory)
    elif action == 'update':
        output = svn('update', '--ignore-externals', '--', '.', cwd=directory)
    elif action == 'commit':
        message = payload.get('message')
        if not isinstance(message, str) or not message.strip() or len(message) > 1024 or '\0' in message:
            raise ValueError('请输入 SVN 提交说明。')
        output = svn('commit', '-m', message, '--', '.', cwd=directory)
    elif action == 'add':
        parts = svn_add_parts(root, payload.get('message'))
        output = svn('add', '--force', '--depth', 'empty', '--parents', '--',
                     os.path.join(directory, *parts) + '@', cwd=directory)
    else:
        raise ValueError('SVN 操作无效。')
    return {'output': output}


def change_entry(root, payload, extensions):
    digest = payload.get('sha256')
    parts = asset_parts if digest is not None else lambda value, _: relative_parts(value)
    *parents, name = parts(payload.get('source'), extensions)
    if payload.get('target') is None:
        operation_id = str(uuid.UUID(payload['operationId']))
        dest_parents, dest_name = ['.gamesparker-trash', operation_id], name
    else:
        *dest_parents, dest_name = parts(payload['target'], extensions)
        if dest_parents != parents and (digest is None or dest_name != name):
            raise ValueError('移动素材时必须保留原文件名。')
        if dest_parents == parents and dest_name == name:
            raise ValueError('源路径与目标路径相同。')
        if digest is not None and os.path.splitext(name)[1].lower() != os.path.splitext(dest_name)[1].lower():
            raise ValueError('重命名时必须保留原文件格式。')

    def validate(parent, leaf):
        entry = os.stat(leaf, dir_fd=parent, follow_symlinks=False)
        if digest is None:
            if not stat.S_ISDIR(entry.st_mode):
                raise ValueError('目标不是普通文件夹。')
        else:
            content, _ = read_regular(parent, leaf)
            if hashlib.sha256(content).hexdigest() != checksum(digest):
                raise ValueError('素材已有变化，请刷新后重试。')
        return entry

    with open_directory(root, parents) as source, open_directory(root, dest_parents, create=payload.get('target') is None) as dest:
        try:
            original = validate(source, name)
        except FileNotFoundError:
            validate(dest, dest_name)
            return True
        if digest is not None:
            linked = False
            try:
                os.link(name, dest_name, src_dir_fd=source, dst_dir_fd=dest, follow_symlinks=False)
                linked = True
            except FileExistsError:
                same = validate(dest, dest_name)
                if (same.st_dev, same.st_ino) != (original.st_dev, original.st_ino):
                    raise
            try:
                os.unlink(name, dir_fd=source)
            except OSError:
                if linked:
                    os.unlink(dest_name, dir_fd=dest)
                raise
        else:
            try:
                os.stat(dest_name, dir_fd=dest, follow_symlinks=False)
            except FileNotFoundError:
                os.rename(name, dest_name, src_dir_fd=source, dst_dir_fd=dest)
            else:
                raise FileExistsError()
    return True


def execute(request):
    operation = request['operation']
    payload = request['payload']
    extensions = set(request['extensions'])
    if operation == 'browse':
        return browse(payload)
    directory = canonical_directory(payload.get('directory'), require_unchanged=operation != 'prepare')
    status_only = operation == 'vcs' and (payload['args'][0] == 'fileStatus' or
                                          (payload['provider'] == 'svn' and payload['args'][0] == 'status'))
    changes_directory = operation in ('prepare', 'write', 'save', 'svn', 'vcs', 'mkdir', 'move', 'changeEntry', 'createFiles')
    lock = fcntl.LOCK_EX if changes_directory and not status_only else fcntl.LOCK_SH
    with open_root(directory, lock=None if operation == 'probe' else lock) as root:
        if operation == 'probe':
            return {'hostname': os.uname().nodename}
        if operation == 'catalog':
            return catalog(root, directory, extensions)
        if operation == 'names':
            folder = payload['folder']
            try:
                with open_directory(root, relative_parts(folder) if folder else []) as parent:
                    return [name for name in os.listdir(parent) if os.path.splitext(name)[1].lower() in extensions]
            except FileNotFoundError:
                return []
        if operation == 'revision':
            digest = checksum(payload.get('sha256'))
            with open(os.path.join(object_store(directory), digest), 'rb') as file:
                content = file.read() if UNLIMITED_ASSETS else file.read(MAX_BYTES + 1)
            if (not UNLIMITED_ASSETS and len(content) > MAX_BYTES) or hashlib.sha256(content).hexdigest() != digest:
                raise ValueError('主机上的历史版本校验失败。')
            return content
        if operation == 'save':
            write_asset(root, payload, extensions)
            preserve(object_store(directory), checksum(payload['sha256']), base64.b64decode(payload['bytes'], validate=True))
            return None
        if operation == 'mkdir':
            with open_directory(root, relative_parts(payload.get('relative')), create=True):
                return None
        if operation == 'changeEntry':
            return change_entry(root, payload, extensions)
        if operation == 'move':
            *before, old = asset_parts(payload.get('relative'), extensions)
            *after, new = asset_parts(payload.get('target'), extensions)
            with open_directory(root, before) as source, open_directory(root, after, create=True) as dest:
                content, _ = read_regular(source, old)
                if hashlib.sha256(content).hexdigest() != checksum(payload.get('sha256')):
                    raise ValueError('文件已被修改，请刷新后再移动。')
                os.link(old, new, src_dir_fd=source, dst_dir_fd=dest, follow_symlinks=False)
                try:
                    os.unlink(old, dir_fd=source)
                except OSError:
                    os.unlink(new, dir_fd=dest)
                    raise
            return None
        if operation == 'createFiles':
            created = []
            store = object_store(directory)
            try:
                for file in payload['files']:
                    parts = asset_parts(file.get('relative'), extensions)
                    with open_directory(root, parts[:-1], create=True) as parent:
                        try:
                            content, _ = read_regular(parent, parts[-1])
                            if hashlib.sha256(content).hexdigest() != checksum(file['sha256']):
                                raise FileExistsError()
                        except FileNotFoundError:
                            write_asset(root, {**file, 'previousSha256': None}, extensions)
                            created.append((parts, file['sha256']))
                    preserve(store, checksum(file['sha256']), base64.b64decode(file['bytes'], validate=True))
            except Exception:
                for parts, digest in reversed(created):
                    with open_directory(root, parts[:-1]) as parent:
                        current, _ = read_regular(parent, parts[-1])
                        if hashlib.sha256(current).hexdigest() == digest:
                            os.unlink(parts[-1], dir_fd=parent)
                raise
            return None
        if operation == 'prepare':
            if any(field in payload for field in ('projectName', 'projectId', 'expectedDirectory')):
                return prepare_project_root(root, directory, payload)
            return prepare(directory, payload)
        if operation == 'scan':
            return scan(root, extensions)
        if operation == 'read':
            return read_asset(root, payload, extensions)
        if operation == 'verify':
            return read_asset(root, payload, extensions, verify_only=True)
        if operation == 'write':
            return write_asset(root, payload, extensions)
        if operation == 'vcs':
            args = payload['args']
            if args[0] == 'previewFile':
                *parents, name = relative_parts(args[1], allow_hidden=True)
                with open_directory(root, parents) as parent:
                    with os.fdopen(os.open(name, FILE_FLAGS | os.O_NONBLOCK, dir_fd=parent), 'rb') as source:
                        info = os.fstat(source.fileno())
                        if not stat.S_ISREG(info.st_mode):
                            raise ValueError('仅支持普通文件。')
                        data = source.read(65536)
                        output = f'二进制文件 · {info.st_size} B' if b'\0' in data else data.decode('utf-8','replace') + ('\n…' if info.st_size > len(data) else '')
                        return {'output': output}
            if payload['provider'] == 'svn':
                working_copy(directory, svn_url(payload['svnUrl']))
                if args[0] == 'agentStatus':
                    report = svn('status', '--xml', '--ignore-externals', '--', '.', cwd=directory)
                    rows = [{'path': entry.attrib['path'], 'workingCopy': status.get('item'), 'properties': status.get('props'),
                             'treeConflict': status.get('tree-conflicted') == 'true'}
                            for entry in ET.fromstring(report).iter('entry') if (status := entry.find('wc-status')) is not None]
                    return {'output': json.dumps(rows, ensure_ascii=False)}
                if args[0] == 'commitSelected':
                    return {'output': commit_svn_selection(root, directory, args[1], args[2:])}
                if args[:6] == ['add', '--force', '--depth', 'empty', '--parents', '--']:
                    checked = set()
                    for target in args[6:]:
                        svn_add_parts(root, target.removeprefix('./').removesuffix('@'), checked)
                return {'output': svn(*args, cwd=directory)}
            if args[0] == 'fileStatus' and not os.path.lexists(os.path.join(directory, '.git')):
                state = 'unbound-svn' if os.path.lexists(os.path.join(directory, '.svn')) else 'none'
                return {'output': json.dumps({'repository': state})}
            if args[0] == 'init':
                return {'output': ensure_git(directory)}
            if os.path.realpath(git(directory, ['rev-parse', '--show-toplevel']).strip()) != directory:
                raise ValueError('请选择 Git 仓库根目录。')
            if args[0] == 'fileStatus':
                known_tracking = args[1] if len(args) > 1 else None
                return {'output': json.dumps(git_file_status(directory, known_tracking), ensure_ascii=False)}
            for file in payload.get('exactFiles', ()):
                if os.path.isdir(os.path.join(directory, *relative_parts(file, allow_hidden=True))):
                    raise ValueError('请选择具体的变更文件。')
            return {'output': git(directory, args)}
        if operation == 'svn':
            return manage_svn(root, directory, payload)
    raise ValueError('远程操作无效。')


def main():
    try:
        message = sys.stdin.buffer.read() if UNLIMITED_ASSETS else sys.stdin.buffer.read(MAX_REQUEST + 1)
        if not UNLIMITED_ASSETS and len(message) > MAX_REQUEST:
            raise ValueError('远程操作数据过多。')
        result = execute(json.loads(message))
    except FileNotFoundError:
        response = {'status': 404, 'error': '主机上的目录或文件不存在。'}
    except PermissionError:
        response = {'status': 403, 'error': '没有权限访问此主机目录或文件。'}
    except (FileExistsError, NotADirectoryError):
        response = {'status': 409, 'error': '主机路径已变更或同名文件已存在。'}
    except ProjectPreparationIncomplete as error:
        response = {'status': 503, 'error': str(error)[:2500]}
    except subprocess.TimeoutExpired:
        response = {'error': '远程 SVN 操作超时，请查看工作副本状态后重试。'}
    except (TypeError, ValueError, OSError, KeyError) as error:
        response = {'status': 409, 'error': str(error)[:2500]}
    else:
        if isinstance(result, bytes):
            sys.stdout.buffer.write(b'\x00')
            sys.stdout.buffer.write(result)
            return
        response = {'result': result}
    sys.stdout.buffer.write((json.dumps(response, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8', errors='backslashreplace'))


if __name__ == '__main__':
    main()

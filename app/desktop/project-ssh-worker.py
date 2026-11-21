import base64
import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid
from contextlib import contextmanager
from urllib.parse import urlsplit


MAX_BYTES = 24 * 1024**2
MAX_REQUEST = 32 * 1024**2 + 8192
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
def open_root(path, exclusive=False):
    root = os.open(path, DIR_FLAGS)
    try:
        fcntl.flock(root, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
        yield root
    finally:
        os.close(root)


def read_regular(directory, name):
    with os.fdopen(os.open(name, FILE_FLAGS, dir_fd=directory), 'rb') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            raise ValueError('文件不受支持或超过 24 MiB。')
        content = file.read(MAX_BYTES + 1)
        if len(content) > MAX_BYTES:
            raise ValueError('文件不受支持或超过 24 MiB。')
        return content, stat.S_IMODE(info.st_mode)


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


def read_asset(root, payload, extensions):
    *parents, name = asset_parts(payload.get('relative'), extensions)
    expected = checksum(payload.get('sha256'))
    with open_directory(root, parents) as directory:
        content, _ = read_regular(directory, name)
    if hashlib.sha256(content).hexdigest() != expected:
        raise ValueError('远程文件已变更，请重新扫描。')
    return base64.b64encode(content).decode('ascii')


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
    if len(content) > MAX_BYTES or hashlib.sha256(content).hexdigest() != expected:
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


def svn(*args, cwd):
    binary = shutil.which('svn')
    if binary is None:
        raise ValueError('远程主机未安装 SVN 命令行客户端。')
    with tempfile.TemporaryFile() as output:
        result = subprocess.run([binary, args[0], '--non-interactive', '--no-auth-cache', *args[1:]],
                                cwd=cwd, stdin=subprocess.DEVNULL, stdout=output,
                                stderr=subprocess.STDOUT, timeout=90, check=False)
        output.seek(0)
        detail = output.read(65537).decode('utf-8', errors='replace').strip()
    if result.returncode:
        raise ValueError('SVN 操作失败。' + ('\n' + detail[:2000] if detail else ''))
    return detail if len(detail) < 65537 else detail[:65536] + '\n…'


def working_copy(directory, url):
    marker = os.path.join(directory, '.svn')
    if os.path.islink(marker) or not os.path.isdir(marker):
        raise ValueError('请选择 SVN 工作副本的根目录。')
    if svn('info', '--show-item', 'wc-root', '--', '.', cwd=directory) != directory:
        raise ValueError('请选择 SVN 工作副本的根目录。')
    if svn('info', '--show-item', 'url', '--', '.', cwd=directory) != url:
        raise ValueError('此目录关联的 SVN 仓库已变更。')


def prepare(directory, payload):
    url = payload.get('svnUrl')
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
        svn('checkout', '--ignore-externals', '--', canonical + '@', '.', cwd=directory)
    working_copy(directory, canonical)
    return {'directory': directory, 'svnUrl': canonical}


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
        *parents, name = relative_parts(payload.get('message'), allow_hidden=True)
        if any(part.lower() in ('.svn', '.git') for part in (*parents, name)):
            raise ValueError('请输入工程内的相对路径。')
        with open_directory(root, parents) as parent:
            kind = os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode
            if not stat.S_ISREG(kind) and not stat.S_ISDIR(kind):
                raise ValueError('请选择工程目录中的普通文件或文件夹。')
        output = svn('add', '--force', '--depth', 'empty', '--parents', '--',
                     os.path.join(directory, *parents, name) + '@', cwd=directory)
    else:
        raise ValueError('SVN 操作无效。')
    return {'output': output}


def execute(request):
    operation = request['operation']
    payload = request['payload']
    extensions = set(request['extensions'])
    if operation == 'browse':
        return browse(payload)
    directory = canonical_directory(payload.get('directory'), require_unchanged=operation != 'prepare')
    with open_root(directory, exclusive=operation in ('prepare', 'write', 'svn')) as root:
        if operation == 'prepare':
            return prepare(directory, payload)
        if operation == 'scan':
            return scan(root, extensions)
        if operation == 'read':
            return read_asset(root, payload, extensions)
        if operation == 'write':
            return write_asset(root, payload, extensions)
        if operation == 'svn':
            return manage_svn(root, directory, payload)
    raise ValueError('远程操作无效。')


def main():
    try:
        message = sys.stdin.buffer.read(MAX_REQUEST + 1)
        if len(message) > MAX_REQUEST:
            raise ValueError('远程操作数据过多。')
        response = {'result': execute(json.loads(message))}
    except FileNotFoundError:
        response = {'error': '远程主机上的目录或文件不存在。'}
    except PermissionError:
        response = {'error': '没有权限访问此远程目录或文件。'}
    except (FileExistsError, NotADirectoryError):
        response = {'error': '远程路径已变更或同名文件已存在。'}
    except subprocess.TimeoutExpired:
        response = {'error': '远程 SVN 操作超时，请查看工作副本状态后重试。'}
    except (TypeError, ValueError, OSError, KeyError) as error:
        response = {'error': str(error)[:2500]}
    print(json.dumps(response, ensure_ascii=True, separators=(',', ':')))


if __name__ == '__main__':
    main()

const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { isIP } = require('node:net');
const path = require('node:path');
const { assetExtensions } = require('./local-save.cjs');
const { maxSvnCommitBytes } = require('./vcs-command.cjs');

const extensions = [...new Set(Object.values(assetExtensions).flat())];
const maxBytes = 24 * 1024 * 1024;
const maxEncoded = Math.ceil(maxBytes / 3) * 4;
const operations = new Set(['browse', 'prepare', 'probe', 'scan', 'catalog', 'names', 'read', 'verify', 'revision', 'write', 'save', 'mkdir', 'move', 'changeEntry', 'svn', 'vcs', 'createFiles']);
const worker = readFileSync(path.join(__dirname, 'project-ssh-worker.py')).toString('base64');
// Keep the SSH command fixed and send input as JSON over standard input.
const bootstrap = "import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))";
const remoteCommand = 'python3 -c "' + bootstrap + '"';

function parseSshDestination(value) {
  const invalid = () => new Error('请输入 SSH 主机、user@host 或 ssh://user@host:端口。');
  if (typeof value !== 'string' || value.length > 512) throw invalid();
  const input = value.trim();
  const uri = /^ssh:\/\//i.test(input);
  const match = uri
    ? /^ssh:\/\/(?:([a-z0-9_.-]+)@)?(\[[a-f0-9:]+\]|[a-z0-9_.-]+)(?::(\d{1,5}))?\/?$/i.exec(input)
    : /^(?:([a-z0-9_.-]+)@)?(\[[a-f0-9:]+\]|[a-z0-9_.-]+|[a-f0-9:]+)$/i.exec(input);
  if (!match) throw invalid();
  const [, user, namedHost, rawPort] = match;
  const host = namedHost.startsWith('[') ? namedHost.slice(1, -1) : namedHost;
  const port = rawPort === undefined ? undefined : Number(rawPort);
  if (user?.startsWith('-') || !(/^[a-z0-9][a-z0-9_.-]*$/i.test(host) || isIP(host) === 6)
    || (port !== undefined && (port < 1 || port > 65535))) throw invalid();
  const destination = (user ? user + '@' : '') + (isIP(host) === 6 ? '[' + host + ']' : host);
  return { host, user, port, normalized: port === undefined ? destination : 'ssh://' + destination + ':' + port };
}

function normalizeSshDestination(value) {
  return parseSshDestination(value).normalized;
}

function sshArguments(target) {
  const { host, user, port } = target;
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2'];
  if (user) args.push('-l', user);
  if (port !== undefined) args.push('-p', String(port));
  args.push('--', host);
  return args;
}

function runWorker(target, input, native, outputLimit, timeout, file, unlimitedAssets, transport) {
  const mode = unlimitedAssets ? ['unlimited-assets'] : [];
  const args = [...(transport?.args ?? sshArguments(target)), [remoteCommand, ...mode].join(' ')];
  return new Promise((resolve, reject) => {
    const process = spawn(native ? 'python3' : 'ssh', native ? ['-c', bootstrap, ...mode] : args, {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: transport?.env,
    });
    const chunks = [];
    const hash = file && createHash('sha256');
    let binary = false;
    let fileBytes = 0;
    let bytes = 0;
    let stderr = '';
    let failure;
    const abort = message => {
      if (!failure) failure = new Error(message);
      process.kill();
    };
    const timer = setTimeout(() => abort('连接远程主机超时。'), timeout);
    process.stdout.on('data', chunk => {
      if (failure) return;
      const first = bytes === 0;
      // File replies start with a NUL byte. Worker errors still use JSON.
      if (first && file) binary = chunk[0] === 0;
      bytes += chunk.length;
      if (bytes > (file && !binary ? 16 * 1024 : outputLimit)) {
        abort('远程主机返回的数据过多。');
        return;
      }
      if (!binary) {
        chunks.push(chunk);
        return;
      }

      const content = first ? chunk.subarray(1) : chunk;
      hash.update(content);
      const start = file.range ? Math.max(0, file.range.start - fileBytes) : 0;
      const end = file.range ? Math.min(content.length, file.range.end + 1 - fileBytes) : content.length;
      if (start < end) chunks.push(content.subarray(start, end));
      fileBytes += content.length;
    });
    process.stderr.on('data', chunk => {
      if (stderr.length < 2048) stderr += chunk.toString('utf8').slice(0, 2048 - stderr.length);
    });
    process.stdin.on('error', error => {
      if (error.code !== 'EPIPE') abort('无法向远程主机发送请求。');
    });
    process.on('error', error => {
      if (!failure) failure = new Error(error.code === 'ENOENT' ? '本机未安装 OpenSSH 客户端。' : '无法启动 OpenSSH 客户端。');
    });
    process.once('close', code => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (code !== 0) return reject(new Error('SSH 连接失败。' + (!transport && stderr.trim() ? '\n' + stderr.trim() : '')));
      try {
        if (binary) {
          if (hash.digest('hex') !== file.sha256 || (file.range && file.range.end >= fileBytes)) {
            throw new Error('远程文件已变更，请重新扫描。');
          }
          resolve(Buffer.concat(chunks));
          return;
        }
        const response = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof response?.error === 'string') throw Object.assign(new Error(response.error), { statusCode: response.status });
        if (file || !response || !Object.hasOwn(response, 'result')) throw new Error('无法读取远程主机返回的数据。');
        resolve(response.result);
      } catch (error) {
        reject(error instanceof SyntaxError ? new Error('无法读取远程主机返回的数据。') : error);
      }
    });
    process.stdin.end(worker + '\n' + input);
  });
}

async function sshOperation(destination, operation, payload = {}, native = false, range, unlimitedAssets = false, transport) {
  if (!operations.has(operation) || !payload || typeof payload !== 'object') throw new Error('远程操作无效。');
  const target = parseSshDestination(destination);
  const data = { ...payload };
  if (operation === 'write' || operation === 'save') {
    if (!Buffer.isBuffer(data.bytes) || (!unlimitedAssets && data.bytes.length > maxBytes)) throw new Error('文件不受支持或超过 24 MiB。');
    data.bytes = data.bytes.toString('base64');
  }
  const input = JSON.stringify({ operation, payload: data, extensions });
  const svnCommand = operation === 'vcs' && data.provider === 'svn' && Array.isArray(data.args) ? data.args[0] : undefined;
  const selectedCommit = svnCommand === 'commitSelected';
  const bulkFiles = operation === 'createFiles' || (operation === 'prepare' && data.templateSeed !== undefined);
  const limit = unlimitedAssets && ['createFiles', 'write', 'save'].includes(operation) ? Infinity
    : bulkFiles ? 128 * 1024 * 1024 : ['write', 'save'].includes(operation) ? maxEncoded + 8_192
    : selectedCommit ? maxSvnCommitBytes + 8_192 : 8_192;
  if ((bulkFiles || selectedCommit ? Buffer.byteLength(input) : input.length) > limit) throw new Error('远程操作数据过多。');
  const svnStatus = svnCommand === 'agentStatus' || svnCommand === 'status' && data.args.includes('--xml');
  const gitStatus = operation === 'vcs' && data.provider === 'git' && data.args?.[0] === 'fileStatus';
  const file = operation === 'read' || operation === 'revision' ? { sha256: data.sha256, range } : undefined;
  const outputLimit = file ? (unlimitedAssets ? Infinity : maxBytes + 1) : (gitStatus ? 96 : svnStatus ? 48 : 16) * 1024 * 1024;
  const timeout = selectedCommit ? 15 * 60_000 : operation === 'prepare' || operation === 'svn' ? 135_000 : 45_000;
  const result = await runWorker(target, input, native, outputLimit, timeout, file, unlimitedAssets, transport);
  if (operation !== 'write') return result;
}

module.exports = { normalizeSshDestination, parseSshDestination, sshArguments, sshOperation };

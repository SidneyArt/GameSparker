import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readdir, lstat, realpath, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join, relative, sep, win32 } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { BlenderSettings } from '../shared/contracts.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import type { AgentSettings } from './agent-settings.ts';
import { AppError } from './config.ts';
import { inspectMedia } from './media.ts';

const execute = promisify(execFile);
export const blenderFileLimit = 24 * 1024 ** 2;
const inputPath = z.string().min(1).max(4096);
export const blenderFileData = z.base64().min(4).max(Math.ceil(blenderFileLimit / 3) * 4);
export const blenderAssetData = (unlimitedAssets: boolean) => unlimitedAssets ? z.base64().min(4) : blenderFileData;
export const hostedBlenderSource = (mime: string) => mime === 'model/gltf-binary' || mime === 'model/gltf+json';

async function binaries(explicit: string) {
  if (explicit) {
    if (!isAbsolute(explicit) || !/^blender(?:\.exe)?$/i.test(basename(explicit))) {
      throw new AppError(400, '请输入 Blender 可执行文件的绝对路径。');
    }
    return [explicit];
  }
  const filename = process.platform === 'win32' ? 'blender.exe' : 'blender';
  const found = (process.env.PATH ?? '').split(delimiter).map(item => item.replace(/^"|"$/g,''))
    .filter(isAbsolute).map(directory => join(directory, filename));
  if (process.platform === 'darwin') found.push('/Applications/Blender.app/Contents/MacOS/Blender');
  if (process.platform === 'win32') {
    const directory = join(process.env.ProgramFiles || 'C:\\Program Files', 'Blender Foundation');
    const versions = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const item of versions.sort((a,b) => b.name.localeCompare(a.name, 'en', { numeric: true }))) {
      if (item.isDirectory() && /^Blender \d/i.test(item.name)) found.push(join(directory, item.name, 'blender.exe'));
    }
  }
  return found;
}

async function locate(executable: string) {
  for (const candidate of new Set(await binaries(executable))) {
    try {
      const binary = await realpath(candidate);
      if (!(await stat(binary)).isFile()) continue;
      const { stdout } = await execute(binary, ['--version'], { timeout: 6000, maxBuffer: 128_000, windowsHide: true });
      const version = stdout.match(/^Blender (\d+\.\d+(?:\.\d+)?)/m)?.[1];
      if (version) return { binary, version };
    } catch { /* Try the next installed copy. */ }
  }
}
export async function probeBlender(config: Pick<BlenderSettings,'executable'|'enabled'>, force = false): Promise<BlenderSettings> {
  if (!config.enabled && !force) return { ...config, available: false, detail: '此主机已关闭 Blender。' };
  const found = await locate(config.executable);
  return { ...config, available: Boolean(found), version: found?.version,
    detail: found ? 'Blender ' + found.version + ' · ' + found.binary : '未找到可运行的 Blender，请安装 Blender 或检查可执行文件路径。' };
}

const hostedProbes = new Map<string, { expires: number; result: Promise<string | undefined> }>();

export async function probeHostedBlender(settings: AgentSettings, force = false): Promise<BlenderSettings> {
  const { enabled } = settings.blender();
  const executable = settings.hostedBlender;
  if (!executable) return { enabled: false, executable: '', available: false, detail: '托管工作区未配置 Blender 执行环境。' };
  let cached = hostedProbes.get(executable);
  if (!cached || cached.expires <= Date.now() || force) {
    cached = { expires: Date.now() + 30_000, result: locate(executable).then(found => found?.version, () => undefined) };
    hostedProbes.set(executable, cached);
  }
  const version = await cached.result;
  const available = Boolean(version && (enabled || force));
  const detail = !enabled && !force ? '此主机已关闭 Blender。'
    : version ? 'Blender ' + version : '执行主机未找到 Blender。';
  return { enabled, executable: '', available, version, detail };
}

async function projectInput(directory: string | undefined, path: string) {
  if (!directory || !isAbsolute(directory)) throw new AppError(409, '此工程尚未绑定目录。');
  const parts = path ? path.replaceAll('\\', '/').split('/') : [];
  if (isAbsolute(path) || win32.isAbsolute(path) || parts.some(part => !validProjectNamePart(part))) {
    throw new AppError(400, '请输入工程内的相对路径。');
  }
  const root = await realpath(directory);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const info = await lstat(current).catch(() => { throw new AppError(404, '工程文件或目录不存在。'); });
    if (info.isSymbolicLink()) throw new AppError(403, '请选择工程中的实际路径，无法使用符号链接。');
  }
  const file = await realpath(current).catch(() => { throw new AppError(404, '工程文件或目录不存在。'); });
  const rel = relative(root, file);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new AppError(403, '路径超出了工程目录。');
  return { root, file };
}

export async function listBlenderInputs(settings: AgentSettings, value: unknown) {
  await settings.load();
  if (!settings.blender().enabled) throw new AppError(403, '此主机已关闭 Blender。');
  const { projectDirectory, path, offset } = z.object({ projectDirectory: inputPath.optional(), path: z.string().max(1024).default(''),
    offset: z.number().int().min(0).max(1_000_000).default(0) }).parse(value);
  const { file } = await projectInput(projectDirectory, path);
  if (!(await stat(file)).isDirectory()) throw new AppError(400, '请选择工程目录。');
  const entries = (await readdir(file, { withFileTypes: true })).filter(entry => (entry.isDirectory() || entry.isFile()) && validProjectNamePart(entry.name))
    .sort((a,b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  return { entries: entries.slice(offset, offset+160).map(entry => ({ name: entry.name, directory: entry.isDirectory() })),
    nextOffset: entries.length > offset + 160 ? offset + 160 : undefined };
}

export async function runBlender(settings: AgentSettings, value: unknown, signal: AbortSignal, unlimitedAssets = false) {
  await settings.load();
  if (!settings.blender().enabled) throw new AppError(403, '此主机已关闭 Blender。');
  const hosted = settings.hostedBlender !== undefined;
  const { projectDirectory, projectPath, source, operations, exportFbx } = z.strictObject({ projectDirectory: inputPath.optional(),
    projectPath: inputPath.optional(), source: z.strictObject({ filename: z.string().min(1).max(230), data: blenderAssetData(unlimitedAssets) }).optional(),
    operations: z.unknown(), exportFbx: z.literal(true).optional() }).parse(value);
  const [{ blenderToolSchema }, { Value }] = await Promise.all([import('./blender-schema.ts'), import('typebox/value')]);
  signal.throwIfAborted();
  if (!Value.Check(blenderToolSchema.properties.operations, operations) || JSON.stringify(operations).length > 1_000_000
    || projectPath && (source || hosted) || exportFbx && (!source || source.filename !== 'original.blend' || projectPath || (operations as unknown[]).length)) {
    throw new AppError(400, '建模操作或模型输入无效。');
  }
  const found = await locate(settings.blender().executable);
  if (!found) throw new AppError(503, '执行主机未找到 Blender。');
  const work = await mkdtemp(join(tmpdir(), 'gamesparker-model-'));
  try {
    let file = '', root = work;
    if (projectPath) {
      const project = await projectInput(projectDirectory, projectPath);
      if (!(await stat(project.file)).isFile()) throw new AppError(400, '请选择工程内的普通文件。');
      file = project.file; root = project.root;
    } else if (source) {
      if (!validProjectNamePart(source.filename)) throw new AppError(400, '模型输入文件名无效。');
      const bytes = Buffer.from(source.data, 'base64');
      // Validate self-contained glTF before an importer can resolve any dependency.
      if (hosted && /\.gl(?:b|tf)$/i.test(source.filename)) await inspectMedia(bytes, source.filename, unlimitedAssets);
      file = join(work, 'source-' + source.filename);
      await writeFile(file, bytes, { flag: 'wx' });
    }
    const recipe = join(work, 'scene.json');
    await writeFile(recipe, JSON.stringify({ file, root, operations, exportFbx }));
    // Blender reads its script with the operating system, including when the desktop runtime is archived.
    const driver = join(work, 'blender-driver.py');
    await copyFile(new URL('./blender-driver.py', import.meta.url), driver);
    try {
      const env = hosted ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        TMP: work, TEMP: work, TMPDIR: work, BLENDER_USER_RESOURCES: work,
        BLENDER_USER_CONFIG: work, BLENDER_USER_SCRIPTS: work } : process.env;
      await execute(found.binary, ['--background', ...(hosted ? ['--factory-startup'] : []), '--disable-autoexec', '--threads', '2',
        '--python-exit-code', '17', '--python', driver, '--', recipe], { cwd: work, timeout: 150_000,
        killSignal: 'SIGKILL', signal, maxBuffer: 3 * 1024 ** 2, windowsHide: true,
        env: { ...env, PYTHONPATH: '', PYTHONNOUSERSITE: '1' } });
    } catch {
      signal.throwIfAborted();
      const detail = hosted ? '' : await readFile(join(work, 'failure.txt'), 'utf8').catch(() => '');
      throw new AppError(422, (exportFbx ? 'Blender 未能导出 FBX。' : 'Blender 未能完成建模。') + (detail || '请检查输入格式、操作及运行时限。'));
    }
    const output = async (filename: string) => {
      const path = join(work, filename);
      if (!unlimitedAssets && (await stat(path)).size > blenderFileLimit) throw new AppError(413, '生成的单个模型文件超过 24 MiB。');
      const bytes = await readFile(path);
      await inspectMedia(bytes, filename, unlimitedAssets);
      return bytes.toString('base64');
    };
    if (exportFbx) return { fbx: await output('result.fbx') };
    const [glb, blend] = await Promise.all([output('result.glb'), output('result.blend')]);
    if (!unlimitedAssets && glb.length + blend.length > 56 * 1024 ** 2) throw new AppError(413, '模型结果超出主机传输上限。');
    return { glb, blend };
  } finally { await rm(work, { recursive: true, force: true }); }
}

export async function decodeBlenderResult(response: unknown, unlimitedAssets = false) {
  const assetData = blenderAssetData(unlimitedAssets);
  const result = z.strictObject({ glb: assetData, blend: assetData }).parse(response);
  const glb = Buffer.from(result.glb, 'base64'), blend = Buffer.from(result.blend, 'base64');
  const [glbInfo, blendInfo] = await Promise.all([inspectMedia(glb, 'result.glb', unlimitedAssets), inspectMedia(blend, 'result.blend', unlimitedAssets)]);
  return { glb, blend, glbInfo, blendInfo };
}

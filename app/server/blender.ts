import { execFile } from 'node:child_process';
import { mkdtemp, readdir, lstat, realpath, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join, relative, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { BlenderSettings } from '../shared/contracts.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import type { AgentSettings } from './agent-settings.ts';
import { AppError } from './config.ts';
import { inspectMedia } from './media.ts';

const execute = promisify(execFile);
export const blenderFileLimit = 24 * 1024 ** 2;
const inputPath = z.string().min(1).max(4096);
export const blenderFileData = z.base64().min(4).max(Math.ceil(blenderFileLimit / 3) * 4);
const encodedResult = z.strictObject({ glb: blenderFileData, blend: blenderFileData });
const name = Type.String({ minLength: 1, maxLength: 96 });
const identifier = Type.String({ pattern: '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' });
const coordinate = Type.Number({ minimum: -100000, maximum: 100000 });
const vector = Type.Array(coordinate, { minItems: 3, maxItems: 3 });
const color = Type.Number({ minimum: 0, maximum: 1 });
const index = Type.Integer({ minimum: 0, maximum: 8191 });
const op = Type.Object({
  action: Type.Union(['cube','sphere','cylinder','cone','torus','plane','mesh','modify','delete','duplicate'].map(value => Type.Literal(value))),
  name, target: Type.Optional(name),
  location: Type.Optional(vector), rotation: Type.Optional(vector), scale: Type.Optional(vector),
  color: Type.Optional(Type.Array(color, { minItems: 3, maxItems: 3 })), smooth: Type.Optional(Type.Boolean()),
  bevel: Type.Optional(Type.Number({ minimum: 0, maximum: 100 })),
  vertices: Type.Optional(Type.Array(vector, { maxItems: 8192 })),
  faces: Type.Optional(Type.Array(Type.Array(index, { minItems: 3, maxItems: 32 }), { maxItems: 8192 })),
}, { additionalProperties: false });
export const blenderToolSchema = Type.Object({
  filename: name,
  versionId: Type.Optional(identifier),
  projectPath: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
  previous: Type.Optional(Type.Boolean()),
  previousRunId: Type.Optional(identifier),
  previousOutputId: Type.Optional(identifier),
  operations: Type.Array(op, { maxItems: 300 }),
}, { additionalProperties: false });
export type BlenderToolInput = Static<typeof blenderToolSchema>;
export const blenderListSchema = Type.Object({ path: Type.Optional(Type.String({ maxLength: 1024 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_000_000 })) }, { additionalProperties: false });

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

export async function runBlender(settings: AgentSettings, value: unknown, signal: AbortSignal) {
  await settings.load();
  if (!settings.blender().enabled) throw new AppError(403, '此主机已关闭 Blender。');
  const { projectDirectory, projectPath, source, operations, exportFbx } = z.strictObject({ projectDirectory: inputPath.optional(),
    projectPath: inputPath.optional(), source: z.strictObject({ filename: z.string().min(1).max(230), data: blenderFileData }).optional(),
    operations: z.unknown(), exportFbx: z.literal(true).optional() }).parse(value);
  if (!Value.Check(blenderToolSchema.properties.operations, operations) || JSON.stringify(operations).length > 1_000_000
    || source && projectPath || exportFbx && (!source || source.filename !== 'original.blend' || projectPath || (operations as unknown[]).length)) {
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
      file = join(work, 'source-' + source.filename);
      await writeFile(file, Buffer.from(source.data, 'base64'), { flag: 'wx' });
    }
    const recipe = join(work, 'scene.json');
    await writeFile(recipe, JSON.stringify({ file, root, operations, exportFbx }));
    const driver = fileURLToPath(new URL('./blender-driver.py', import.meta.url));
    try {
      await execute(found.binary, ['--background', '--disable-autoexec', '--threads', '2',
        '--python-exit-code', '17', '--python', driver, '--', recipe], { cwd: work, timeout: 150_000,
        killSignal: 'SIGKILL', signal, maxBuffer: 3 * 1024 ** 2, windowsHide: true,
        env: { ...process.env, PYTHONPATH: '', PYTHONNOUSERSITE: '1' } });
    } catch {
      signal.throwIfAborted();
      const detail = await readFile(join(work, 'failure.txt'), 'utf8').catch(() => '');
      throw new AppError(422, (exportFbx ? 'Blender 未能导出 FBX。' : 'Blender 未能完成建模。') + (detail || '请检查输入格式、操作及运行时限。'));
    }
    const output = async (filename: string) => {
      const path = join(work, filename);
      if ((await stat(path)).size > blenderFileLimit) throw new AppError(413, '生成的单个模型文件超过 24 MiB。');
      const bytes = await readFile(path);
      await inspectMedia(bytes, filename);
      return bytes.toString('base64');
    };
    if (exportFbx) return { fbx: await output('result.fbx') };
    const [glb, blend] = await Promise.all([output('result.glb'), output('result.blend')]);
    if (glb.length + blend.length > 56 * 1024 ** 2) throw new AppError(413, '模型结果超出主机传输上限。');
    return { glb, blend };
  } finally { await rm(work, { recursive: true, force: true }); }
}

export async function decodeBlenderResult(response: unknown) {
  const result = encodedResult.parse(response);
  const glb = Buffer.from(result.glb, 'base64'), blend = Buffer.from(result.blend, 'base64');
  const [glbInfo, blendInfo] = await Promise.all([inspectMedia(glb, 'result.glb'), inspectMedia(blend, 'result.blend')]);
  return { glb, blend, glbInfo, blendInfo };
}

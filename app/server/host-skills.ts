import { lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { maxHostSkillBytes, maxHostSkillFiles } from '../shared/contracts.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import { AppError } from './config.ts';

const skillsDirectory = () => join(homedir(), '.agents', 'skills');
const skillFiles = z.object({
  files: z.array(z.object({ path: z.string().min(1).max(240), data: z.base64().max(Math.ceil(maxHostSkillBytes / 3) * 4) }))
    .min(1).max(maxHostSkillFiles),
});
const metadata = z.object({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
  description: z.string().trim().min(1).max(1024),
});

export async function readSkillMetadata(markdown: string) {
  const frontmatter = markdown.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  const { parse } = await import('yaml');
  try {
    if (!frontmatter) throw new Error();
    return metadata.parse(parse(frontmatter[1], { maxAliasCount: 0 }));
  } catch { throw new AppError(400, 'SKILL.md 需要有效的 name 和 description。'); }
}

export async function installHostSkill(body: unknown, directory = skillsDirectory()) {
  const { files } = skillFiles.parse(body);
  const paths = new Set<string>();
  let size = 0;
  const entries = files.map(({ path, data }) => {
    const parts = path.split('/');
    const key = path.normalize('NFC').toLowerCase();
    if (!parts.every(validProjectNamePart) || paths.has(key)) throw new AppError(400, '技能文件路径无效或重复。');
    paths.add(key);
    const bytes = Buffer.from(data, 'base64');
    size += bytes.length;
    return { path, parts, bytes };
  });
  if (size > maxHostSkillBytes) throw new AppError(413, '技能文件合计最多 4 MiB。');
  const main = entries.find(file => file.path === 'SKILL.md');
  if (!main || entries.some(file => file !== main && file.parts.at(-1)?.toLowerCase() === 'skill.md')) {
    throw new AppError(400, '请选择包含一个根目录 SKILL.md 的技能。');
  }
  const { name } = await readSkillMetadata(main.bytes.toString('utf8'));

  await mkdir(directory, { recursive: true, mode: 0o700 });
  const target = join(await realpath(directory), name);
  try { await mkdir(target, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new AppError(409, '这台主机上已有同名技能。');
    throw error;
  }
  try {
    for (const file of entries.filter(file => file !== main)) {
      const path = join(target, ...file.parts);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, file.bytes, { flag: 'wx', mode: 0o600 });
    }
    await writeFile(join(target, 'SKILL.md'), main.bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}

export async function removableSkillDirectory(path: string, directory = skillsDirectory()) {
  if (basename(path) !== 'SKILL.md') return;
  try {
    const root = await realpath(directory);
    const parent = dirname(path);
    if (!(await lstat(parent)).isDirectory() || !(await lstat(path)).isFile()) return;
    const target = await realpath(parent);
    if (dirname(target) === root) return target;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function uninstallHostSkill(path: string, root = skillsDirectory()) {
  const directory = await removableSkillDirectory(path, root);
  if (!directory) throw new AppError(409, '此技能需在原来的安装位置管理。');
  await rm(directory, { recursive: true });
}

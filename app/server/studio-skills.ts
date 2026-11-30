import { cp, lstat, mkdir, mkdtempDisposable, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { HostAgentSkill } from '../shared/contracts.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import { AppError } from './config.ts';
import { sha256 } from './files.ts';
import { installHostSkill, readSkillMetadata, uninstallHostSkill } from './host-skills.ts';

export const studioSkillId = z.string().regex(/^[a-f0-9]{64}$/);
const maxSkills = 32;
const maxExcerpt = 16_000;
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

async function optional<T>(work: Promise<T>) {
  try { return await work; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export class StudioSkills {
  private changes: Promise<unknown> = Promise.resolve();
  private readonly root: string;
  private readonly inherited?: StudioSkills;

  constructor(root: string, inherited?: StudioSkills) {
    this.root = root;
    this.inherited = inherited;
  }

  private disabled(id: string) { return join(this.root, '.disabled-' + id); }
  private serialize<T>(work: () => Promise<T>) {
    const result = this.changes.then(work);
    this.changes = result.then(() => undefined, () => undefined);
    return result;
  }

  private async inheritedStore() {
    return this.inherited && !await optional(lstat(this.root)) ? this.inherited : undefined;
  }

  private copyTo(root: string) {
    return this.serialize(async () => {
      if (await optional(lstat(this.root))) await cp(this.root, root, { recursive: true });
      else await mkdir(root, { mode: 0o700 });
    });
  }

  async list(): Promise<HostAgentSkill[]> {
    const folders = await optional(readdir(this.root, { withFileTypes: true })) ?? [];
    const rows = await Promise.all(folders.filter(folder => folder.isDirectory() && skillName.test(folder.name)).map(async folder => {
      const readme = await optional(readFile(join(this.root, folder.name, 'SKILL.md'), 'utf8'));
      if (!readme) return;
      const { name, description } = await readSkillMetadata(readme);
      if (name !== folder.name) return;
      const id = sha256(name);
      return { id, name, command: name, description: description.slice(0, 320), scope: 'user' as const,
        enabled: !await optional(lstat(this.disabled(id))), removable: true };
    }));
    return rows.flatMap(skill => skill ? [skill] : []).sort((a, b) => a.name.localeCompare(b.name));
  }

  manage(method: string, body: unknown): Promise<HostAgentSkill[]> {
    if (method === 'GET') return this.changes.then(async (): Promise<HostAgentSkill[]> => {
      const inherited = await this.inheritedStore();
      return inherited ? inherited.manage(method, body) : this.list();
    });
    return this.serialize(async () => {
      const inherited = await this.inheritedStore();
      if (inherited) {
        const parent = dirname(this.root);
        await mkdir(parent, { recursive: true, mode: 0o700 });
        await using temporary = await mkdtempDisposable(join(parent, '.skills-'));
        const staged = join(temporary.path, 'skills');
        await inherited.copyTo(staged);
        const skills = await new StudioSkills(staged).manage(method, body);
        await rename(staged, this.root);
        return skills;
      }
      const skills = await this.list();
      if (method === 'POST') {
        if (skills.length >= maxSkills) throw new AppError(429, '此工作区最多安装 32 个技能。');
        await installHostSkill(body, this.root);
      } else {
        const selection = z.object({ id: studioSkillId });
        const input = method === 'PUT' ? selection.extend({ enabled: z.boolean() }).parse(body) : selection.parse(body);
        const skill = skills.find(item => item.id === input.id);
        if (!skill) throw new AppError(404, '找不到这台主机上的技能。');
        if ('enabled' in input && !input.enabled) await writeFile(this.disabled(skill.id), '', { mode: 0o600 });
        else if (method === 'DELETE') {
          await uninstallHostSkill(join(this.root, skill.name, 'SKILL.md'), this.root);
          await rm(this.disabled(skill.id), { force: true });
        } else await rm(this.disabled(skill.id), { force: true });
      }
      return this.list();
    });
  }

  private async enabled(id: string) {
    const skill = (await this.list()).find(item => item.id === id && item.enabled);
    if (!skill) throw new AppError(404, '找不到已启用的技能。');
    return skill;
  }

  requireEnabled(id: string): Promise<HostAgentSkill> {
    return this.changes.then(async () => {
      const inherited = await this.inheritedStore();
      return inherited ? inherited.requireEnabled(id) : this.enabled(id);
    });
  }

  select(id: string): ReturnType<StudioSkills['snapshot']> {
    return this.serialize(async () => {
      const inherited = await this.inheritedStore();
      return inherited ? inherited.select(id) : this.snapshot(id);
    });
  }

  private async snapshot(id: string) {
    const skill = await this.enabled(id);
    const directory = join(this.root, skill.name);
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    const files = entries.filter(entry => entry.isFile()).map(entry =>
      join(entry.parentPath, entry.name).slice(directory.length + 1).replaceAll('\\', '/')).sort();
    const snapshot = new Map(await Promise.all(files.map(async path => [path, await readFile(join(directory, ...path.split('/')))] as const)));
    const read = async (path: string, offset = 0) => {
      if (!path.split('/').every(validProjectNamePart)) throw new AppError(404, '找不到此技能文件。');
      const data = snapshot.get(path);
      if (!data) throw new AppError(404, '找不到此技能文件。');
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
      catch { throw new AppError(415, '此技能文件无法按 UTF-8 文本读取。'); }
      if (text.includes('\0')) throw new AppError(415, '此技能文件无法按 UTF-8 文本读取。');
      return { path, text: text.slice(offset, offset + maxExcerpt), nextOffset: offset + maxExcerpt < text.length ? offset + maxExcerpt : undefined };
    };
    return { skill, files, instruction: await read('SKILL.md'), read };
  }
}

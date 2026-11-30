import { z } from 'zod';

const directory = z.string().min(1).max(2048).regex(/^[^\p{Cc}]+$/u, '项目目录包含无效字符。');
const destination = z.string().min(1).max(512).regex(/^(?:ssh:\/\/)?[a-z\d_@.:[\]-]+$/i, 'SSH 地址无效。');
const svnUrl = z.string().min(1).max(2048).regex(/^[^\s\p{Cc}]+$/u).refine(value => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url && ['https:', 'http:', 'svn:', 'svn+ssh:', 'file:'].includes(url.protocol)
    && (url.protocol === 'file:' ? !url.host && !url.username && url.pathname.startsWith('/') : Boolean(url.hostname))
    && !url.password && !url.search && !url.hash;
}, '请使用有效的 SVN 仓库地址，地址中不能包含密码。');

export const projectSettingsUpdate = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  svnUrl: svnUrl.nullable().optional(),
  expectedSvnUrl: svnUrl.nullable().optional(),
  plugins: z.strictObject({ blender: z.boolean() }).optional(),
}).refine(input => input.name !== undefined || input.svnUrl !== undefined || input.plugins !== undefined, '请选择要更新的工程设置。')
  .refine(input => (input.svnUrl === undefined) === (input.expectedSvnUrl === undefined), '修改 SVN 设置时需要提供原地址。');

export type ProjectSettingsUpdate = z.infer<typeof projectSettingsUpdate>;

export const projectLocation = z.strictObject({
  host: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('local') }),
    z.strictObject({ kind: z.literal('ssh'), destination }),
  ]),
  directory,
  svnUrl: svnUrl.nullable(),
}).refine(({ host, directory }) => {
  if (host.kind === 'ssh') return directory.startsWith('/');
  return /^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(directory);
}, '请选择主机上的绝对目录。');

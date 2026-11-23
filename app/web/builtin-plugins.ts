import type { BuiltinPluginId } from '../shared/contracts.ts';
import blenderLogo from './blender-logo.png';

interface BuiltinPlugin {
  id: BuiltinPluginId;
  name: string;
  category: string;
  description: string;
  summary: string;
  logo: string;
}

export const blenderPlugin = {
  id: 'blender',
  name: 'Blender',
  category: '3D 模型',
  description: '在工程主机上创建和编辑 3D 模型，导出 GLB 或可编辑的 .blend 文件。',
  summary: '创建 3D 模型，导出 GLB 或 .blend',
  logo: blenderLogo,
} as const satisfies BuiltinPlugin;

export const builtinPlugins: readonly BuiltinPlugin[] = [blenderPlugin];

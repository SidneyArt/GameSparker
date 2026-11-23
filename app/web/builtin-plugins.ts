import type { BuiltinPluginId } from '../shared/contracts.ts';
import type { IconName } from './workspace-chrome.tsx';

export const builtinPlugins = [{
  id: 'blender',
  name: 'Blender',
  category: '3D 模型',
  description: '在工程主机上创建或编辑 3D 模型，导出可直接使用的 GLB 和可编辑的 .blend 文件。',
  icon: 'box',
}] as const satisfies readonly { id: BuiltinPluginId; name: string; category: string; description: string; icon: IconName }[];

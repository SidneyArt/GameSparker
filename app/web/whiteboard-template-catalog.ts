import type { WhiteboardImageRatio, WhiteboardPixelLevel } from '../shared/whiteboard.ts';

type Preset = { id: string; name: string; brief: string; ratio: WhiteboardImageRatio; grid?: readonly [number, number] };
function preset(id: string, name: string, brief: string, ratio: WhiteboardImageRatio = '1:1', grid?: readonly [number, number]): Preset {
  return { id, name, brief, ratio, grid };
}

const actions = [
  ['idle', '待机', 'One seamless idle cycle. Animate quiet breathing, shifts of weight, and cloth settling. Keep the feet planted.'],
  ['walk', '行走', 'One readable walk cycle toward the right. Alternate weight-bearing and passing poses, with the feet returning to a consistent baseline.'],
  ['run', '奔跑', 'One run cycle toward the right with long strides, visible arm swing, forward lean, and a brief airborne phase.'],
  ['attack', '攻击', 'One attack with anticipation, strike, impact, follow-through, then recovery. The active frame must read clearly.'],
  ['hurt', '受击', 'A brief hit reaction with clear impact, recoil, and recovery. Hold the original body proportions and equipment.'],
  ['down', '倒地', 'A defeat animation with loss of balance, contact with the ground, and a held final pose.'],
] as const;

const effects = [
  preset('fire-hit', '火焰冲击', 'A compact flame impact. Show ignition, a white-hot tongue of expanding fire, scattered sparks, and fading embers.', '4:3', [4, 3]),
  preset('ice-impact', '寒冰冲击', 'Blue ice impact. A cyan glint builds into angular crystals, bursts into shards, and ends in sparse frost.', '4:3', [4, 3]),
  preset('wave-impact', '海浪冲击', 'A crest builds, curls forward, crashes, scatters foam, and retreats.', '4:3', [4, 3]),
  preset('water-splash', '水滴飞溅', 'A falling drop strikes a surface. Arcs rise, droplets fall, and the ripples contract.', '4:3', [4, 3]),
  preset('electric-orb', '电球爆裂', 'Violet fragments orbit a charging electric core that bursts into little branching bolts.', '3:4', [3, 4]),
  preset('lightning', '落雷冲击', 'A warning flicker, descending lightning bolt, forked ground impact, brief bright flash, and residual sparks.', '3:2', [5, 2]),
  preset('ice-claw', '冰爪斩击', 'Three clean, parallel diagonal frost claws slash across the cell and shed tiny ice shards.', '4:3', [4, 3]),
  preset('electric-trail', '电能拖尾', 'A charged point dashes across the cell, leaving branching lightning that breaks apart and fades.', '4:3', [4, 3]),
  preset('crescent-slash', '蓝白月牙斩', 'A blue-white crescent sweeps through a readable curve, hits its brightest point, then breaks into particles.', '4:3', [4, 3]),
  preset('smoke', '烟雾消散', 'A compact cloud expands into soft-shaped pixel clusters, divides into wisps, and disperses.', '4:3', [4, 3]),
  preset('energy-wave', '绿色能量波', 'Small green fragments gather into a vortex. Release a lateral wave and expanding ring, then dissipate.', '4:3', [4, 3]),
  preset('water-orb', '水球魔法', 'Droplets collect into a spinning water orb. It pulses, launches, and breaks into small transparent droplets.', '4:3', [4, 3]),
];

export const boardTemplateCatalog = [
  { id: 'characters', name: '角色', description: '角色设定图、俯视角色和立绘', color: '5', presets: [
    preset('character-sheet', '角色设定图', 'Create a character production sheet with a large full-body view, front/side/back turnarounds, three expressions, and equipment closeups. Repeat the same proportions, costume and colors across the sheet.', '4:3'),
    preset('rpg-character', '俯视 RPG 角色', 'Create a four-direction gameplay sprite sheet: down, left, right, and up from a three-quarter overhead camera. Use the same scale, shadow policy, and center across views.', '1:1', [2, 2]),
    preset('multi-angle', '多角度角色', 'Create four genuinely different front, side, back, and three-quarter views of one character on identical footing and scale.', '4:3', [2, 2]),
    preset('portrait', '角色立绘', 'Produce a single polished full-body character portrait, with a clear silhouette, expressive gesture, and equipment readable at small size.', '3:4'),
  ] },
  { id: 'animation', name: '帧动画', description: '待机、行走、攻击等动作帧', color: '6', presets: [
    ...actions.map(([id, name, brief]) => preset(id, name, brief, '4:3', [4, 3])),
    preset('continuous-sequence', '自定义连续动作', 'Animate the requested action with distinct key poses, anticipation and follow-through. Show one continuous action rather than independent illustrations.', '4:3', [4, 3]),
    preset('consistent-sequence', '一致性序列图', 'Create a narrative storyboard with nine distinct shots. Keep character identity, costume and locations consistent. Vary camera framing and scene staging across panels.', '1:1', [3, 3]),
  ] },
  { id: 'terrain', name: '地图', description: '地形、瓦片和建筑', color: '4', presets: [
    preset('terrain', '地图地形', 'Design a playable overhead map with readable routes, natural obstacles, distinct landmarks, and coherent biomes. Avoid characters, labels and interface elements.', '4:3'),
    preset('tileset', '可平铺瓦片', 'Create a modular tileset with interior, outer edges, inner corners and transitions. Match opposing borders pixel for pixel so the tiles repeat seamlessly.', '1:1', [4, 4]),
    preset('building', '建筑素材', 'Create a structure seen at a consistent game camera angle, with readable entrances and scale compared to a character. Isolate it on transparent alpha.', '4:3'),
  ] },
  { id: 'objects', name: '道具', description: '道具、装备和 UI 图标', color: '3', presets: [
    preset('prop', '道具与装备', 'Create a set of distinct game props and equipment with consistent size and lighting. Preserve each silhouette under a top-left key light.', '4:3', [4, 3]),
    preset('icon', 'UI 图标', 'Create game inventory and ability icons with centered silhouettes, equal padding and a single visual language. Make each symbol readable at 24 pixels.', '1:1', [3, 3]),
  ] },
  { id: 'creatures', name: '生物', description: '怪物和动物', color: '1', presets: [
    preset('monster', '怪物设定图', 'Create an enemy design sheet with front, side, back and attack silhouette. Show anatomy and material transitions while matching the scale of related creatures.', '4:3', [2, 2]),
    preset('animal', '动物与伙伴', 'Create a small animal reference sheet with front, profile, back and a species-specific action. Maintain distinct markings and consistent anatomy.', '4:3', [2, 2]),
  ] },
  { id: 'scenes', name: '场景', description: '游戏场景和背景', color: '5', presets: [
    preset('scene', '游戏场景', 'Design a complete game backdrop with deliberate foreground, gameplay plane, and distant layers. Use atmosphere and tonal separation to lead the eye to the playable area.', '16:9'),
  ] },
  { id: 'skins', name: '换装', description: '给角色换装', color: '6', presets: [
    preset('quick-reskin', '角色换装', 'The first reference is the original character. The second reference, when supplied, gives the replacement outfit. Replace only the clothes and gear. Match the original identity, pose, facial expression, silhouette scale, camera and lighting.', '3:4'),
  ] },
  { id: 'effects', name: '特效', description: '打击、爆炸、刀光和拖尾', color: '2', presets: effects },
] as const;

export type BoardTemplate = typeof boardTemplateCatalog[number];
export type BoardTemplateId = BoardTemplate['id'];
export const pixelLevelNames: Record<WhiteboardPixelLevel, string> = { coarse: '粗颗粒像素', classic: '经典像素', detailed: '细节像素' };

export function pixelLevelPrompt(level: WhiteboardPixelLevel) {
  const specs = { coarse: '32 px sprite, up to 8 colors, large clean clusters and one shade per material',
    classic: '64 px sprite, up to 16 colors, two to three stepped tones per material',
    detailed: '192 px sprite, up to 48 colors, hard-edged material shading and selective small details' };
  return `Draw native game pixel art on one consistent square-pixel grid (${specs[level]}). Use crisp stepped contours, a limited palette, deliberate clusters, and no antialiasing or smooth gradients. Keep the logical pixel size consistent throughout.`;
}

export function templateInstructions(preset: Preset) {
  if (!preset.grid) return preset.brief;
  const [columns, rows] = preset.grid;
  return `${preset.brief}\nOutput exactly ${columns * rows} evenly sized cells in a ${columns}-column by ${rows}-row grid, read left to right and top to bottom. Keep each subject inside its own cell with a consistent center, scale and baseline. Preserve the transparent margin. Return one transparent PNG without separators, borders, captions, or labels.`;
}

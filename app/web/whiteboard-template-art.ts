const artwork = import.meta.glob<string>('./whiteboard-template-assets/*.webp', { eager: true, query: '?url', import: 'default' });

export function templateCover(category: string) {
  const url = artwork[`./whiteboard-template-assets/${category}.webp`];
  if (!url) throw new Error('找不到素材模板参考图。');
  return url;
}

export async function templateExample(category: string) {
  const response = await fetch(templateCover(category), { credentials: 'same-origin', redirect: 'error' });
  if (!response.ok) throw new Error('无法读取素材模板参考图。');
  return response.blob();
}

import { useRef, useState } from 'react';
import { uiText } from './language.ts';
import type { ProjectHostEntry, HostAppearance } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';

const palette = ['#465f91', '#795890', '#40716c', '#9a5e42', '#675fa0', '#477293', '#905773'];
export const randomHostColor = () => palette[Math.floor(Math.random() * palette.length)];
export function HostLogo({ host }: { host?: ProjectHostEntry }) {
  const { color, image } = host?.appearance ?? {};
  const rgb = color ? [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) : undefined;
  const ink = rgb && rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 > 150 ? '#18212b' : '#ffffff';
  return <span className="host-logo" aria-hidden="true" style={color ? { backgroundColor: color, color: ink } : undefined}>
    {image ? <img src={image} alt="" /> : <Icon name={host?.host?.kind === 'local' ? 'monitor' : 'hosts'} />}
  </span>;
}

export function HostLogoEditor({ host, save }: { host: ProjectHostEntry; save(value: HostAppearance): void }) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const color = host.appearance?.color ?? '#555f70';
  async function upload(image: File) {
    setError(''); setBusy(true);
    try {
      if (image.size > 8 * 1024 * 1024) throw new Error();
      const bitmap = await createImageBitmap(image);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 64;
        const scale = 64 / Math.max(bitmap.width, bitmap.height);
        const width = bitmap.width * scale, height = bitmap.height * scale;
        canvas.getContext('2d')!.drawImage(bitmap, (64 - width) / 2, (64 - height) / 2, width, height);
        save({ color, image: canvas.toDataURL('image/png') });
      } finally { bitmap.close(); }
    } catch { setError(uiText('请选择小于 8 MiB 的有效图片。')); }
    finally { setBusy(false); }
  }
  return <section className="host-logo-editor">
    <HostLogo host={host} />
    <button disabled={busy} onClick={() => file.current?.click()}>{uiText('更换主机图标')}</button>
    <input ref={file} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
      const image = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (image) void upload(image);
    }} />
    <label>{uiText('背景颜色')} <input type="color" disabled={busy} value={color} onChange={e => save({ ...host.appearance, color: e.target.value })} /></label>
    {host.appearance?.image && <button disabled={busy} onClick={() => save({ color })}>{uiText('恢复默认图标')}</button>}
    {error && <small role="alert">{error}</small>}
  </section>;
}

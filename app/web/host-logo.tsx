import { useRef, useState } from 'react';
import { uiText } from './language.ts';
import type { ProjectHostEntry, HostAppearance } from './project-hosts.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

const presets = [
  ['灰色', '#555f70'], ['蓝色', '#465f91'], ['青色', '#377980'], ['绿色', '#487255'],
  ['橙色', '#9a5e42'], ['红色', '#984f54'], ['紫色', '#715a99'], ['粉色', '#905773'],
] as const;
export const randomHostColor = () => presets[Math.floor(Math.random() * presets.length)][1];
export function HostLogo({ host }: { host?: ProjectHostEntry }) {
  const { color, image } = host?.appearance ?? {};
  const rgb = color ? [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) : undefined;
  const ink = rgb && rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 > 150 ? '#18212b' : '#ffffff';
  return <span className="host-logo" aria-hidden="true" style={color ? { backgroundColor: color, color: ink } : undefined}>
    {image ? <img src={image} alt="" /> : <Icon name={host?.host?.kind === 'local' ? 'monitor' : 'hosts'} />}
  </span>;
}

export function HostLogoEditor({ host, save, label }: { host: ProjectHostEntry; save?(value: HostAppearance): void; label?: string }) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const title = uiText('更换主机图标') + ' · ' + (host.host?.kind === 'local' ? uiText('本机') : host.name);
  async function upload(image: File, close: () => void) {
    if (!save) return;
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
        save({ color: presets[0][1], image: canvas.toDataURL('image/png') });
        close();
      } finally { bitmap.close(); }
    } catch { setError(uiText('请选择小于 8 MiB 的有效图片。')); }
    finally { setBusy(false); }
  }
  return <div className="host-logo-picker">
    <ToolPopover title={title} tooltip={save ? title : uiText('请使用 Windows 客户端')} disabled={!save}
      triggerContent={<HostLogo host={host} />} label={label ?? ''} chevron={false} onOpen={() => setError('')} menuWidth={196}>
      {close => save && <>
        <div className="host-logo-presets" role="group" aria-label={uiText('预设图标')}>
          {presets.map(([name, color]) => <button key={color} type="button" title={uiText(name)} aria-label={uiText(name)}
            aria-pressed={!host.appearance?.image && host.appearance?.color === color} disabled={busy}
            onClick={() => { save({ color }); close(); }}>
            <HostLogo host={{ ...host, appearance: { color } }} />
          </button>)}
        </div>
        <button type="button" disabled={busy} onClick={() => file.current?.click()}>{uiText('上传自定义图标')}</button>
        <input ref={file} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
          const image = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (image) void upload(image, close);
        }} />
        {error && <small role="alert">{error}</small>}
      </>}
    </ToolPopover>
  </div>;
}

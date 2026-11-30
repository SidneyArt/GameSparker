import { useState } from 'react';
import { chromaKeyPresets, maxChromaKeyEdgeWidth, type ChromaKeyEdge, type ChromaKeyOptions } from './chroma-key.ts';
import { uiText } from './language.ts';
import './chroma-key-controls.css';

export function ChromaKeyControls({ value, disabled, change }: { value: ChromaKeyOptions; disabled?: boolean; change(next: ChromaKeyOptions): void }) {
  const [custom, setCustom] = useState(false);
  const preset = custom ? 'custom' : value.color === chromaKeyPresets.purple ? 'purple' : 'green';
  return <div className="chroma-key-controls">
    <label>{uiText('色键颜色')}<select value={preset} disabled={disabled} onChange={event => {
      const next = event.currentTarget.value as keyof typeof chromaKeyPresets | 'custom';
      setCustom(next === 'custom');
      if (next !== 'custom') change({ ...value, color: chromaKeyPresets[next] });
    }}>
      <option value="green">{uiText('绿底')}</option><option value="purple">{uiText('紫底')}</option><option value="custom">{uiText('自定义颜色')}</option>
    </select></label>
    {custom && <input type="color" value={value.color} title={uiText('自定义底色')} aria-label={uiText('自定义底色')}
      disabled={disabled} onChange={event => change({ ...value, color: event.currentTarget.value })} />}
    {([['tolerance', '容差', 60], ['feather', '边缘柔化', 40]] as const).map(([key, label, max]) =>
      <label className="chroma-key-range" key={key}>{uiText(label)}
        <input type="range" min="0" max={max} value={value[key]} disabled={disabled} aria-label={uiText(label)}
          onChange={event => change({ ...value, [key]: event.currentTarget.valueAsNumber })} />
        <output>{value[key]}%</output>
      </label>)}
  </div>;
}

const chromaKeyEdgeWidthHints = {
  inset: '将轮廓向内指定像素宽度的区域设为完全透明。',
  solid: '将轮廓向内指定像素宽度的区域替换为完全不透明的所选颜色。',
  neighbor: '从轮廓内侧取样，将邻近像素的颜色延伸到指定宽度的边缘。',
};

function EdgeWidthControl({ label, inputLabel, title, value, disabled, onChange }: {
  label: string; inputLabel: string; title: string; value: number; disabled: boolean; onChange(value: number): void;
}) {
  const [draft, setDraft] = useState<string>();
  function commit(next: number) {
    if (Number.isFinite(next)) onChange(Math.max(1, Math.min(maxChromaKeyEdgeWidth, Math.round(next))));
    setDraft(undefined);
  }
  return <div className="pixel-art-block" title={title}>
    <span>{label}</span>
    <input type="range" data-wheel-number="" aria-label={label} min={1} max={maxChromaKeyEdgeWidth} value={Math.min(value, maxChromaKeyEdgeWidth)}
      disabled={disabled} onChange={event => commit(event.currentTarget.valueAsNumber)} />
    <span className="pixel-art-block-value" data-wheel-number="">
      <input type="number" inputMode="numeric" aria-label={inputLabel} min={1} max={maxChromaKeyEdgeWidth} step={1}
        value={draft ?? value} disabled={disabled}
        onChange={event => {
          const input = event.currentTarget;
          setDraft(input.value);
          if (input.validity.valid && Number.isInteger(input.valueAsNumber)) onChange(input.valueAsNumber);
        }}
        onBlur={event => commit(event.currentTarget.valueAsNumber)}
        onKeyDown={event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit(event.currentTarget.valueAsNumber);
        }} />
      <span aria-hidden="true">px</span>
    </span>
  </div>;
}

export function ChromaKeyEdgeControls({ value, disabled, change }: {
  value: ChromaKeyEdge; disabled: boolean; change(next: ChromaKeyEdge): void;
}) {
  const inactive = disabled || !value.enabled;
  return <div className="chroma-key-controls chroma-key-edge-controls">
    <label className="pixel-art-toggle" title={uiText('处理色键去底后残留在轮廓上的底色。')}>
      <input type="checkbox" checked={value.enabled} disabled={disabled}
        onChange={event => change({ ...value, enabled: event.currentTarget.checked })} />
      {uiText('边缘净化')}
    </label>
    <select aria-label={uiText('边缘净化方式')} value={value.mode} disabled={inactive}
      onChange={event => change({ ...value, mode: event.currentTarget.value as ChromaKeyEdge['mode'] })}>
      <option value="auto">{uiText('自动修色')}</option>
      <option value="inset">{uiText('内缩去边')}</option>
      <option value="solid">{uiText('纯色收边')}</option>
      <option value="neighbor">{uiText('邻色收边')}</option>
    </select>
    {value.mode !== 'auto' && <EdgeWidthControl label={uiText('清边宽度')} inputLabel={uiText('清边宽度（像素）')}
      title={uiText(chromaKeyEdgeWidthHints[value.mode])}
      value={value.width} disabled={inactive}
      onChange={width => change({ ...value, width })} />}
    {value.mode === 'solid' && <label>{uiText('收边颜色')}
      <input type="color" value={value.color} disabled={inactive}
        onChange={event => change({ ...value, color: event.currentTarget.value })} />
    </label>}
  </div>;
}

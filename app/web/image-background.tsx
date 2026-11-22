import { uiText } from './language.ts';

const backgrounds = { checker: '棋盘', dark: '深色', light: '浅色', black: '纯黑', white: '纯白' } as const;
export type ImageBackground = keyof typeof backgrounds;

export function ImageBackgroundSelect({ value, onChange }: { value: ImageBackground; onChange(next: ImageBackground): void }) {
  return <label className="image-background-select">{uiText('背景')}
    <select aria-label={uiText('预览背景')} value={value} onChange={event => onChange(event.target.value as ImageBackground)}>
      {Object.entries(backgrounds).map(([key, label]) => <option value={key} key={key}>{uiText(label)}</option>)}
    </select>
  </label>;
}

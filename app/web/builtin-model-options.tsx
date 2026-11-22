import { uiText } from './language.ts';
import type { ReasoningLevel } from '../shared/contracts.ts';
import { allowedLevels, initialLevels, levelIssue, modelLevels, retryDefaults } from '../shared/builtin-models.ts';
import type { BuiltinModel, LevelMapping, ProviderApi, ProviderRetry } from '../shared/builtin-models.ts';
import { Icon } from './workspace-chrome.tsx';

export function RetryOptions({ value, onChange }: { value?: ProviderRetry; onChange(value?: ProviderRetry): void }) {
  function field(label: string, key: keyof typeof retryDefaults, min: number, max: number, step = 1) {
    return <label className="field">{label}<input type="number" min={min} max={max} step={step}
      placeholder={String(retryDefaults[key])} value={value?.[key] ?? ''}
      onChange={event => value && onChange({ ...value, [key]: event.target.value ? event.target.valueAsNumber : undefined })} /></label>;
  }
  return <>
    <label className="field">{uiText("重试策略")}<select aria-label={uiText("重试策略")} value={value?.mode ?? ''} onChange={event => {
      const mode = event.target.value;
      onChange(mode === 'normal' || mode === 'always' ? { ...value, mode } : undefined);
    }}>
      <option value="">{uiText("默认（仅临时错误）")}</option><option value="normal">{uiText("仅临时错误")}</option><option value="always">{uiText("持续重试")}</option>
    </select></label>
    {value && <div className="builtin-parameters builtin-retry-options">
      {value.mode === 'normal' && field('最多重试次数', 'maxRetries', 0, Number.MAX_SAFE_INTEGER)}
      {field('初始等待（毫秒）', 'initialDelayMs', 1, 2_147_483_647)}
      {field('最长等待（毫秒）', 'maxDelayMs', value.initialDelayMs ?? retryDefaults.initialDelayMs, 2_147_483_647)}
      {field('随机浮动比例', 'jitter', 0, 1, 0.01)}
    </div>}
  </>;
}

export function ModelOptions({ model, api, onChange }: {
  model: BuiltinModel; api: ProviderApi; onChange(changes: Partial<BuiltinModel>): void;
}) {
  const levels = modelLevels(model);
  const accepted = allowedLevels(api);
  const fixed = api === 'google-generative-ai';
  const input = model.input ?? ['text', 'image'];
  const issue = levelIssue(api, model);
  const nextLevel = accepted.find(level => !levels.some(row => row.level === level));
  function write(rows: LevelMapping[]) { onChange({ levels: rows }); }
  function defaultValue(level: ReasoningLevel) {
    return level === 'off' ? null : level;
  }
  function changeLevel(index: number, level: ReasoningLevel) {
    const from = levels[index];
    const value = !fixed && level !== 'off' && from.value && from.value !== defaultValue(from.level) ? from.value : defaultValue(level);
    write(levels.map((row, i) => i === index ? { level, value } : row));
  }
  const toggle = () => write(levels.length ? [] : initialLevels(api));
  return <div className="builtin-model-options">
    <div className="builtin-parameters">
      <label className="field">{uiText("上下文窗口")}<input required type="number" min={4096} max={2097152} step={1}
        value={Number.isFinite(model.context) ? model.context : ''} onChange={event => onChange({ context: event.target.valueAsNumber })} /></label>
      <label className="field">{uiText("最大输出 token 数")}<input type="number" min={1} max={model.context} step={1} placeholder={uiText("默认")}
        value={model.maxTokens ?? ''} onChange={event => onChange({ maxTokens: event.target.value ? event.target.valueAsNumber : undefined })} /></label>
    </div>
    <div className="builtin-input-types" role="group" aria-label={uiText("输入类型")}><small>{uiText("输入类型")}</small>
      {(['text', 'image'] as const).map(type => <label className="agent-setting-check" key={type}>
        <input type="checkbox" checked={input.includes(type)} disabled={input.length === 1 && input[0] === type}
          onChange={event => onChange({ input: event.target.checked ? [...input, type] : input.filter(item => item !== type) })} />
        {type === 'text' ? uiText("文本") : uiText("图片")}</label>)}
    </div>
    <div className="builtin-editor-head"><span className="builtin-field-title">{uiText("推理等级")}</span>
      <button type="button" className="host-provider-switch" role="switch" aria-label={uiText("推理等级")} aria-checked={Boolean(levels.length)}
        onClick={toggle}><span /></button></div>
    {levels.length > 0 && <>
      {issue && <div className="builtin-issue"><small className="error">{issue}</small>
        {fixed &&
          <button type="button" onClick={() => {
            const supported = levels.filter(row => accepted.includes(row.level)).map(row => ({ level: row.level, value: row.level }));
            write(supported.length ? supported : initialLevels(api));
          }}>{uiText("适配当前协议")}</button>}
      </div>}
      <div className="builtin-level-list">
        <div className="builtin-level-row builtin-level-labels" aria-hidden="true"><span>{uiText("档位")}</span><span>{uiText("API 参数值")}</span></div>
        {levels.map((row, index) => <div className="builtin-level-row" key={row.level}>
          <select aria-label={uiText("推理档位 ") + (index + 1)} value={row.level} onChange={event => changeLevel(index, event.target.value as ReasoningLevel)}>
            {!accepted.includes(row.level) && <option value={row.level} disabled>{row.level}</option>}
            {accepted.map(level => <option key={level} value={level} disabled={levels.some(other => other !== row && other.level === level)}>{level}</option>)}
          </select>
          <input aria-label={row.level + uiText(" API 参数值")} value={row.value ?? ''} readOnly={fixed}
            placeholder={row.level === 'off' ? uiText("关闭思考") : row.level} maxLength={100}
            required={row.level !== 'off'}
            onChange={event => write(levels.map((item, i) => i === index ? { ...item, value: event.target.value || null } : item))} />
          <button type="button" className="builtin-icon" title={uiText("移除档位")} aria-label={uiText("移除档位 ") + row.level}
            onClick={() => write(levels.filter((_, i) => i !== index))}><Icon name="trash" /></button>
        </div>)}
      </div>
      {nextLevel && <button type="button" className="builtin-add-model" onClick={() => write([...levels, { level: nextLevel, value: defaultValue(nextLevel) }])}>
        <Icon name="plus" />{uiText("添加档位")}</button>}
    </>}
  </div>;
}

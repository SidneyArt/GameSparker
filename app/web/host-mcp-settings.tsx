import { useEffect, useState } from 'react';
import type { HostMcpServer, HostMcpServerInput, HostMcpTransport } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { uiText } from './language.ts';
import { detectMcpBrand, McpServerLogo, type McpSoftwareBrand } from './mcp-server-logo.tsx';
import { Icon } from './workspace-chrome.tsx';

interface McpPreset {
  brand: McpSoftwareBrand;
  label: string;
  name: string;
  description: string;
  transport: HostMcpTransport;
  command?: string;
  args?: string[];
  url?: string;
}

const presets: readonly McpPreset[] = [
  {
    brand: 'godot',
    label: 'Godot',
    name: 'Godot MCP',
    description: '连接 Godot 编辑器场景树、节点属性、GDScript 与运行调试状态',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'godot-mcp'],
  },
  {
    brand: 'unity',
    label: 'Unity',
    name: 'Unity MCP',
    description: '桥接 Unity Editor 层级对象、Prefab、C# 脚本与 Play Mode 测试',
    transport: 'http',
    url: 'http://127.0.0.1:8080/mcp',
  },
  {
    brand: 'unreal',
    label: 'Unreal Engine',
    name: 'Unreal Engine MCP',
    description: '接入 Unreal 关卡 Actor、蓝图节点、材质资产与 PIE 试玩控制',
    transport: 'http',
    url: 'http://127.0.0.1:8090/mcp',
  },
  {
    brand: 'blender',
    label: 'Blender',
    name: 'Blender MCP',
    description: '直连 Blender 实时场景视口，执行网格建模、材质调整与导出',
    transport: 'stdio',
    command: 'uvx',
    args: ['blender-mcp'],
  },
  {
    brand: 'aseprite',
    label: 'Aseprite',
    name: 'Aseprite MCP',
    description: '联动 Aseprite 图层、调色板与像素动画帧批量处理',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'aseprite-mcp'],
  },
];

interface EditorState {
  id?: string;
  name: string;
  description: string;
  transport: HostMcpTransport;
  enabled: boolean;
  command: string;
  args: string;
  url: string;
  extra: string;
}

function emptyEditor(preset?: McpPreset): EditorState {
  if (!preset) {
    return { name: '', description: '', transport: 'stdio', enabled: true, command: '', args: '', url: '', extra: '' };
  }
  return {
    name: preset.name,
    description: preset.description,
    transport: preset.transport,
    enabled: true,
    command: preset.command ?? '',
    args: (preset.args ?? []).join(' '),
    url: preset.url ?? '',
    extra: '',
  };
}

function editorFromServer(server: HostMcpServer): EditorState {
  const map = server.transport === 'http' ? server.headers : server.env;
  const separator = server.transport === 'http' ? ': ' : '=';
  return {
    id: server.id,
    name: server.name,
    description: server.description ?? '',
    transport: server.transport,
    enabled: server.enabled,
    command: server.command ?? '',
    args: (server.args ?? []).join(' '),
    url: server.url ?? '',
    extra: map ? Object.entries(map).map(([k, v]) => `${k}${separator}${v}`).join('\n') : '',
  };
}

function parseKeyValueLines(raw: string, transport: HostMcpTransport) {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const index = transport === 'http' ? trimmed.indexOf(':') : trimmed.indexOf('=');
    if (index <= 0) throw new Error(transport === 'http' ? '请求头格式需为 Header: Value（每行一条）。' : '环境变量格式需为 KEY=VALUE（每行一条）。');
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (!key) throw new Error(transport === 'http' ? '请求头名称不能为空。' : '环境变量名不能为空。');
    result[key] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

function formatEndpoint(server: HostMcpServer) {
  if (server.transport === 'http') return server.url ?? '';
  return [server.command, ...(server.args ?? [])].filter(Boolean).join(' ');
}

export function HostMcpSettings({ hostId, onChanged }: { hostId: string; onChanged(): void }) {
  const endpoint = `/hosts/${encodeURIComponent(hostId)}/agent-settings/mcp`;
  const [items, setItems] = useState<HostMcpServer[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [confirm, setConfirm] = useState<string>();
  const [editor, setEditor] = useState<EditorState>();
  const locked = busy || loading;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void api<HostMcpServer[]>(endpoint, { signal: controller.signal }).then(setItems)
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, refresh]);

  async function mutate(method: 'POST' | 'PUT' | 'DELETE', payload: unknown, closeEditor = false) {
    if (locked) return;
    setBusy(true);
    setError('');
    try {
      setItems(await api<HostMcpServer[]>(endpoint, json(method, payload)));
      if (closeEditor) setEditor(undefined);
      setConfirm(undefined);
      onChanged();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  function submit() {
    if (!editor || locked) return;
    try {
      const pairs = parseKeyValueLines(editor.extra, editor.transport);
      const payload: HostMcpServerInput = {
        ...(editor.id ? { id: editor.id } : {}),
        name: editor.name.trim(),
        ...(editor.description.trim() ? { description: editor.description.trim() } : {}),
        transport: editor.transport,
        enabled: editor.enabled,
        ...(editor.transport === 'stdio' ? {
          command: editor.command.trim(),
          args: editor.args.trim() ? editor.args.trim().split(/\s+/) : [],
          ...(pairs ? { env: pairs } : {}),
        } : {
          url: editor.url.trim(),
          ...(pairs ? { headers: pairs } : {}),
        }),
      };
      void mutate(editor.id ? 'PUT' : 'POST', payload, true);
    } catch (cause) { setError(describeError(cause)); }
  }

  return <div className="host-skill-settings host-mcp-settings" aria-busy={loading}>
    <p className="host-mcp-intro">
      {uiText('通过标准 MCP（Stdio / Streamable HTTP）将此主机上的 Agent 连接到 Godot、Unity、Unreal Engine、Blender 等外部游戏引擎与创作软件。')}
    </p>
    <div className="host-skill-toolbar">
      <div className="host-skill-actions">
        <button type="button" disabled={locked} onClick={() => { setError(''); setEditor(emptyEditor()); }}>
          <Icon name="plus" />{uiText('添加 MCP 服务')}
        </button>
        {presets.map(preset => (
          <button key={preset.label} type="button" className="host-mcp-preset" disabled={locked}
            onClick={() => { setError(''); setEditor(emptyEditor(preset)); }}>
            <McpServerLogo brand={preset.brand} size="chip" />{preset.label}
          </button>
        ))}
      </div>
      <button type="button" className="plain-icon" disabled={locked} aria-label={uiText('刷新 MCP 列表')} title={uiText('刷新 MCP 列表')}
        onClick={() => setRefresh(value => value + 1)}><Icon name="refresh" /></button>
    </div>

    {editor && <form className="host-mcp-editor" onSubmit={event => { event.preventDefault(); submit(); }}>
      <div className="host-mcp-editor-grid">
        <label className="field">{uiText('服务名称')}
          <input autoFocus required maxLength={80} disabled={locked} value={editor.name}
            placeholder={uiText('例如 Godot MCP')} onChange={e => setEditor({ ...editor, name: e.target.value })} />
        </label>
        <label className="field">{uiText('传输方式')}
          <select disabled={locked} value={editor.transport}
            onChange={e => setEditor({ ...editor, transport: e.target.value === 'http' ? 'http' : 'stdio', extra: '' })}>
            <option value="stdio">{uiText('Stdio 本地命令')}</option>
            <option value="http">{uiText('Streamable HTTP')}</option>
          </select>
        </label>
      </div>
      <label className="field">{uiText('用途说明（可选）')}
        <input maxLength={240} disabled={locked} value={editor.description}
          placeholder={uiText('说明连接的引擎、编辑器或工具能力')}
          onChange={e => setEditor({ ...editor, description: e.target.value })} />
      </label>
      {editor.transport === 'stdio' ? <>
        <div className="host-mcp-editor-grid">
          <label className="field">{uiText('启动命令')}
            <input required maxLength={1000} disabled={locked} spellCheck={false} value={editor.command}
              placeholder="npx / uvx / python" onChange={e => setEditor({ ...editor, command: e.target.value })} />
          </label>
          <label className="field">{uiText('命令参数（空格分隔）')}
            <input maxLength={1000} disabled={locked} spellCheck={false} value={editor.args}
              placeholder="-y godot-mcp" onChange={e => setEditor({ ...editor, args: e.target.value })} />
          </label>
        </div>
        <label className="field">{uiText('环境变量（可选，每行 KEY=VALUE）')}
          <textarea rows={2} disabled={locked} spellCheck={false} value={editor.extra}
            placeholder="GODOT_PATH=/path/to/godot" onChange={e => setEditor({ ...editor, extra: e.target.value })} />
        </label>
      </> : <>
        <label className="field">{uiText('MCP 服务地址')}
          <input required maxLength={1000} disabled={locked} spellCheck={false} value={editor.url}
            placeholder="http://127.0.0.1:8080/mcp" onChange={e => setEditor({ ...editor, url: e.target.value })} />
        </label>
        <label className="field">{uiText('请求头（可选，每行 Header: Value）')}
          <textarea rows={2} disabled={locked} spellCheck={false} value={editor.extra}
            placeholder="Authorization: Bearer ..." onChange={e => setEditor({ ...editor, extra: e.target.value })} />
        </label>
      </>}
      <footer className="host-manager-actions">
        <button type="button" disabled={locked} onClick={() => setEditor(undefined)}>{uiText('取消')}</button>
        <button className="primary" disabled={locked || !editor.name.trim() || (editor.transport === 'stdio' ? !editor.command.trim() : !editor.url.trim())}>
          {busy ? uiText('正在保存…') : uiText('保存 MCP 服务')}
        </button>
      </footer>
    </form>}

    {error && <p className="error" role="alert">{uiText(error)}</p>}
    {loading ? <p className="muted" role="status">{uiText('正在读取主机 MCP 配置…')}</p> : !items.length && !error && !editor ?
      <p className="muted" role="status">{uiText('这台主机尚未配置外部 MCP 服务，可点击上方按钮或快捷模板添加。')}</p> : null}

    {items.length > 0 && <ul className="host-skill-list">
      {items.map(server => <li className="host-skill-row host-mcp-row" key={server.id}>
        <McpServerLogo brand={detectMcpBrand(server)} />
        <div className="host-skill-detail">
          <div>
            <strong>{server.name}</strong>
            <span className="host-mcp-badge">{server.transport === 'http' ? 'HTTP' : 'Stdio'}</span>
            <small className="host-mcp-state" data-enabled={server.enabled}>
              <i aria-hidden="true" />{uiText(server.enabled ? '已启用' : '已停用')}
            </small>
          </div>
          {server.description && <p>{server.description}</p>}
          <code className="host-mcp-endpoint" title={formatEndpoint(server)}>{formatEndpoint(server)}</code>
        </div>
        <div className="host-skill-actions">
          {confirm === server.id ? <>
            <button type="button" disabled={locked} className="danger" onClick={() => void mutate('DELETE', { id: server.id })}>{uiText('确认删除')}</button>
            <button type="button" disabled={locked} onClick={() => setConfirm(undefined)}>{uiText('取消')}</button>
          </> : <>
            <button type="button" disabled={locked} onClick={() => void mutate('PUT', { id: server.id, enabled: !server.enabled })}>
              {uiText(server.enabled ? '停用' : '启用')}
            </button>
            <button type="button" disabled={locked} onClick={() => { setError(''); setEditor(editorFromServer(server)); }}>
              {uiText('编辑')}
            </button>
            <button type="button" disabled={locked} onClick={() => setConfirm(server.id)}>{uiText('删除')}</button>
          </>}
        </div>
      </li>)}
    </ul>}
  </div>;
}

import { uiText } from './language.ts';
import { useEffect, useRef, useState } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { describeError } from './api.ts';
import type { DesktopTerminal, TerminalLocation, Theme } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import '@xterm/xterm/css/xterm.css';
import './terminal-pane.css';

const palettes: Record<Theme, ITheme> = {
  dark: { background: '#1f2022', foreground: '#dce0e7', cursor: '#b6c8df', cursorAccent: '#1f2022', selectionBackground: '#35465c',
    black: '#181a1c', red: '#ee918c', green: '#a8ce9b', yellow: '#ddc085', blue: '#91b6e8', magenta: '#c5a6d9', cyan: '#8ccaca', white: '#e6e7e9', brightBlack: '#9aa4b1' },
  light: { background: '#f8f9fb', foreground: '#252b34', cursor: '#3b506d', cursorAccent: '#f8f9fb', selectionBackground: '#cdddf2',
    black: '#333943', red: '#a3312d', green: '#39753e', yellow: '#805618', blue: '#2c5c99', magenta: '#764399', cyan: '#23666c', white: '#666c78',
    brightBlack: '#606b77', brightRed: '#a3312d', brightGreen: '#39753e', brightYellow: '#805618', brightBlue: '#2c5c99',
    brightMagenta: '#764399', brightCyan: '#23666c', brightWhite: '#343943' },
};

export function TerminalPane({ id, bridge, startup, focused, theme }: {
  id: string; bridge: DesktopTerminal; startup: Promise<TerminalLocation>; focused: boolean; theme: Theme;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const [location, setLocation] = useState<TerminalLocation>();
  const [exit, setExit] = useState<number>();
  const [error, setError] = useState('');
  const running = Boolean(location) && exit === undefined && !error;

  useEffect(() => {
    const node = surface.current!;
    const term = new Terminal({
      fontFamily: 'Cascadia Mono, Consolas, monospace', fontSize: 13, lineHeight: 1.15,
      allowProposedApi: false, disableStdin: true, scrollback: 5000, cursorBlink: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(node);
    terminal.current = term;
    const adjust = () => { if (node.clientWidth > 24 && node.clientHeight > 24) fit.fit(); };
    const observer = new ResizeObserver(adjust);
    observer.observe(node);
    let disposed = false;
    let ready = false;
    const resize = term.onResize(({ cols, rows }) => {
      if (ready) void bridge.resize(id, cols, rows).catch(() => {});
    });
    const input = term.onData(data => { void bridge.input(id, data).catch(() => {}); });
    const unsubscribe = bridge.subscribe(event => {
      if (event.id !== id) return;
      if (event.type === 'data') {
        term.write(event.data, () => { if (!disposed) void bridge.ack(id).catch(() => {}); });
      } else {
        ready = false;
        term.options.disableStdin = true;
        if (event.type === 'exit') setExit(event.code);
        else setError(event.message);
      }
    });
    void startup.then(async result => {
      if (disposed) return;
      adjust();
      await bridge.resize(id, term.cols, term.rows);
      if (disposed) return;
      ready = true;
      term.options.disableStdin = false;
      setLocation(result);
      await bridge.listen(id);
    }).catch(cause => {
      if (!disposed) { term.options.disableStdin = true; setError(describeError(cause)); }
    });
    return () => {
      disposed = true;
      terminal.current = null;
      observer.disconnect();
      unsubscribe();
      resize.dispose(); input.dispose(); term.dispose();
    };
  }, [id, bridge, startup]);

  useEffect(() => { if (terminal.current) terminal.current.options.theme = palettes[theme]; }, [theme]);
  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    if (focused && running) term.focus();
    else if (term.textarea === document.activeElement && !focused) term.blur();
  }, [focused, running]);

  return <div className="terminal-pane" onFocusCapture={() => void bridge.focus(id, true).catch(() => {})} onBlurCapture={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) void bridge.focus(id, false).catch(() => {});
  }}>
    <header><Icon name="terminal" />
      {location ? <><strong>{location.label}</strong><span className="truncate" title={location.directory}>{location.directory}</span></> : uiText("终端")}
      <output aria-live="polite">{exit !== undefined ? uiText("已退出 ({0})", exit) : !location && !error ? uiText("正在启动…") : ''}</output>
    </header>
    {error && <p role="alert" className="error">{uiText(error)}</p>}
    <div className="terminal-surface" ref={surface} />
  </div>;
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, ProjectConnectionStatus } from '../shared/contracts.ts';
import { api, describeError } from './api.ts';
import { desktop } from './desktop.ts';
import { initialConnection, monitorProjectConnection } from './project-connection.ts';
import type { ConnectionReading, ConnectionSnapshot } from './project-connection.ts';

export function useProjectConnection(project?: Project) {
  const id = project?.id;
  const localDirectory = project?.location?.host.kind === 'local' ? project.location.directory : undefined;
  const destination = project?.location?.host.kind === 'ssh' ? project.location.host.destination : undefined;
  const selection = useMemo(() => ({ id }), [id, destination, project?.location?.directory, project?.role]);
  const [value, setValue] = useState<{ selection: typeof selection; snapshot: ConnectionSnapshot }>();
  const active = useRef<ReturnType<typeof monitorProjectConnection>>(undefined);
  const retry = useCallback(() => active.current?.retry(), []);

  useEffect(() => {
    const projectId = selection.id;
    if (!projectId) return;
    const projectPath = '/projects/' + projectId + '/connection';
    const probe = async (signal: AbortSignal): Promise<ConnectionReading> => {
      const status = await api<ProjectConnectionStatus>(projectPath, { signal, cache: 'no-store' });
      if (status.state !== 'connected') return status;
      // The packaged example has a desktop location over a service-managed starter project.
      if (status.source !== 'desktop' && !localDirectory) return status;
      const bridge = desktop?.projectDirectories;
      if (!bridge) return { state: 'directory-unavailable', detail: '请在绑定此目录的桌面客户端打开本机工程。' };
      if (!bridge.probeLocal) return { state: 'directory-unavailable', detail: '请更新桌面客户端以连接本机工程目录。' };
      try {
        const bound = await bridge.probeLocal(projectId);
        if (bound && (!localDirectory || bound === localDirectory)) return { state: 'connected' };
        return { state: 'directory-unavailable', needsLocalBinding: true, detail: '请在这台设备上选择工程目录。' };
      } catch (cause) { return { state: 'directory-unavailable', detail: describeError(cause) }; }
    };
    const monitor = monitorProjectConnection(probe, snapshot => setValue({ selection, snapshot }));
    active.current = monitor;
    const visible = () => { if (document.visibilityState === 'visible') monitor.retry(); };
    window.addEventListener('online', monitor.retry);
    window.addEventListener('offline', monitor.offline);
    window.addEventListener('focus', monitor.retry);
    document.addEventListener('visibilitychange', visible);
    return () => {
      monitor.stop();
      active.current = undefined;
      window.removeEventListener('online', monitor.retry);
      window.removeEventListener('offline', monitor.offline);
      window.removeEventListener('focus', monitor.retry);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [selection, localDirectory]);
  return { ...(value?.selection === selection ? value.snapshot : initialConnection), retry };
}

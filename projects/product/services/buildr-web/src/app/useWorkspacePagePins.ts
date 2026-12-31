import { useCallback, useEffect, useMemo, useRef } from 'react';
import { App } from 'antd';
import { api } from '../api';
import { LocalSessionAdapter } from '../api/LocalSessionAdapter';
import type { WorkbenchPagePin, WorkbenchPagePinsResponse, WorkbenchPagePinsWriteRequest } from '../../build/generated/workbench-dto';
import { pinnedTabsStorageKey } from './workspace-pages';

const session = new LocalSessionAdapter();
// A workspace remount in this window observes writes still draining from the previous mount.
const writing = new Map<string, Promise<void>>();
const sameItems = (a: WorkbenchPagePin[], b: WorkbenchPagePin[]) =>
  a.length === b.length && a.every(({ route, open, title }, index) => (
    route === b[index].route && open === b[index].open
      && (title ?? route.split('/').at(-1)) === (b[index].title ?? route.split('/').at(-1))
  ));

export function useWorkspacePagePins(
  workspaceId: string,
  legacy: WorkbenchPagePin[],
  restore: (items: WorkbenchPagePin[], ready: boolean, keepActiveLocally?: boolean) => void,
) {
  const { message } = App.useApp();
  const endpoint = '/api/v1/workspaces/' + encodeURIComponent(workspaceId) + '/workbench/page-pins';
  const client = useMemo(() => ({
    read: (signal?: AbortSignal) => api(endpoint, { headers: session.writeHeaders(), signal }) as Promise<WorkbenchPagePinsResponse>,
    write: (input: WorkbenchPagePinsWriteRequest) => {
      const body = JSON.stringify(input);
      return api(endpoint, {
        method: 'PUT', body, keepalive: new TextEncoder().encode(body).length <= 64 * 1024,
      }) as Promise<WorkbenchPagePinsResponse>;
    },
  }), [endpoint]);
  const confirmed = useRef<WorkbenchPagePinsResponse | null>(null);
  const desired = useRef<WorkbenchPagePin[] | null>(null);
  const mounted = useRef(false);
  const actions = useRef({ message, restore });
  actions.current = { message, restore };

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void (async () => {
      try {
        await writing.get(workspaceId);
        let observed = await client.read(controller.signal);
        if (controller.signal.aborted) return;
        if (!observed.revision && legacy.length) {
          try {
            observed = await client.write({ expectedRevision: null, items: legacy });
          } catch {
            observed = await client.read(controller.signal);
            if (!observed.revision) throw new Error('旧页面固定偏好暂时无法导入。');
          }
        }
        if (controller.signal.aborted) return;
        if (observed.revision) {
          try { localStorage.removeItem(pinnedTabsStorageKey(workspaceId)); } catch { /* Storage is optional. */ }
        }
        confirmed.current = observed;
        actions.current.restore(observed.items, true);
      } catch (error) {
        if (!controller.signal.aborted) {
          void actions.current.message.error(error instanceof Error ? error.message : '无法读取页面固定偏好');
        }
      }
    })();
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [client, legacy, workspaceId]);

  return useCallback((items: WorkbenchPagePin[]) => {
    const observed = confirmed.current;
    if (!observed) return;
    desired.current = items;
    if (writing.has(workspaceId) || sameItems(observed.items, items)) return;
    const dismissSaving = actions.current.message.loading('正在保存固定标签…', 0);
    const drain = async () => {
      try {
        while (confirmed.current && desired.current && !sameItems(confirmed.current.items, desired.current)) {
          confirmed.current = await client.write({ expectedRevision: confirmed.current.revision, items: desired.current });
        }
      } catch (error) {
        // The result may already have committed. Observe it without replaying a stale snapshot.
        const actual = await client.read().catch(() => null);
        desired.current = null;
        confirmed.current = actual;
        if (mounted.current) {
          actions.current.restore((actual ?? observed).items, Boolean(actual), true);
          void actions.current.message.error(error instanceof Error ? error.message : '无法保存页面固定偏好');
        }
      }
    };
    const operation = drain().finally(() => {
      writing.delete(workspaceId);
      dismissSaving();
    });
    writing.set(workspaceId, operation);
  }, [client, workspaceId]);
}

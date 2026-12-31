import type {Location} from 'react-router-dom';

export const modules = ['development', 'explorer', 'source-control'] as const;
export type WorkModule = typeof modules[number];
export type AreaView = 'assistant' | 'module' | 'launcher';

/** Only the committed router location can select an engineering page. */
export function moduleForPath(workspaceId: string | null, pathname: string): WorkModule {
  if (workspaceId) {
    for (const id of ['explorer', 'source-control'] as const) {
      if (pathname === `/workspaces/${workspaceId}/code/${id}`) return id;
    }
  }
  return 'development';
}

export function moduleDestination(workspaceId: string | null, id: WorkModule, last?: Location) {
  if (!workspaceId) return id === 'development' ? {pathname: '/', search: '?catalog=1'} : null;
  const base = `/workspaces/${workspaceId}/`;
  if (last?.pathname.startsWith(base) && moduleForPath(workspaceId, last.pathname) === id) return last;
  return {pathname: base + (id === 'development' ? 'tasks' : `code/${id}`)};
}

export function restoredTabs(value: unknown, workspaceId: string | null, current: WorkModule, view: AreaView) {
  const tabs = new Set<WorkModule>();
  if (Array.isArray(value)) for (const id of value) {
    if (modules.includes(id) && (workspaceId || id === 'development')) tabs.add(id);
  }
  if (view === 'module') tabs.add(current);
  return [...tabs];
}

export function canUseFiles(workspaceId: string | null, conversationScope: string | undefined, agent: boolean) {
  // Beside a conversation, never imply that the files of another workspace are its files.
  return !!workspaceId && (!agent || !conversationScope || conversationScope === workspaceId);
}

export function adjacentModule(tabs: WorkModule[], id: WorkModule, allowed: (id: WorkModule) => boolean) {
  const index = tabs.indexOf(id);
  return tabs.slice(index + 1).find(allowed) ?? tabs.slice(0, index).reverse().find(allowed);
}

// Never send a pasted address (possibly including private query parameters) to file search.
export function launcherAddress(value: string) {
  const input = value.trim();
  if (!/^[a-z][\w+.-]*:/i.test(input)) return undefined;
  if (!/^https?:\/\/[^/\s]/i.test(input)) return null;
  try {
    const url = new URL(input);
    return url.username || url.password ? null : url.href;
  } catch { return null; }
}

export const DEFAULT_HISTORY_GROUP = '@default';
export const HISTORY_GROUP_LIMIT = 5;
export const HISTORY_GROUP_BATCH = 10;

// Apply the host's ordinary-list exclusion before counting and paging, not just when rendering rows.
export function excludeAssistantFromHistory(hasSurface: boolean, query: string, hidden: boolean, agent?: string, model?: string): boolean {
  return hasSurface && !query.trim() && !hidden && !agent && !model;
}

type Reader = Pick<Storage, 'getItem'>;
type Writer = Pick<Storage, 'setItem'>;
const preferenceListeners = new Set<(order: string[]) => void>();
const collapsedListeners = new Set<(collapsed: string[]) => void>();

const profileName = () => typeof document === 'undefined' ? 'local' : document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content') || 'local';
const storageKey = (profile: string) => `buildr.agent-conversation.history-groups:${encodeURIComponent(profile || 'local')}`;
const collapsedStorageKey = (profile: string) => `buildr.agent-conversation.history-groups-collapsed:${encodeURIComponent(profile || 'local')}`;
const browserStorage = () => { try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; } };
const sanitizeCollapsedIds = (ids: Iterable<unknown>): string[] => [...new Set(
  [...ids].filter((id): id is string => typeof id === 'string' && Boolean(id.trim())).map(id => id.trim()),
)];

/** 默认空间固定最后；其余组按已保存偏好在前，未保存过的组按稳定身份次序。 */
export function historyGroupOrder(workspaceIds: string[], preferred: string[] = []): string[] {
  const present = [...new Set(workspaceIds)];
  const ordered = [...new Set(preferred)].filter(id => id !== DEFAULT_HISTORY_GROUP && present.includes(id));
  const rest = present.filter(id => id !== DEFAULT_HISTORY_GROUP && !ordered.includes(id)).sort();
  return [...ordered, ...rest, ...(present.includes(DEFAULT_HISTORY_GROUP) ? [DEFAULT_HISTORY_GROUP] : [])];
}

/** 整组移动：插入到目标组之前，`end` 表示移到最后（仍在默认组之前）。 */
export function moveHistoryGroup(workspaceIds: string[], moved: string, target: string | 'end'): string[] {
  const pinned = workspaceIds.includes(DEFAULT_HISTORY_GROUP) ? [DEFAULT_HISTORY_GROUP] : [];
  const groups = workspaceIds.filter(id => id !== DEFAULT_HISTORY_GROUP);
  if (moved === DEFAULT_HISTORY_GROUP || target === moved || !groups.includes(moved)) return [...groups, ...pinned];
  const rest = groups.filter(id => id !== moved);
  const index = target === 'end' ? rest.length : rest.indexOf(target);
  if (index < 0) return [...groups, ...pinned];
  return [...rest.slice(0, index), moved, ...rest.slice(index), ...pinned];
}

export function readHistoryGroupPreference(storage: Reader | undefined = browserStorage(), profile = profileName()): string[] {
  try {
    const raw = storage?.getItem(storageKey(profile)); if (!raw) return [];
    const parsed: unknown = JSON.parse(raw); if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()) && id.trim() !== DEFAULT_HISTORY_GROUP).map(id => id.trim()))];
  } catch { return []; }
}

export function writeHistoryGroupPreference(order: string[], storage: Writer | undefined = browserStorage(), profile = profileName()): boolean {
  let saved = false;
  try { storage?.setItem(storageKey(profile), JSON.stringify(order.filter(id => id !== DEFAULT_HISTORY_GROUP))); saved = Boolean(storage); } catch { /* Keep this page in sync even when persistence fails. */ }
  if (profile === profileName()) for (const listener of preferenceListeners) listener([...order]);
  return saved;
}

/** 同页写入与同配置跨页签变更共享订阅，卸载时释放监听。 */
export function subscribeHistoryGroupPreference(listener: (order: string[]) => void): () => void {
  preferenceListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if ((event.key === null || event.key === storageKey(profileName())) && event.storageArea === browserStorage()) listener(readHistoryGroupPreference());
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    preferenceListeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/** 各项目分组（含默认组）独立的折叠偏好，按网页配置隔离存储。 */
export function readCollapsedHistoryGroups(storage: Reader | undefined = browserStorage(), profile = profileName()): string[] {
  try {
    const raw = storage?.getItem(collapsedStorageKey(profile)); if (!raw) return [];
    const parsed: unknown = JSON.parse(raw); if (!Array.isArray(parsed)) return [];
    return sanitizeCollapsedIds(parsed);
  } catch { return []; }
}

export function writeCollapsedHistoryGroups(collapsed: Iterable<string>, storage: Writer | undefined = browserStorage(), profile = profileName()): boolean {
  const next = sanitizeCollapsedIds(collapsed);
  let saved = false;
  try { storage?.setItem(collapsedStorageKey(profile), JSON.stringify(next)); saved = Boolean(storage); } catch { /* Keep this page in sync even when persistence fails. */ }
  if (profile === profileName()) for (const listener of collapsedListeners) listener([...next]);
  return saved;
}

/** 切换单个项目分组的折叠状态，仅影响目标分组并保留其余已保存状态。 */
export function setHistoryGroupCollapsed(
  workspaceId: string,
  collapsed: boolean,
  storage: (Reader & Writer) | undefined = browserStorage(),
  profile = profileName(),
): string[] {
  const id = workspaceId.trim();
  const next = new Set(readCollapsedHistoryGroups(storage, profile));
  if (id) {
    if (collapsed) next.add(id);
    else next.delete(id);
  }
  const list = [...next];
  writeCollapsedHistoryGroups(list, storage, profile);
  return list;
}

/** 同页切换与同配置跨页签变更共享订阅，卸载时释放监听。 */
export function subscribeCollapsedHistoryGroups(listener: (collapsed: string[]) => void): () => void {
  collapsedListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if ((event.key === null || event.key === collapsedStorageKey(profileName())) && event.storageArea === browserStorage()) listener(readCollapsedHistoryGroups());
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    collapsedListeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type WorkbenchWorkspaceEntry = {
  status: string;
  workspace?: { id: string; name: string };
};

/** Normalize the development workbench URL workspace filter (`all`, `unassigned`, or lowercased UUID). */
export function normalizeWorkbenchWorkspaceFilter(raw: string | null | undefined): string {
  if (!raw || raw === 'all') return 'all';
  if (raw === 'unassigned') return 'unassigned';
  return UUID_PATTERN.test(raw) ? raw.toLowerCase() : 'all';
}

/** Update `workspace` in URL search parameters on `/development-workbench`, preserving active filters and embed state. */
export function buildWorkbenchWorkspaceSearch(currentSearch: string, nextWorkspace: string): string {
  const next = new URLSearchParams(currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch);
  next.delete('focus');
  next.delete('locate');
  const normalized = normalizeWorkbenchWorkspaceFilter(nextWorkspace);
  if (!normalized || normalized === 'all') next.delete('workspace');
  else next.set('workspace', normalized);
  const serialized = next.toString();
  return serialized ? `?${serialized}` : '';
}

/** Resolve the topbar switcher display label for the current workbench workspace filter. */
export function resolveWorkbenchWorkspaceLabel(
  filter: string,
  entries: ReadonlyArray<WorkbenchWorkspaceEntry>,
  registryLoaded: boolean,
): string {
  const normalized = normalizeWorkbenchWorkspaceFilter(filter);
  if (normalized === 'all') return '全部工作空间';
  if (normalized === 'unassigned') return '未关联';
  const matched = entries.find(
    entry => entry.status !== 'identity_conflict' && entry.workspace?.id && entry.workspace.id.toLowerCase() === normalized,
  );
  if (matched?.workspace) return matched.workspace.name || matched.workspace.id;
  if (!registryLoaded) return '正在读取…';
  return normalized.slice(0, 8);
}

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Normalize the development workbench URL workspace filter (`all`, `unassigned`, or lowercased UUID). */
export function normalizeWorkbenchWorkspaceFilter(raw: string | null | undefined): string {
  if (!raw || raw === 'all') return 'all';
  if (raw === 'unassigned') return 'unassigned';
  return UUID_PATTERN.test(raw) ? raw.toLowerCase() : 'all';
}

const TAB_FILTERS_KEY = 'buildr.development-workbench.filters';

export function readWorkbenchTabFilters(): string {
  try {
    const stored = new URLSearchParams(sessionStorage.getItem(TAB_FILTERS_KEY) ?? '');
    const params = new URLSearchParams();
    for (const [key, defaultValue] of [['workspace', 'all'], ['status', 'live'], ['q', '']]) {
      const value = stored.get(key);
      if (key === 'status' && value === 'open') continue; // legacy default
      if (value && value !== defaultValue) params.set(key, value);
    }
    return params.size ? '?' + params.toString() : '';
  } catch {
    return '';
  }
}

export function rememberWorkbenchTabFilters(filters: { workspace: string; status: string; q: string }) {
  try { sessionStorage.setItem(TAB_FILTERS_KEY, new URLSearchParams(filters).toString()); }
  catch { /* The visible URL still carries the current filters. */ }
}

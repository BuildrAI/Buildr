export type ShellPage = 'plans' | 'models' | 'workspaces' | 'workspaces-add';

type StoredShellPage = {
  page: ShellPage;
  pathname: string;
  search: string;
  hash: string;
};

function profile() {
  return typeof document === 'undefined'
    ? 'local'
    : document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content') || 'local';
}

function key() {
  return `buildr.shell-page:${profile()}`;
}

/**
 * Tab-scoped sessionStorage persistence for top-level shell pages (Plans / Models / Workspaces).
 * Unlike reload-view (which requires navigation.type === 'reload' and history.state.key),
 * this also survives Electron desktop reconnects (loadURL) and hard reloads while never leaking
 * across new tabs or unrelated routes.
 */
export function readShellPage(): ShellPage | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(key()) || 'null') as Partial<StoredShellPage> | null;
    if (!raw || typeof raw !== 'object') return null;
    if (raw.page !== 'plans' && raw.page !== 'models' && raw.page !== 'workspaces' && raw.page !== 'workspaces-add') return null;
    if (raw.pathname !== window.location.pathname || (raw.search ?? '') !== window.location.search || (raw.hash ?? '') !== window.location.hash) {
      return null;
    }
    return raw.page;
  } catch {
    return null;
  }
}

export function writeShellPage(page: ShellPage | null): void {
  try {
    if (!page) {
      sessionStorage.removeItem(key());
      return;
    }
    const payload: StoredShellPage = {
      page,
      pathname: window.location.pathname,
      search: window.location.search,
      hash: window.location.hash,
    };
    sessionStorage.setItem(key(), JSON.stringify(payload));
  } catch {
    /* Optional storage: never block navigation. */
  }
}

export function clearShellPageIf(expected: ShellPage | readonly ShellPage[]): void {
  const current = readShellPage();
  if (!current) return;
  const targets = Array.isArray(expected) ? expected : [expected];
  if (targets.includes(current)) writeShellPage(null);
}

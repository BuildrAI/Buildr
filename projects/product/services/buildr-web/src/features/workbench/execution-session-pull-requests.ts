type SessionTarget = { sessionId: string; deviceId?: string };
export type WorkSession = SessionTarget & { label: string; customLabel?: true };
export type WorkSessionPlacement = SessionTarget & { title?: string; available: boolean; workspaceName: string | null };
export type SessionChange = {
  addExecutionSession: SessionTarget & { label?: string; customLabel?: boolean };
} | { removeExecutionSession: SessionTarget };

export function executionSessionLabel(session: WorkSession, placement?: WorkSessionPlacement): string {
  if (!session.customLabel && placement?.available === true && executionSessionKey(placement) === executionSessionKey(session)
    && typeof placement.title === 'string') {
    const title = placement.title.trim();
    if (title) return title;
  }
  return session.label;
}

// Parse the two Cindy task-link schemes. Never drop an invalid device and fall back to local.
export function parseCindyTaskLink(value: string): SessionTarget | null {
  const match = /^(?:cindy|xdt-maker):\/\/session\/([^/?#]+)\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(value.trim());
  if (!match || /[\s\\\u0000-\u001f\u007f]/u.test(match[0])) return null;
  const identifier = /^[A-Za-z0-9_.-]{1,256}$/;
  try {
    const sessionId = decodeURIComponent(match[1]);
    const devices = new URLSearchParams(match[2]).getAll('device');
    if (!identifier.test(sessionId) || devices.length > 1) return null;
    const [deviceId] = devices;
    if (deviceId !== undefined && !identifier.test(deviceId)) return null;
    return { sessionId, ...(deviceId ? { deviceId } : {}) };
  } catch {
    return null;
  }
}

const followUpLabels = {
  active: '跟进中',
  paused: '跟进已暂停',
  stopped: '跟进已停止',
  linked: '已关联 · 未启用跟进',
  unknown: '跟进状态暂不可核实',
};

export type WorkbenchPullRequest = { url: string; label: string; statusLabel: string };

export function executionSessionKey({ sessionId, deviceId }: SessionTarget): string {
  return JSON.stringify([deviceId ?? 'local', sessionId]);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Accept only navigation to a PR/MR on the HTTPS host returned by Cindy. */
function parsePullRequest(raw: unknown): WorkbenchPullRequest | null {
  const record = object(raw);
  if (!record || typeof record.url !== 'string' || record.url.length > 2048) return null;
  const https = /^https:\/\/([a-z0-9.-]+)(\/[\w./-]+)(?:[?#].*)?$/i.exec(record.url);
  if (!https) return null;
  const [, host, pathname] = https;
  if (pathname.split('/').some(part => part === '.' || part === '..')) return null;
  let url: URL;
  try { url = new URL(record.url); } catch { return null; }
  if (url.hostname !== host.toLowerCase() || url.pathname !== pathname) return null;
  const pull = url.hostname === 'github.com'
    ? /^\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/.exec(url.pathname)
    : null;
  const merge = /^\/([\w.-]+(?:\/[\w.-]+)+)\/-\/merge_requests\/([1-9]\d*)\/?$/.exec(url.pathname);
  const request = pull ?? merge;
  if (!request) return null;
  const [, repository, number] = request;
  const defaultLabel = `${repository} ${merge ? '!' : '#'}${number}`;
  const state = record.followUpStatus;
  const statusLabel = typeof state === 'string' && Object.hasOwn(followUpLabels, state)
    ? followUpLabels[state as keyof typeof followUpLabels] : followUpLabels.unknown;
  const title = typeof record.title === 'string' ? record.title.trim().slice(0, 160) : '';
  return {
    url: url.origin + url.pathname.replace(/\/$/, ''),
    label: title ? `${defaultLabel} · ${title}` : defaultLabel,
    statusLabel,
  };
}

export function executionSessionPullRequests(reply: unknown): ReadonlyMap<string, readonly WorkbenchPullRequest[]> {
  const result = new Map<string, readonly WorkbenchPullRequest[]>();
  const sessions = object(reply)?.sessions;
  if (!Array.isArray(sessions)) return result;
  for (const value of sessions.slice(0, 12)) {
    const row = object(value);
    if (!row || row.available !== true || typeof row.sessionId !== 'string' || !Array.isArray(row.pullRequests)
      || (row.deviceId !== undefined && typeof row.deviceId !== 'string')) continue;
    const requests = new Map<string, WorkbenchPullRequest>();
    for (const item of row.pullRequests.slice(0, 50)) {
      const pr = parsePullRequest(item);
      if (pr && !requests.has(pr.url)) requests.set(pr.url, pr);
    }
    result.set(executionSessionKey({
      sessionId: row.sessionId, deviceId: typeof row.deviceId === 'string' ? row.deviceId : undefined,
    }), [...requests.values()]);
  }
  return result;
}

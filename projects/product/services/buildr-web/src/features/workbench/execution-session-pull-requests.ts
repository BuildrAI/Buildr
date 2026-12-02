type SessionTarget = { sessionId: string; deviceId?: string };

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

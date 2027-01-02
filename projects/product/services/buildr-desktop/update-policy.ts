import fs from 'node:fs';

export type DiscoverySource = 'atom' | 'api';
export type DiscoveryEntry = {
  tag_name: string;
  body?: string;
  assets: Array<{ name: string }> | null;
};

type CacheState = {
  until?: number;
  limits?: Record<string, number>;
  checked?: number;
  source?: DiscoverySource;
  list?: DiscoveryEntry[];
  full?: boolean;
  etags?: Partial<Record<DiscoverySource, string>>;
};

const MAX_COOLDOWN_MS = 86400000;
const CACHE_TTL_MS = 600000;
const API_HOST = 'api.github.com';

export class UpdateLimit extends Error {
  until: number;
  constructor(until: number, now: number) {
    const seconds = Math.ceil((until - now) / 1000);
    const delay = seconds < 60 ? `${seconds} 秒` : `约 ${Math.ceil(seconds / 60)} 分钟`;
    super(
      `GitHub 更新服务器限流，暂时无法更新。建议 ${delay}后重试（本地时间 ${new Date(until).toLocaleTimeString()}）。`,
    );
    this.until = until;
  }
}

export function retryTime(response: Response, now: number) {
  const { status, headers } = response;
  const retry = headers.get('retry-after');
  const exhausted = headers.get('x-ratelimit-remaining') === '0';
  if (status !== 429 && !(status === 403 && (retry || exhausted))) return;
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000;
  const after = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? '');
  const valid = (value: number) => value > now && value <= now + MAX_COOLDOWN_MS;
  return (
    Math.max(valid(after) ? after : 0, (exhausted || !valid(after)) && valid(reset) ? reset : 0) ||
    now + 60000
  );
}

function hostOf(input: Parameters<typeof fetch>[0]) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return URL.parse(raw)?.hostname || API_HOST;
}

function validUntil(value: unknown, time: number): value is number {
  return typeof value === 'number' && value > time && value <= time + MAX_COOLDOWN_MS;
}

// Only cache discovery metadata, never an authenticated update or installer.
export function updatePolicy(file: string, request: typeof fetch, now = Date.now) {
  let state: CacheState = {};
  try {
    if (fs.statSync(file).size <= 10 * 1024 ** 2) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) state = saved;
    }
  } catch {
    /* First run or damaged cache. */
  }
  function save() {
    try {
      fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
    } catch {
      /* Optional cache. */
    }
  }
  function activeLimits(time: number) {
    const next: Record<string, number> = {};
    if (state.limits && typeof state.limits === 'object' && !Array.isArray(state.limits)) {
      for (const [host, until] of Object.entries(state.limits)) {
        if (validUntil(until, time)) next[host] = until;
      }
    }
    // Migrate legacy global cooldown to api.github.com so non-API discovery and downloads stay usable.
    if (validUntil(state.until, time) && !(next[API_HOST] && next[API_HOST] >= state.until)) {
      next[API_HOST] = state.until;
    }
    return next;
  }
  function limitFor(host: string, time = now()) {
    const limits = activeLimits(time);
    return limits[host] ?? 0;
  }
  function available(host: string) {
    const time = now();
    const until = limitFor(host, time);
    if (until) throw new UpdateLimit(until, time);
  }
  function recordLimit(host: string, until: number, time: number) {
    const limits = activeLimits(time);
    limits[host] = until;
    const { until: _legacy, ...rest } = state;
    state = { ...rest, limits };
    save();
  }
  function keepLimits(time: number) {
    const limits = activeLimits(time);
    return Object.keys(limits).length ? { limits } : {};
  }
  function writeCache(list: DiscoveryEntry[], source: DiscoverySource, etag?: string, full?: boolean) {
    const time = now();
    const etags = { ...state.etags };
    if (etag) etags[source] = etag;
    else delete etags[source];
    state = {
      ...keepLimits(time),
      checked: time,
      source,
      list,
      ...(typeof full === 'boolean' ? { full } : {}),
      ...(Object.keys(etags).length ? { etags } : {}),
    };
    save();
  }
  function touchCache(source: DiscoverySource, etag?: string) {
    if (state.source !== source || !Array.isArray(state.list)) return;
    writeCache(state.list, source, etag ?? state.etags?.[source], state.full);
  }
  const fetchUpdate: typeof fetch = async (url, opts) => {
    const host = hostOf(url);
    available(host);
    const response = await request(url, opts);
    const time = now();
    let until = retryTime(response, time);
    // Secondary limits can arrive without Retry-After and with core quota left.
    if (!until && response.status === 403 && response.body) {
      const reader = response.body.getReader();
      let message = '';
      try {
        while (message.length < 4096) {
          const { done, value } = await reader.read();
          if (done) break;
          message += Buffer.from(value.subarray(0, 4096)).toString();
          if (/secondary rate limit|API rate limit exceeded/i.test(message)) {
            until = time + 60000;
            break;
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
    }
    if (until) {
      recordLimit(host, until, time);
      throw new UpdateLimit(until, time);
    }
    return response;
  };
  return {
    request: fetchUpdate,
    limitFor(host: string) {
      return limitFor(host);
    },
    read(): { source: DiscoverySource; list: DiscoveryEntry[] } | undefined {
      const age = now() - Number(state.checked);
      if (age >= 0 && age < CACHE_TTL_MS && Array.isArray(state.list)) {
        return { source: state.source === 'atom' ? 'atom' : 'api', list: state.list };
      }
    },
    stale(source: DiscoverySource): { list: DiscoveryEntry[]; etag?: string; full?: boolean } | undefined {
      const currentSource: DiscoverySource = state.source === 'atom' ? 'atom' : 'api';
      if (currentSource === source && Array.isArray(state.list) && state.etags?.[source]) {
        return { list: state.list, etag: state.etags[source], full: state.full };
      }
    },
    write(list: DiscoveryEntry[], source: DiscoverySource = 'api', etag?: string, full?: boolean) {
      writeCache(list, source, etag, full);
    },
    touch(source: DiscoverySource, etag?: string) {
      touchCache(source, etag);
    },
  };
}

import fs from 'node:fs';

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
  const valid = (value: number) => value > now && value <= now + 86400000;
  return (
    Math.max(valid(after) ? after : 0, (exhausted || !valid(after)) && valid(reset) ? reset : 0) ||
    now + 60000
  );
}

// Only cache discovery metadata, never an authenticated update or installer.
export function updatePolicy(file: string, request: typeof fetch, now = Date.now) {
  let state: { until?: number; checked?: number; list?: unknown[] } = {};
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
  function available() {
    const time = now();
    if (typeof state.until === 'number' && state.until > time && state.until <= time + 86400000)
      throw new UpdateLimit(state.until, time);
  }
  const fetchUpdate: typeof fetch = async (url, opts) => {
    available();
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
      state = { until };
      save();
      throw new UpdateLimit(until, time);
    }
    return response;
  };
  return {
    request: fetchUpdate,
    read() {
      available();
      const age = now() - Number(state.checked);
      if (age >= 0 && age < 600000 && Array.isArray(state.list)) return state.list;
    },
    write(list: unknown[]) {
      state = { checked: now(), list };
      save();
    },
  };
}

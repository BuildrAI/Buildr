import { requireThat, type Selection } from './assistant.ts';

export type Schedule =
  | { kind: 'once'; at: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; day: number }
  | { kind: 'interval'; minutes: number; anchor: number };
export type Source = 'tasks' | 'audit';
export type Settings = {
  name: string;
  instruction: string;
  schedule: Schedule;
  zone: string;
  mode: 'due' | 'read';
  notify: 'never' | 'always' | 'findings';
  scope?: string;
  site?: string;
  source?: Source;
  model?: Selection;
};
export type Plan = Settings & {
  id: string;
  version: number;
  owner: string | null;
  status: 'enabled' | 'paused' | 'ended';
  next: number | null;
};
export type PlanRun = {
  id: string;
  plan: Plan;
  due: number;
  actual: number | null;
  manual: boolean;
  state: 'running' | 'skipped' | 'success' | 'failed' | 'unknown';
  summary: string;
  findings?: boolean;
  goal?: string;
  delivery: 'none' | 'pending' | 'sent' | 'failed';
};
export function scheduleOf(raw: any, now: number, previous?: Schedule): Schedule {
  if (raw?.kind === 'once') {
    requireThat(Number.isSafeInteger(raw.at) && raw.at > now && raw.at < 8640000000000000, '请选择未来的执行时间。');
    return { kind: 'once', at: raw.at };
  }
  if (raw?.kind === 'interval') {
    requireThat(
      Number.isSafeInteger(raw.minutes) && raw.minutes >= 1 && raw.minutes <= 525600,
      '间隔须为 1 至 525600 分钟。',
    );
    const anchor = previous?.kind === 'interval' && previous.minutes === raw.minutes ? previous.anchor : now;
    return { kind: 'interval', minutes: raw.minutes, anchor };
  }
  requireThat(typeof raw?.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time), '请选择有效的执行时刻。');
  if (raw.kind === 'daily') return { kind: 'daily', time: raw.time };
  requireThat(raw.kind === 'weekly' && Number.isInteger(raw.day) && raw.day >= 0 && raw.day <= 6, '请选择星期。');
  return { kind: 'weekly', time: raw.time, day: raw.day };
}

// Convert a wall minute back through the zone's actual offsets. Skip a missing
// spring minute; choose the first occurrence on a repeated autumn hour.
export function nextTime(rule: Schedule, zone: string, after: number): number | null {
  if (rule.kind === 'once') return rule.at > after ? rule.at : null;
  if (rule.kind === 'interval') {
    const step = rule.minutes * 60000;
    return rule.anchor + Math.max(1, Math.floor((after - rule.anchor) / step) + 1) * step;
  }
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23',
  });
  const wall = (t: number) => Date.parse(format.format(t).replace(' ', 'T') + ':00Z');
  const day = 86400000;
  const [hour, minute] = rule.time.split(':').map(Number);
  const today = Math.floor(wall(after) / day) * day;
  for (let i = 0; i < 16; i++) {
    const date = today + i * day;
    if (rule.kind === 'weekly' && new Date(date).getUTCDay() !== rule.day) continue;
    const wanted = date + (hour * 60 + minute) * 60000;
    const candidates = [wanted - day, wanted, wanted + day].map((t) => wanted + t - wall(t));
    const at = Math.min(...candidates.filter((t) => wall(t) === wanted));
    if (Number.isFinite(at) && at > after) return at;
  }
  throw Error('时区内没有有效的下次时间。');
}

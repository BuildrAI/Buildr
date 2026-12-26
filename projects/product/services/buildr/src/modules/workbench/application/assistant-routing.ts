import { requireThat, type Input, type Job } from '../domain/assistant.ts';
import type { Goals } from './assistant-contract.ts';

// A hit is a candidate, not permission to act. Never take a page filter or the
// model's guess as an identifier. Prefer the longest name at a given position.
export function mentions(text: string, names: Record<string, string>) {
  const folded = text.normalize('NFKC').toLowerCase();
  const hits: { id: string; start: number; end: number }[] = [];
  for (const [id, name] of Object.entries(names)) {
    for (const key of new Set([id, name].map((s) => s?.normalize('NFKC').toLowerCase().trim()).filter(Boolean))) {
      for (let i = folded.indexOf(key); i >= 0; i = folded.indexOf(key, i + key.length)) {
        const end = i + key.length;
        if (/[a-z0-9_]/.test(key[0]!) && /[a-z0-9_]$/.test(folded[i - 1] ?? '')) continue;
        if (/[a-z0-9_]/.test(key.at(-1)!) && /[a-z0-9_]/.test(folded[end] ?? '')) continue;
        hits.push({ id, start: i, end });
      }
    }
  }
  const ids = new Set<string>();
  let last: (typeof hits)[number] | undefined;
  for (const hit of hits.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (last && last.start === hit.start && last.end === hit.end && last.id !== hit.id) return null;
    if (last && last.end > hit.start) continue;
    ids.add(hit.id);
    last = hit;
  }
  return [...ids];
}

export function taskScopes(input: Input, names: Record<string, string>, goal?: ReturnType<Goals['read']>, job?: Job) {
  const material = goal?.materials?.find((m) => m.id === input.material);
  if (job)
    requireThat(
      !job.cancelled && !job.archived && !job.paused && job.goal === input.goal,
      '任务已变化，请重新核对。',
      409,
    );
  if (material && job) requireThat(material.workspaceId === job.scope, '资料与原任务不在同一工作空间。');
  const pinned = job?.scope ?? material?.workspaceId;
  const named = mentions(input.text, names);
  const associated = goal?.workspaceIds ?? [];
  const found = pinned ? [pinned] : named === null ? [] : named.length ? named : associated;
  requireThat(found.length <= 20, '涉及的工作空间过多，请拆分要求。');
  if (input.file && input.forwardFile)
    requireThat(found.length === 1, '转交附件需要唯一的接收方，请在消息中说明具体工作空间或指定任务。');
  return found;
}

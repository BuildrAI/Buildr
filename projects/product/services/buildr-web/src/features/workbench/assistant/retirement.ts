import { assistantScope, validInstance } from './instance.ts';
import { clearDraftFiles } from './draft.ts';
import { forgetOperations } from './operations.ts';
import { retireLocalStore } from './localStore.ts';

export type Retirement = { id: string; state: 'pending' | 'deleted'; conversations?: string[] };
const clean = new Set<string>();
export function clearPreferences(storage: Storage, profile: string, item: Retirement) {
  const { id, conversations = [] } = item;
  const scope = assistantScope(profile, id);
  const selected = 'buildr.assistant.selected:' + profile;
  if (storage.getItem(selected) === id) storage.removeItem(selected);
  if (item.state !== 'deleted') return;
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '');
  const removed = new Set(conversations);
  const encoded = encodeURIComponent(profile);
  for (const key of keys) {
    if (
      (key.startsWith('buildr.assistant.') &&
        (key.endsWith(scope.profile) ||
          key === scope.prefs + ':name' ||
          key.startsWith('buildr.assistant.operations.v1' + scope.suffix))) ||
      key === `buildr.sidebar:${encoded}:bot:${id}`
    )
      storage.removeItem(key);
    if (!removed.size) continue;
    if (
      ['draft', 'permission'].some((type) => key.startsWith(`buildr.agent-conversation.${type}:${encoded}:`)) ||
      key.startsWith(`buildr.child-creation:${profile}:`)
    ) {
      if (removed.has(key.split(':').at(-1)!)) storage.removeItem(key);
    } else if (key === `buildr.agent-conversation.attachments:${profile}`) {
      const map = JSON.parse(storage.getItem(key)!);
      for (const conversation of conversations) delete map[conversation];
      storage.setItem(key, JSON.stringify(map));
    } else if (key.startsWith(profile + ':conversation-input:')) {
      const ref = JSON.parse(key.slice((profile + ':conversation-input:').length));
      if (removed.has(ref[1])) storage.removeItem(key);
    } else if (
      key === 'buildr:conversation-message-copy:v1:' + profile &&
      removed.has(JSON.parse(storage.getItem(key)!)?.source?.id)
    ) {
      storage.removeItem(key);
    }
  }
}
export async function reconcileRetirement(profile: string, item: Retirement) {
  if (
    !validInstance(item.id) ||
    !['pending', 'deleted'].includes(item.state) ||
    (!item.conversations?.every(validInstance) && item.state === 'deleted')
  )
    throw Error('删除结果无法核实。');
  const scope = assistantScope(profile, item.id);
  if (clean.has(scope.profile)) return;
  const pending: Promise<void>[] = [];
  if (item.state === 'deleted') {
    forgetOperations(scope.suffix);
    pending.push(clearDraftFiles(scope.suffix), retireLocalStore('buildr.assistant.outbox.v1:' + scope.profile));
  }
  const results = await Promise.allSettled([
    ...pending,
    ...[() => localStorage, () => sessionStorage].map(async (get) => clearPreferences(get(), profile, item)),
  ]);
  if (results.some((result) => result.status === 'rejected'))
    throw Error('此设备的草稿、缓存或离线消息尚未确认清除，将在连接后重试。');
  if (item.state === 'deleted') clean.add(scope.profile);
}

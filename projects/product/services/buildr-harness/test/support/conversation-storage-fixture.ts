import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { ConversationRepository, CONVERSATION_SCHEMA_VERSION } from '../../src/persistence/conversation-repository.ts';
import type { StoredConversation } from '../../src/domain/agent-state.ts';

export function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-conversation-storage-'));
  const directory = path.join(root, 'agent-service'), repo = new ConversationRepository(directory);
  const cleanups: (() => void | Promise<void>)[] = [];
  const beforeRemove = (cleanup: () => void | Promise<void>) => { cleanups.push(cleanup); };
  t.after(async () => {
    try {
      // Windows cannot remove the fixture while a SQLite handle is open.
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      repo.stopReadModels();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  return { root, directory, repo, beforeRemove };
}
export function record(id = 'chat'): StoredConversation {
  return { view: { id, workspaceId: 'ws', revision: 'r1', cwd: '/workspace', title: '历史', updatedAt: '2026-11-02T00:00:00Z', hidden: false,
    entries: [], participants: [], requests: [] }, participants: [], sources: {}, requests: {}, attempts: [], attachments: {} };
}
export function tool(id: string, status: 'completed' | 'running' = 'completed') {
  return { id, sequence: 1, kind: 'tool' as const, role: 'system' as const, status, text: ('真实日志 ' + id + '\n').repeat(5000), input: 'command '.repeat(4000), createdAt: 'now' };
}
export function backups(directory: string) { return fs.readdirSync(directory).filter(name => name.startsWith(`conversations.pre-v${CONVERSATION_SCHEMA_VERSION}-`)); }

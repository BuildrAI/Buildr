import { createHash } from 'node:crypto';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { configRoot } from './native-content-resolver.ts';
import { nativeSessionReferences } from './native-session-references.ts';
import { nativeSessionCandidates, nativeSessionRetainedReason } from '../storage/native-sessions.ts';
import { observeStorageUse, removeNativeSessionBatch, type StorageCandidate } from '../storage/files.ts';
import { claim } from '../process/ownership.ts';
import type { ConversationRepository } from '../persistence/conversation-repository.ts';
import { fail } from '../domain/agent-state.ts';

// Approve exact files, never a provider, account home, or all unreferenced history.
const fingerprint = (item: StorageCandidate) =>
  createHash('sha256')
    .update(JSON.stringify([item.nativeSession, item.path, item.identity]))
    .digest('hex');
export function nativeSelection(root: string, repo: ConversationRepository, ids: string[]) {
  if (!ids.length) return [];
  const headers = repo.readNativeHeaders();
  if (!headers.complete) return [];
  const removing = new Set(ids),
    bound = new Set<string>();
  for (const header of headers.headers) {
    if (!removing.has(header.view.id)) continue;
    for (const participant of header.participants) {
      if (!participant.contextRef?.id) continue;
      const config = configRoot(root, header, participant);
      if (config) bound.add(JSON.stringify([participant.provider, participant.contextRef.id, config]));
    }
  }
  if (!bound.size) return [];
  const proof = nativeSessionReferences(root, {
    readNativeHeaders: () => ({
      ...headers,
      headers: headers.headers.filter((header) => !removing.has(header.view.id)),
    }),
    readNativeToolReferences: () => repo.readNativeToolReferences(ids),
  });
  if (!proof.complete) return [];
  return nativeSessionCandidates(root, observeStorageUse(), Date.now() - 86400000, proof)
    .filter((item) => {
      const ref = item.nativeSession;
      return (
        item.eligible &&
        ref &&
        !ref.group &&
        bound.has(JSON.stringify([ref.provider, ref.contextId, path.join(root, ref.binding)]))
      );
    })
    .slice(0, 256)
    .map(fingerprint)
    .sort();
}

export function clearNativeSelection(root: string, repo: ConversationRepository, approved: string[]) {
  if (!approved.length) return;
  const lock = claim(path.dirname(root), 'storage');
  try {
    const proof = nativeSessionReferences(root, repo);
    const items = nativeSessionCandidates(root, observeStorageUse(), Date.now() - 86400000, proof).filter(
      (item) => item.eligible && approved.includes(fingerprint(item)),
    );
    if (items.length !== approved.length) fail('agent_native_changed', '原生会话的引用或版本已变化，未清理。', 409);
    const removed = removeNativeSessionBatch(root, items, (item) => !nativeSessionRetainedReason(item, proof));
    if (removed.length !== items.length || items.some((item) => existsSync(item.path)))
      fail('agent_native_incomplete', '部分原生历史未能确认清理，请核对。', 409);
  } finally {
    lock.release();
  }
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { writeLegacyConversationDatabase } from '../support/legacy-conversation-database.ts';
import { fixture, record, tool, backups } from '../support/conversation-storage-fixture.ts';

test('same-content benchmark reports smaller active storage separately from retained backup and WAL', t => {
  const { repo, directory } = fixture(t), r = record();
  r.view.entries = Array.from({ length: 300 }, (_, i) => ({ ...tool('operation-' + i), sequence: i + 1 }));
  writeLegacyConversationDatabase(repo.filename, [r], true);
  const legacyBytes = fs.statSync(repo.filename).size;
  const migrationStart = performance.now(); repo.startReadModels(); const migrationMs = performance.now() - migrationStart;
  const readStart = performance.now(); const restored = repo.readConversation(r.view.id)!; const readMs = performance.now() - readStart;
  assert.deepEqual(restored.view.entries, r.view.entries);
  const activeBytes = fs.statSync(repo.filename).size;
  const backupBytes = backups(directory).reduce((n, name) => n + fs.statSync(path.join(directory, name)).size, 0);
  const walBytes = fs.statSync(repo.filename + '-wal', { throwIfNoEntry: false })?.size ?? 0;
  assert.ok(activeBytes < legacyBytes / 2, 'duplicate removal and compression reduce this synthetic active database');
  assert.equal(backupBytes, 0, 'verified migration deletes its recovery point');
  t.diagnostic(JSON.stringify({ fixture: '300 repetitive completed tool records; synthetic, not whole-machine savings', legacyBytes, activeBytes, backupBytes, walBytes, totalRetainedBytes: activeBytes + backupBytes + walBytes, migrationMs, fullReadMs: readMs }));
});

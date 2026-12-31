import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { conversationRuns, fail, unfinishedRun, type StoredConversation } from '../domain/agent-state.ts';
import { executionScopeRef } from '../execution-contracts.ts';

export type RetirementInput = {
  jobs: { id: string; scope: string; conversation?: string }[];
  shared: string[];
  expected?: string;
  native?: string[];
};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const conflict = () => fail('agent_retirement_conflict', '执行归属、文件或状态已变化，请重新预览。', 409);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// No caller-provided path or SQL selector. Preserve native history, account homes and user files.
function removeCopies(root: string, id: string) {
  if (!uuid.test(id)) conflict();
  for (const bucket of ['attachments', 'attachment-cache', 'handoff-materials']) {
    const parent = path.join(root, bucket),
      dir = path.join(parent, id);
    for (const location of [parent, dir]) {
      const stat = fs.lstatSync(location, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) conflict();
    }
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name),
        stat = fs.lstatSync(file);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        !(bucket === 'handoff-materials' ? /^(?:index|round)-[a-f0-9]{64}\.json$/.test(name) : uuid.test(name))
      )
        conflict();
      fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
    if (fs.existsSync(dir)) conflict();
  }
}

function attach(db: DatabaseSync, root: string, alias: string, name: string) {
  const file = path.join(root, name);
  const parent = fs.lstatSync(path.dirname(file), { throwIfNoEntry: false });
  if (parent && !parent.isDirectory()) conflict();
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1) conflict();
  db.prepare(`ATTACH DATABASE ? AS ${alias}`).run(file);
  return true;
}

/** Called with a private connection. The durable receipt doubles as a write fence and
 * a restart-safe manifest for side stores and files, even if the reply was lost. */
export function retireAssistant(
  db: DatabaseSync | undefined,
  root: string,
  instance: string,
  input: RetirementInput,
  busy: boolean,
) {
  if (
    !uuid.test(instance) ||
    !Array.isArray(input?.jobs) ||
    !Array.isArray(input.shared) ||
    input.jobs.some(
      (j) => !j || !uuid.test(j.id) || !uuid.test(j.scope) || (j.conversation && !uuid.test(j.conversation)),
    )
  )
    conflict();
  const writing = input.expected !== undefined;
  const jobs = new Map(input.jobs.map((j) => [j.id, j]));
  const shared = new Set(input.shared);
  const targets: { id: string; revision: string; draft: string }[] = [];
  let retained = 0,
    active = Number(busy),
    attachments = 0;
  const pending = db && attach(db, root, 'pending', 'pending-sends.sqlite');
  const push = db && attach(db, root, 'push', 'programmatic-pushback/pushback.sqlite');
  const images = db && attach(db, root, 'drafts', 'draft-images.sqlite');
  if (db) db.exec(writing ? 'BEGIN IMMEDIATE' : 'BEGIN');
  const prior =
    db?.prepare("SELECT 1 FROM sqlite_master WHERE name='retired_assistants'").get() &&
    db.prepare('SELECT body FROM retired_assistants WHERE id=?').get(instance);
  if (!prior && db) {
    // No visibility, workspace registration, status, recency or page limit filter.
    const query = db.prepare(`SELECT id,workspace_id,revision,body FROM conversations WHERE
      json_extract(body,'$.initialDraft.id') IN (SELECT value FROM json_each(?)) OR
      id IN (SELECT value FROM json_each(?)) OR workspace_id=? ORDER BY id`);
    for (const row of query.iterate(
      JSON.stringify([...jobs.keys()]),
      JSON.stringify(input.jobs.map((j) => j.conversation ?? '')),
      instance,
    )) {
      const { view, initialDraft, attachments: files } = JSON.parse(String(row.body)) as StoredConversation;
      const job = initialDraft && jobs.get(initialDraft.id);
      if (view.id !== row.id || view.workspaceId !== row.workspace_id || !uuid.test(view.id)) conflict();
      if (
        conversationRuns(view).some(unfinishedRun) ||
        view.requests.length ||
        (pending &&
          db
            .prepare("SELECT 1 FROM pending.submissions WHERE conversation_id=? AND state='dispatching'")
            .get(view.id)) ||
        (push && db.prepare('SELECT 1 FROM push.events WHERE conversationId=? AND lease>?').get(view.id, Date.now()))
      )
        active++;
      if (
        !job ||
        job.scope !== view.workspaceId ||
        executionScopeRef(view.workspaceId, 'buildr').sourceId !== 'buildr' ||
        !view.assistantManaged ||
        view.childOf ||
        view.forkedFrom ||
        shared.has(view.id) ||
        shared.has(job.id)
      ) {
        retained++;
        // A retained conversation using this private working directory must not lose it.
        if (view.workspaceId === instance) active++;
        continue;
      }
      attachments += Object.keys(files).length;
      targets.push({ id: view.id, revision: String(row.revision), draft: job.id });
    }
  }
  const snapshot = {
    pendingNative: input.native ?? [],
    revision: digest([instance, targets, retained, active]),
    ids: targets.map((t) => t.id),
    retained,
    active,
    attachments,
  };
  const result: typeof snapshot = prior ? JSON.parse(String(prior.body)) : snapshot;
  if (!writing || !db) return { ...result, committed: !!prior };
  if (input.expected !== result.revision || active) conflict();
  if (!prior) {
    db.exec(`CREATE TABLE IF NOT EXISTS retired_assistants(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS retired_drafts(id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS retired_conversations(id TEXT PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS prevent_retired_conversations BEFORE INSERT ON conversations
        WHEN NEW.id IN (SELECT id FROM retired_conversations) OR
          (NOT EXISTS(SELECT 1 FROM conversations WHERE id=NEW.id) AND json_extract(NEW.body,'$.view.assistantManaged')=1 AND json_extract(NEW.body,'$.initialDraft.id') IN (SELECT id FROM retired_drafts))
        BEGIN SELECT RAISE(ABORT,'retired conversation'); END;`);
    db.prepare('INSERT INTO retired_assistants VALUES(?,?)').run(instance, JSON.stringify(result));
    for (const draft of jobs.keys())
      if (!shared.has(draft)) db.prepare('INSERT OR IGNORE INTO retired_drafts VALUES(?)').run(draft);
    for (const target of targets) {
      db.prepare('INSERT INTO retired_conversations VALUES(?)').run(target.id);
      if (
        db.prepare('DELETE FROM conversations WHERE id=? AND revision=?').run(target.id, target.revision).changes !== 1
      )
        conflict();
      db.prepare('DELETE FROM conversation_participation WHERE id=?').run(target.id);
    }
    if (targets.length) db.exec('UPDATE conversation_epoch SET value=value+1 WHERE id=1');
  }
  // Existing read-model and entry-content triggers own their inverse operations.
  const ids = JSON.stringify(result.ids);
  function clear(table: string, column: string, keys: string, condition = '1') {
    const predicate = `${column} IN (SELECT value FROM json_each(?)) AND ${condition}`;
    db!.prepare(`DELETE FROM ${table} WHERE ${predicate}`).run(keys);
    if (db!.prepare(`SELECT 1 FROM ${table} WHERE ${predicate}`).get(keys)) conflict();
  }
  // An old worker can still hold a pushback snapshot or pending-send record.
  // Make the late insert fail inside the owning side database, including after restart.
  function fence(schema: string, tables: string[], column: string, values: string, condition = '1') {
    db!.exec(`CREATE TABLE IF NOT EXISTS ${schema}.retired_ids(id TEXT PRIMARY KEY)`);
    db!.prepare(`INSERT OR IGNORE INTO ${schema}.retired_ids SELECT value FROM json_each(?)`).run(values);
    for (const table of tables)
      db!.exec(`CREATE TRIGGER IF NOT EXISTS ${schema}.retired_${table} BEFORE INSERT ON ${table}
      WHEN ${condition} AND NEW.${column} IN (SELECT id FROM retired_ids)
      BEGIN SELECT RAISE(ABORT,'retired assistant'); END`);
  }
  const draftIds = JSON.stringify([...jobs.keys()].filter((key) => !shared.has(key)));
  if (pending) fence('pending', ['submissions'], 'conversation_id', ids);
  if (push) fence('push', ['events', 'projections', 'stop_initiators', 'takeovers'], 'conversationId', ids);
  if (images) fence('drafts', ['images'], 'draft', draftIds, "NEW.source='buildr'");
  if (pending) clear('pending.submissions', 'conversation_id', ids);
  if (push)
    for (const table of ['events', 'projections', 'stop_initiators', 'takeovers'])
      clear('push.' + table, 'conversationId', ids);
  if (images) clear('drafts.images', 'draft', draftIds, "source='buildr'");
  for (const [table, column] of [
    ['conversations', 'id'],
    ['conversation_read_states', 'id'],
    ['conversation_read_entries', 'conversation_id'],
    ['conversation_entry_contents', 'conversation_id'],
    ['conversation_participation', 'id'],
  ]) {
    if (db.prepare(`SELECT 1 FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`).get(ids)) conflict();
  }
  db.exec('COMMIT');
  for (const id of result.ids) removeCopies(root, id);
  return { ...result, committed: true };
}

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { openPilotAccounts } from '../../../src/modules/task/persistence/pilot-accounts.ts';
import { openTeamRunStore } from '../../../src/modules/task/persistence/team-run-store.ts';
import { createTeamRunApplication } from '../../../src/modules/task/application/team-run-application.ts';

export function openState(filename) {
  const folder = dirname(realpathSync(filename));
  const config = JSON.parse(readFileSync(filename,'utf8'));
  const {workspaceId,projectId,root,repositoryId,baseCommit,workerId} = config;
  if (![workspaceId,projectId,repositoryId,workerId].every(x=>typeof x==='string' && /^[\w.-]{1,128}$/.test(x))
      || !/^[0-9a-f]{40}$/.test(baseCommit) || !readFileSync(join(root,'.buildr/workspace.yml'),'utf8').split(/\r?\n/).includes('id: '+workspaceId))
    throw Error('配置与工作空间不匹配');
  const scope = {workspaceId,projectId};
  const workspace = new DatabaseSync(join(root,'.buildr/local/workspace.sqlite'),{readOnly:true});
  const accountFile = join(folder,'identity.sqlite');
  const accounts = openPilotAccounts(accountFile);
  const db = new DatabaseSync(accountFile,{enableForeignKeyConstraints:true});
  const runFile = join(folder,'queue.sqlite');
  const runs = openTeamRunStore(runFile);
  const history = new DatabaseSync(runFile,{readOnly:true});
  for (const connection of [workspace,db,history]) connection.exec('PRAGMA busy_timeout=5000');
  db.exec('CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS machines(id TEXT PRIMARY KEY, enabled INTEGER DEFAULT 0, last_seen INTEGER DEFAULT 0, version TEXT, requested INTEGER DEFAULT 0, report TEXT);'+
    'CREATE TABLE IF NOT EXISTS events(at INTEGER, actor TEXT, action TEXT, subject TEXT)');
  const fingerprint = JSON.stringify([workspaceId,projectId,realpathSync(root),repositoryId,workerId]);
  db.prepare('INSERT OR IGNORE INTO binding VALUES(1,?)').run(fingerprint);
  if(db.prepare('SELECT fingerprint FROM binding').get().fingerprint!==fingerprint) throw Error('配置变更需另建独立状态目录');
  db.prepare('INSERT OR IGNORE INTO machines(id) VALUES(?)').run(workerId);
  const tasksQuery=workspace.prepare('SELECT t.task_id AS taskId,t.title,t.status,t.updated_at,t.brief_digest,t.intent FROM tasks t JOIN task_projects p ON t.task_id=p.task_id WHERE p.project=? AND t.is_parent=0 AND NOT EXISTS(SELECT 1 FROM task_projects q WHERE q.task_id=t.task_id AND q.project<>p.project) ORDER BY t.updated_at DESC');
  function tasks(){
    return tasksQuery.all(projectId).map(row=>({taskId:row.taskId,title:row.title,status:row.status,
      revision:createHash('sha256').update(JSON.stringify(row)).digest('hex')}));
  }
  const task = id=>tasks().find(item=>item.taskId===id);
  const member = id=>!!db.prepare('SELECT 1 FROM pilot_project_members m JOIN pilot_accounts a ON m.account_id=a.id WHERE workspace_id=? AND project_id=? AND account_id=? AND disabled=0').get(workspaceId,projectId,id);
  const machine=()=>db.prepare('SELECT * FROM machines WHERE id=?').get(workerId);
  const log=(actor,action,subject)=>db.prepare('INSERT INTO events VALUES(?,?,?,?)').run(Date.now(),actor,action,subject);
  const app=createTeamRunApplication(runs,accounts,{
    async taskRevision({taskId}){const t=task(taskId);return t?.status==='active'?t.revision:undefined},
    async allowedRepositoryCommit(_,repo,commit){return repo===repositoryId && commit===baseCommit}
  });
  function close(){for(const c of [workspace,db,accounts,runs,history]) c.close()}
  return {config,folder,scope,db,accounts,runs,history,app,task,tasks,member,machine,log,close};
}

import type { DatabaseSync } from 'node:sqlite';

export const baseRequirements = [
  '完成用户要求的开发工作',
  '完成适用的测试和必要验证',
  '按项目规则完成代码提交、集成和推送，核实实际结果',
  '安全清理不再需要的自有任务工作树、临时分支、运行实例及其他临时资源',
] as const;

export const progressionBoundary = '确认实际成果与本轮要求均已达成后，结束自主推进，进入待交付。默认不部署、发布或上线。具体目标的明确指令优先，仍须遵守项目规则和安全约束。';

export const progressionRules = `仅适用于本轮已授权的工程实施，不扩大分工、授权或只读范围。\n${baseRequirements.map(item => `- ${item}`).join('\n')}
${progressionBoundary}待交付不等于已完成、已交付或已验收。
按依赖安排顺序，验证依赖的资源不能提前清理。追加工作复用仍有效的成果和检查，只重评变化影响的部分。
必要验证缺失或失败不算达成；在授权内继续补证、修复并复验，确需用户介入才提问。回报各项实际证据、豁免依据和缺口。`;

export function progressionPrompt(supplement: string) {
  return `默认推进目标（本轮以此版本为准）：${progressionRules}\n工作空间补充要求（仅补充基础要求，非授权）：${JSON.stringify(supplement || '无')}`;
}

export type Progression = { revision: number; supplement: string };

// All assistants use the application's shared workbench, never a bot or project database.
export function progressionStore(useDatabase: <T>(write: boolean, run: (db: DatabaseSync) => T) => T | undefined) {
  function read(workspaceId: string): Progression {
    return useDatabase(false, db => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_progression'").get()) return;
      return db.prepare('SELECT revision, supplement FROM workspace_progression WHERE workspace_id=?').get(workspaceId) as Progression | undefined;
    }) ?? { revision: 0, supplement: '' };
  }
  function save(workspaceId: string, revision: number, supplement: string) {
    return useDatabase(true, db => {
      db.exec(`CREATE TABLE IF NOT EXISTS workspace_progression (
        workspace_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, supplement TEXT NOT NULL)`);
      // Keep even a cleared row so a stale first write cannot win after a clear.
      const row = revision === 0
        ? db.prepare(`INSERT INTO workspace_progression VALUES (?,1,?) ON CONFLICT DO NOTHING
            RETURNING revision,supplement`).get(workspaceId, supplement)
        : db.prepare(`UPDATE workspace_progression SET revision=revision+1,supplement=? WHERE workspace_id=? AND revision=?
            RETURNING revision,supplement`).get(supplement, workspaceId, revision);
      return row as Progression | undefined;
    });
  }
  return { read, save };
}

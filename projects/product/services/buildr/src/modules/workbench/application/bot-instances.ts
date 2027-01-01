import { botRetirement } from './bot-retirement.ts';
import type { AssistantPort } from './assistant-contract.ts';
import { botWorkspace } from './bot-workspace.ts';
import { lstatSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { workTaskError, workTaskId } from './development-workbench.ts';
import type { createBotV2 } from './bot-v2.ts';
import { assistantStore, type AssistantStore } from '../persistence/assistant-store.ts';
import type { Goals } from './assistant-contract.ts';

export type Bot = { assistant: ReturnType<typeof createBotV2>; goals: Goals };
export type Bots = ReturnType<typeof botInstances>;

/** The directory is the registration. There are no user-defined types or mutable aliases. */
export function botInstances(dataRoot: () => string, build: (root: () => string, id: string) => Bot, connect?:()=>Promise<AssistantPort>) {
  const instances = new Map<string, Bot>();
  const alerts = new Map<string, { through: number; latest: number }>();
  let running = false;
  function directory(create = false) {
    const base = path.join(dataRoot(), 'agent-bot-v2');
    if (create) mkdirSync(base, { recursive: true, mode: 0o700 });
    const stat = lstatSync(base, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw workTaskError('助手目录无法核实。', 409);
    return stat ? base : undefined;
  }
  function registered() {
    const base = directory();
    return base
      ? readdirSync(base, { withFileTypes: true })
          .filter((d) => d.isDirectory() && workTaskId.test(d.name))
          .map((d) => d.name)
          .sort()
      : [];
  }
  const requests = new Map<string,number>();
  const retirement = botRetirement({dataRoot,directory,registered,connect,
    busy(id) {
      const bot = instances.get(path.join(directory()!,id));
      return (requests.get(id) ?? 0) + (bot?.assistant.deletionBusy() ?? 0);
    },
    detach(id) {
      const key = path.join(directory()!,id);
      instances.get(key)?.assistant.stop();
      instances.delete(key);
      alerts.delete(key);
    },
  });
  function list() { return registered().filter(id=>!retirement.frozen(id)); }
  function locate(id: string, create = false) {
    if (typeof id !== 'string' || !workTaskId.test(id)) throw workTaskError('助手实例标识无效。');
    const base = directory(create);
    if (!base) throw workTaskError('助手不存在。', 404);
    if (retirement.frozen(id)) throw workTaskError('助手已删除或正在清理。',410);
    const root = path.join(base, id);
    if (create && !lstatSync(root, { throwIfNoEntry: false })) mkdirSync(root, { mode: 0o700 });
    if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) throw workTaskError('助手不存在。', 404);
    return root;
  }
  function open(id: string) {
    const key = locate(id);
    let bot = instances.get(key);
    if (!bot) {
      bot = build(() => {
        if (locate(id) !== key) throw workTaskError('助手目录已变化。', 409);
        return key;
      }, id);
      if (running) bot.assistant.start();
      instances.set(key, bot);
    }
    return bot;
  }
  return {
    ...retirement,
    async writing<T>(id:string, action:()=>Promise<T>) {
      requests.set(id,(requests.get(id) ?? 0)+1);
      try { return await action(); }
      finally {
        const left = requests.get(id)! - 1;
        if (left) requests.set(id,left); else requests.delete(id);
      }
    },
    list,
    workspace(id:string) { return list().includes(id) ? botWorkspace(locate(id)) : undefined; },
    discussions(ids: string[]) {
      const entries: Record<string, ReturnType<AssistantStore['discussionEntries']>> = {};
      for (const id of ids) {
        try {
          entries[id] = assistantStore(() => locate(id)).discussionEntries();
        } catch { /* Isolate unavailable stores; absence is distinct from an empty list. */ }
      }
      return entries;
    },
    alertHeads(ids: string[]) {
      const heads: Record<string, number> = {};
      for (const id of ids) {
        try {
          const root = locate(id);
          const file = path.join(root, 'assistant.sqlite');
          if (!lstatSync(file, { throwIfNoEntry: false })) { heads[id] = 0; continue; }
          const cursor = assistantStore(() => root).latestAlert(alerts.get(root));
          alerts.set(root, cursor);
          heads[id] = cursor.latest;
        } catch { /* A missing observation must not clear this or other assistants. */ }
      }
      return heads;
    },
    open,
    create(id: string) {
      locate(id, true);
      return { id };
    },
    bindings() {
      return [...instances.values()].flatMap((bot) => {
        try {
          return bot.assistant.bindings();
        } catch {
          console.warn('无法核对该助手的执行归属。');
          return [];
        }
      });
    },
    notifyVerificationRecorded(workspaceId: string, taskId: string) {
      for (const bot of instances.values()) {
        try {
          bot.assistant.notifyVerificationRecorded(workspaceId, taskId);
        } catch {
          /* Isolate notification failures per bot instance. */
        }
      }
    },
    start() {
      if (running) return;
      running = true;
      for (const bot of instances.values()) bot.assistant.start();
      for (const id of list()) {
        try {
          if (lstatSync(path.join(locate(id), 'assistant.sqlite'), { throwIfNoEntry: false })) open(id);
        } catch {
          console.warn('助手实例恢复失败，请在对应助手中核对。');
        }
      }
    },
    async drain() {
      running = false;
      await Promise.all([...instances.values()].map(bot => bot.assistant.drain?.()));
    },
    stop() {
      running = false;
      for (const bot of instances.values()) bot.assistant.stop();
      instances.clear();
    },
  };
}

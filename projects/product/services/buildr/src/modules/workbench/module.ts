import { assistantDirectory } from './application/bot-workspaces.ts';
import { localPlans, type Plans } from './application/local-plans.ts';
import { planChat } from './application/plan-chat.ts';
import { planInputs } from './application/plan-execution.ts';
import { plansHttp } from './interfaces/local-plans.ts';
import { botWorkspaceName } from './application/bot-workspace.ts';
import {botCapacity, scheduledPort} from './application/bot-capacity.ts';
import { botInstances } from './application/bot-instances.ts';
import { botInstancesHttp } from './interfaces/bot-instances.ts';
import { createBotV2 } from './application/bot-v2.ts';
import type { AssistantPort } from './application/assistant-contract.ts';
import { lstatSync, realpathSync } from 'node:fs';
import { materialError } from './application/development-workbench-material.ts';
import { createDevelopmentWorkbench } from './application/development-workbench.ts';
import { developmentWorkbenchCli, developmentWorkbenchHttp } from './interfaces/development-workbench.ts';
import { TASK_QUERY_APPLICATION, TASK_WORK_CONTEXT_APPLICATION } from '../task/module.ts';
import { subscribeTaskVerificationRecorded } from '../task/application/task-verification-application.ts';
import { WORKSPACE_APPLICATION, WORKSPACE_QUERY, WORKSPACE_TASK_SUPPORT } from '../workspace/module.ts';
import { reviewSignals } from './application/review-signals.ts';
import { findTaskChangeCommitsFromStore } from './infrastructure/task-change-commits.ts';
import { createPreferencesApplication } from './application/preferences-application.ts';
import { createWorkbenchApplication } from './application/workbench-application.ts';
import { createWorkbenchHttpContribution } from './interfaces/http/workbench-http.ts';
import { createWorkbenchCliContributions } from './interfaces/cli/workbench-cli.ts';
export const WORKBENCH_APPLICATION = 'workbench.application';
export function createWorkbenchModule(dataRoot: () => string, verifyWebOrigin: () => Promise<string | null>, connect: () => Promise<AssistantPort>,
  inspectCommits: (root: string, taskId: string) => { status: string; commits: {repositoryId:string;hash:string}[] },
  inspectVerificationDigest?: (root: string, taskId: string) => string | undefined) {
  return Object.freeze({
    id: 'workbench',
    requires: [TASK_QUERY_APPLICATION, TASK_WORK_CONTEXT_APPLICATION, WORKSPACE_APPLICATION, WORKSPACE_QUERY, WORKSPACE_TASK_SUPPORT],
    create(requires: Record<string, any>) {
      const taskQuery = requires[TASK_QUERY_APPLICATION];
      const workspace = requires[WORKSPACE_QUERY];
      const store = requires[WORKSPACE_TASK_SUPPORT];
      const tasks = Object.freeze({ inspect: taskQuery.inspectTaskSummaryView, list: taskQuery.queryTasks });
      const preferences = createPreferencesApplication({
        store: { runWorkspaceSqliteRead: store.runWorkspaceSqliteRead, runWorkspaceTransaction: store.runWorkspaceTransaction },
        tasks: { inspect: taskQuery.inspectTaskSummaryView, titles: taskQuery.readTaskTitles },
        workspace: { get: workspace.getWorkspace, projects: workspace.readProjectRegistryRecord },
      });
      const application = Object.freeze({ ...preferences, ...createWorkbenchApplication({
        preferences: { inspectWorkbenchPreferences: preferences.inspectWorkbenchPreferences },
        workContext: requires[TASK_WORK_CONTEXT_APPLICATION],
        tasks,
        projects: workspace.readProjectRegistryRecord,
      }) });
      const signals = reviewSignals();
      const makeGoals = (root: () => string, bot?:string) => createDevelopmentWorkbench(root, ({ workspaceId, taskId }) => {
        const source = requires[WORKSPACE_APPLICATION].resolveRegisteredWorkspace(workspaceId);
        const { record } = tasks.inspect(source.rootPath, taskId);
        return { workspaceName: source.workspace.workspace.name, title: record.title, status: record.status };
      }, workspaceId => {
        const source = requires[WORKSPACE_APPLICATION].resolveRegisteredWorkspace(workspaceId);
        try {
          if (!lstatSync(source.rootPath).isDirectory()) throw new Error();
          const canonicalRoot = realpathSync.native(source.rootPath);
          // A registered root can be below a host alias such as /var on macOS.
          // Confirm its identity again at that real root before reading any material.
          if (canonicalRoot !== source.rootPath
            && workspace.getWorkspace(canonicalRoot, { requireRootProof: true }).workspace.id !== workspaceId) throw new Error();
          return canonicalRoot;
        } catch {
          throw materialError('workspace_unavailable', '资料工作空间的真实目录当前无法核实。', 409);
        }
      }, () => {
        const seen = new Map<string, string>();
        for (const entry of requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces ?? []) {
          const id = entry.workspace?.id;
          const name = entry.workspace?.name;
          if (typeof id === 'string' && typeof name === 'string' && !seen.has(id)) {
            seen.set(id, name);
          }
        }
        if (bot) {
          if (seen.has(bot)) throw Error("助手与工作空间身份冲突。");
          seen.set(bot,botWorkspaceName);
        }
        return Array.from(seen, ([id, name]) => ({ id, name }));
      }, dataRoot, ({workspaceId,taskId}) => {
        const source = requires[WORKSPACE_APPLICATION].resolveRegisteredWorkspace(workspaceId);
        const read = inspectCommits(source.rootPath,taskId);
        if (read.status==='complete' && !read.commits.length) {
          const recovered = findTaskChangeCommitsFromStore(source.rootPath,taskId,{
            readTask:taskQuery.readTask,
            readProjectRegistryRecord:workspace.readProjectRegistryRecord,
            resolveSourceRoot:workspace.resolveSourceRoot,
            runWorkspaceSqliteRead:store.runWorkspaceSqliteRead,
          });
          if (recovered.length) return {complete:true,commits:recovered};
        }
        return {complete:read.status==='complete',commits:read.commits.map(({repositoryId,hash})=>({repositoryId,hash}))};
      }, (workspaceId, taskId) => {
        const source = requires[WORKSPACE_APPLICATION].resolveRegisteredWorkspace(workspaceId);
        return inspectVerificationDigest?.(source.rootPath, taskId);
      }, signals, bot);
      const development = makeGoals(dataRoot);
      const options = [() => requires[WORKSPACE_APPLICATION]
        .listRegisteredWorkspaces().workspaces.filter((entry:any) => entry.status === 'ready').map((entry:any) => entry.workspace?.id).filter(Boolean),connect,
        () => Object.fromEntries(requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces
          .filter((entry:any)=>entry.workspace?.id && entry.status === 'ready').map((entry:any)=>[entry.workspace.id,entry.workspace.name])),
        () => Object.fromEntries(requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces
          .filter((entry:any)=>entry.workspace?.id && entry.status === 'ready' && typeof entry.workspace.description === 'string')
          .map((entry:any)=>[entry.workspace.id,entry.workspace.description.slice(0,240)]))] as const;
      const limit = botCapacity();
      const connectBot = async () => scheduledPort(await connect(), limit);
      let plans: Plans;
      const readDirectory = assistantDirectory();
      const bots = botInstances(dataRoot,(root,id)=>{
        const goals = makeGoals(root,id);
        return { goals, assistant:createBotV2(id,root,goals,() => [...options[0](),id],async () => {
          const port = await connectBot();
          const workspaceDirectory = readDirectory(requires[WORKSPACE_APPLICATION].listRegisteredWorkspaces().workspaces);
          workspaceDirectory[id] = {name: botWorkspaceName};
          return { ...port, plans: planChat(plans, id), workspaceDirectory };
        },
          () => ({...options[2](),[id]:botWorkspaceName}),
          () => ({...options[3](),[id]:'仅处理通用调研、助手目标管理和回执汇总，不能代查其他工作空间。'})) };
      },connectBot);
      const plansChanged = signals.register('editable-plan', '本机有可编辑的全局或当前助手计划', (scope, instance) => {
        if (!development.desktopStatus(scope)) return;
        return plans.hasEditable(instance);
      });
      plans = localPlans(dataRoot, bots, options[2], connectBot, planInputs(
        scope => requires[WORKSPACE_APPLICATION].resolveRegisteredWorkspace(scope),
        root => tasks.list(root, { status: 'open', pageSize: '100' })), Date.now, plansChanged);
      let unsubscribeVerification: (() => void) | undefined;
      const background = { ...bots,
        start() {
          if (!unsubscribeVerification) {
            unsubscribeVerification = subscribeTaskVerificationRecorded(({ targetRoot, taskId }) => {
              try {
                const ws = workspace.getWorkspace(targetRoot, { requireRootProof: true });
                const workspaceId = ws?.workspace?.id;
                if (workspaceId) bots.notifyVerificationRecorded(workspaceId, taskId);
              } catch {
                /* Ignore unregistered workspaces or transient lookup errors. */
              }
            });
          }
          bots.start();
          plans.start();
        },
        stop() {
          unsubscribeVerification?.();
          unsubscribeVerification = undefined;
          plans.stop();
          bots.stop();
        },
        async drain() { await Promise.all([plans.drain(), bots.drain()]); },
      };
      return Object.freeze({ provides: { [WORKBENCH_APPLICATION]: { ...application,bots: background } }, contributions: {
        http: [createWorkbenchHttpContribution(application), developmentWorkbenchHttp(development), botInstancesHttp(bots), plansHttp(plans, bots)],
        cli: [...createWorkbenchCliContributions(application), developmentWorkbenchCli(development, verifyWebOrigin)],
      } });
    },
  });
}

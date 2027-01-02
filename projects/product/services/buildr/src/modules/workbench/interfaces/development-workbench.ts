import type { createBotV2 } from '../application/bot-v2.ts';
import { createDevelopmentWorkbench, sessionTarget, workTaskError } from '../application/development-workbench.ts';
import { cindyWorkbenchAction, taskDraftUnsupported } from '../infrastructure/cindy-workbench.ts';

type Application = ReturnType<typeof createDevelopmentWorkbench>;

function workbenchFocusHref(origin: string, reference: string): string {
  const url = new URL('/development-workbench', origin);
  url.searchParams.set('focus', reference);
  return url.href;
}

function readListQuery(searchParams: URLSearchParams): Record<string, string | number> {
  const query = Object.fromEntries(searchParams);
  if (searchParams.size !== Object.keys(query).length) throw workTaskError('工作台任务查询参数不能重复。');
  const limit = query.limit;
  if (limit === undefined) return query;
  if (!/^\d+$/.test(limit)) throw workTaskError('返回数量必须是整数。');
  return { ...query, limit: Number(limit) };
}

export function developmentWorkbenchHttp(application: Application, cindy = cindyWorkbenchAction, assistant?: ReturnType<typeof createBotV2>,
  options?: { activityState: boolean }) {
  return {
    id: 'development-workbench.http',
    async handleTopLevel({ request, pathname, searchParams, trustedOrigin, webProfile, authorizeRead, authorizeWrite, authorizeMutation, readBinaryBody, readJsonBody }: any) {
      const settings = /^\/api\/v1\/development-workbench\/workspace-progression\/([a-f0-9-]{36})$/.exec(pathname);
      if (settings && !assistant) {
        if (request.method === 'GET') {
          authorizeRead();
          return { status: 200, body: application.workspaceProgression(settings[1]!) };
        }
        if (request.method === 'PUT') {
          authorizeWrite();
          const input = await readJsonBody(16384);
          return { status: 200, body: application.workspaceProgression(settings[1]!, input ?? null) };
        }
      }
      if (assistant && pathname.startsWith('/api/v1/development-workbench/assistant/')) {
        const action = pathname.slice('/api/v1/development-workbench/assistant/'.length);
        if (request.method === 'POST' && action === 'attachments') {
          authorizeMutation();
          const h=request.headers;
          if (h['content-type']!=='application/octet-stream') throw workTaskError('请上传二进制附件。');
          const type=String(h['x-attachment-type']??'');
          const max=type.startsWith('image/') ? assistant.limits.image+1024*1024 : assistant.limits.document;
          let name:string;
          try {name=decodeURIComponent(String(h['x-attachment-name']??''))}catch{throw workTaskError('附件名称无效。')}
          return {status:201,body:assistant.upload(String(h['x-attachment-id']??''),name,type,await readBinaryBody(max),Number(h['x-attachment-size']))};
        }
        if (request.method === 'GET') {
          authorizeRead();
          if (action === 'operation-receipt') {
            const id = searchParams.get('id');
            if (!id || !/^[a-f0-9-]{36}$/.test(id)) throw workTaskError('操作标识无效。');
            return {status: 200, body: { id, ...assistant.operationStatus(id) }};
          }
          if (action === 'receipt') {
            const id = searchParams.get('id');
            if (!id || id.length > 128 || searchParams.size !== 1) throw workTaskError('请提供消息标识。');
            return { status: 200, body: { id, accepted: assistant.accepted(id) } };
          }
          if (action === 'discussion-preview') {
            const message = searchParams.get('message');
            if (!message || message.length > 128 || searchParams.size !== 1) throw workTaskError('请提供消息标识。');
            return { status: 200, body: assistant.discussionPreview(message) };
          }
          if (action === 'attachment') return {status:200,body:assistant.attachment(searchParams.get('message')??'',Number(searchParams.get('index')??-1))};
          if (action === 'history') {
            const input = Object.fromEntries(searchParams);
            return { status: 200, body: application.history({ ...input,
              limit: input.limit === undefined ? undefined : Number(input.limit),
              cursor: input.cursor === undefined ? undefined : Number(input.cursor) }) };
          }
          if (action === 'timeline') {
            const goal = searchParams.get('goal');
            const before = Number(searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
            if (!goal || goal.length > 128 || !Number.isSafeInteger(before) || before < 1)
              throw workTaskError('目标或历史位置无效。');
            return { status: 200, body: assistant.timeline(goal, before) };
          }
          if (action === 'location') {
            const goal = searchParams.get('goal');
            const id = searchParams.get('id');
            if (searchParams.size !== 1 || !(goal || id) || (goal || id)!.length > 128)
              throw workTaskError('请提供一个目标或消息标识。');
            return { status: 200, body: { location: assistant.location(goal ? { goal } : { id: id! }) } };
          }
          if (action === 'cache-totals') return { status: 200, body: assistant.cacheTotals() };
          if (action === 'diagnostics' || action === 'usage') {
            const range = searchParams.get('range') ?? '7d';
            if (range !== '1h' && range !== 'today' && range !== '7d') throw workTaskError('请选择最近一小时、今天或最近七天。');
            return {status:200,body:action === 'usage' ? assistant.usageReport(range) : assistant.diagnostics(range)};
          }
          if (action === 'task-search') {
            const query = searchParams.get('query')?.trim();
            const workspace = searchParams.get('workspace') ?? undefined;
            if (!query || query.length > 200 || (workspace !== undefined && (!workspace || workspace.length > 128)) ||
                searchParams.size !== (workspace ? 2 : 1)) throw workTaskError('任务搜索条件无效。');
            return { status: 200, body: await assistant.searchTasks(query, workspace) };
          }
          if (action === 'bindings') return { status:200, body:assistant.bindings() };
          if (action === 'sources') return { status:200, body:assistant.sources(searchParams.get('id') ?? '') };
          if (action === 'choices') return { status:200, body:await assistant.choices() };
          if (action === 'activity') {
            const revision = searchParams.get('revision');
            if (!revision || !/^[a-f0-9-]{36}$/.test(revision)) throw workTaskError('活动版本无效。');
            const abort = new AbortController();
            const close = () => abort.abort();
            request.socket.once('close', close);
            try {
              const activity = await assistant.waitForActivity(revision, abort.signal);
              if (activity.changed && options?.activityState && searchParams.get('includeState') === '1') {
                // Coalesce synchronous phase transitions and the commit after generation.
                await new Promise<void>(resolve => setImmediate(resolve));
                if (!abort.signal.aborted) {
                  authorizeRead();
                  return { status: 200, body: { ...activity, state: await assistant.displayView() } };
                }
              }
              return { status: 200, body: activity };
            } finally {
              request.socket.off('close', close);
            }
          }
          if (action === 'state') {
            const before = searchParams.has('before') ? Number(searchParams.get('before')) : undefined;
            if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0)) throw workTaskError('请提供有效的历史位置。');
            return { status:200, body:await assistant.displayView(before) };
          }
        } else if (request.method === 'POST') {
          authorizeWrite();
          if (action === 'reconcile-handoff') {
            const input = await readJsonBody(512);
            return {status: 200, body: assistant.reconcileHandoff(input?.id)};
          }
          if (action === 'assistant-model') return { status:200, body:await assistant.selectAssistant(await readJsonBody(8192)) };
          if (action === 'executor-model') return { status:200, body:await assistant.selectExecutor(await readJsonBody(8192)) };
          if (action === 'task-model') return { status:200, body:await assistant.selectTaskModel(await readJsonBody(8192)) };
          if (action === 'turn-model') return { status:200, body:await assistant.modelForTurn(await readJsonBody(131072)) };
          if (action === 'messages') return { status:202, body:assistant.accept(await readJsonBody(17*1024*1024)) };
          if (['restore', 'control', 'discard', 'discussion'].includes(action)) {
            const input = await readJsonBody(action === 'discard' ? 512 : action === 'restore' ? 4096 : 131072);
            const perform = async () => action === 'discard' ? assistant.discard(String(input.id))
              : action === 'discussion' ? assistant.discuss(input)
              : action === 'restore' ? assistant.restore(input) : assistant.control(input);
            const id = request.headers?.['x-buildr-operation'];
            return {status: 200, body: id === undefined ? await perform() : await assistant.operation(id, action, perform)};
          }
        }
        return null;
      }
      if (pathname === '/api/v1/development-workbench/formal-task-links' && request.method === 'GET') {
        authorizeRead();
        if (searchParams.size !== 2) throw workTaskError('请提供一个工作空间和一个正式任务编码。');
        return { status: 200, body: application.related(Object.fromEntries(searchParams)) };
      }
      if (pathname === '/api/v1/development-workbench/focus' && request.method === 'GET') {
        authorizeRead();
        const reference = searchParams.get('reference');
        if (searchParams.size === 1 && reference) return { status: 200, body: application.locate(reference) };
        const id = searchParams.get('id');
        const status = searchParams.get('status');
        const q = searchParams.get('q');
        const workspace = searchParams.get('workspace');
        const allowedKeys = new Set([id ? 'id' : 'reference', 'status', ...(q !== null ? ['q'] : []), ...(workspace !== null ? ['workspace'] : [])]);
        const keys = [...searchParams.keys()] as string[];
        if (Boolean(id) === Boolean(reference) || !status || searchParams.size !== allowedKeys.size
          || keys.some(key => !allowedKeys.has(key))) {
          throw workTaskError('需要一个工作台任务标识或引用及其筛选条件。');
        }
        const target = reference ? { reference } : { id: id! };
        return { status: 200, body: application.locateInList(target, {
          status,
          ...(q !== null ? { q } : {}),
          ...(workspace !== null ? { workspace } : {}),
        }) };
      }
      if (pathname === '/api/v1/development-workbench/cindy/buddies' && request.method === 'GET') {
        authorizeRead();
        if (searchParams.size) throw workTaskError('伙伴入口不接受查询参数。');
        return { status: 200, body: await cindy('buddies', undefined, webProfile) };
      }
      const materialRoute = pathname.match(/^\/api\/v1\/development-workbench\/tasks\/([a-f0-9-]{36})\/materials\/([a-f0-9-]{36})$/);
      if (materialRoute && request.method === 'GET') {
        authorizeRead();
        if (searchParams.size) throw workTaskError('资料预览不接受查询参数。');
        return { status: 200, body: application.readMaterial(materialRoute[1], materialRoute[2]) };
      }
      const sessionsRoute = pathname.match(/^\/api\/v1\/development-workbench\/tasks\/([a-f0-9-]{36})\/cindy\/sessions$/);
      if (sessionsRoute && request.method === 'GET') {
        authorizeRead();
        if (searchParams.size) throw workTaskError('会话列表不接受查询参数。');
        const { executionSessions } = application.read(sessionsRoute[1]);
        if (!executionSessions?.length) return { status: 200, body: { sessions: [] } };
        const targets = executionSessions.map(({ sessionId, deviceId }) => ({ sessionId, deviceId }));
        return { status: 200, body: await cindy('sessions', { targets }, webProfile) };
      }
      const cindyRoute = pathname.match(/^\/api\/v1\/development-workbench\/tasks\/([a-f0-9-]{36})\/cindy\/(open|draft)$/);
      if (cindyRoute && request.method === 'POST') {
        authorizeWrite();
        if (searchParams.size) throw workTaskError('会话操作不接受查询参数。');
        const input = await readJsonBody(4096) as Record<string, unknown> | null;
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw workTaskError('会话参数无效。');
        const task = application.read(cindyRoute[1]);
        if (cindyRoute[2] === 'open') {
          if (Object.keys(input).some(key => key !== 'sessionId' && key !== 'deviceId')) throw workTaskError('会话参数无效。');
          const session = task.executionSessions?.find(item => item.sessionId === input.sessionId
            && (item.deviceId ?? 'local') === (input.deviceId ?? 'local'));
          if (!session) throw workTaskError('该会话没有关联到这项工作。', 404);
          return { status: 200, body: await cindy('open', { sessionId: session.sessionId, deviceId: session.deviceId }, webProfile) };
        }
        const { buddyId } = input;
        if (Object.keys(input).some(key => key !== 'buddyId')
          || (Object.hasOwn(input, 'buddyId') && (typeof buddyId !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/.test(buddyId)))) {
          throw workTaskError('需要选择有效的 Cindy 伙伴。');
        }
        const reference = application.referenceFor(task.id);
        const draft = {
          title: task.title.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim(),
          reference, href: workbenchFocusHref(trustedOrigin, reference),
          ...(typeof buddyId === 'string' ? { buddyId } : {}),
        };
        try {
          return { status: 200, body: await cindy('task-draft', {
            ...draft, ...(task.registeredFrom ? { registeredFrom: task.registeredFrom } : {}),
          }, webProfile) };
        } catch (cause) {
          if (task.registeredFrom || (cause as { code?: string } | null)?.code !== taskDraftUnsupported) throw cause;
        }
        // The old bridge accepts only an explicit user-selected recipient.
        if (typeof buddyId === 'string') return { status: 200, body: await cindy('draft', draft, webProfile) };
        const list = await cindy('buddies', undefined, webProfile) as { buddies: unknown };
        return { status: 200, body: { requiresBuddySelection: true, buddies: list.buddies } };
      }
      const statusRoute = pathname.match(/^\/api\/v1\/development-workbench\/tasks\/([a-f0-9-]{36})\/status$/);
      if (statusRoute && request.method === 'PATCH') {
        authorizeWrite();
        if (searchParams.size) throw workTaskError('只有工作台任务列表接受查询参数。');
        return { status: 200, body: application.changeStatus(statusRoute[1], await readJsonBody(131072)) };
      }
      const route = pathname.match(/^\/api\/v1\/development-workbench\/tasks(?:\/([a-f0-9-]{36}))?$/);
      if (!route) return null;
      const [, id] = route;
      const withHistory = id && request.method === 'GET' && searchParams.size === 1 && searchParams.get('history') === '1';
      if (!withHistory && (id || request.method !== 'GET') && searchParams.size) throw workTaskError('只有工作台任务列表接受查询参数。');
      if (request.method === 'GET') {
        authorizeRead();
        if (!id) return { status: 200, body: application.list(readListQuery(searchParams)) };
        const task = withHistory ? application.readDetail(id) : application.read(id);
        return { status: 200, body: { ...task, href: workbenchFocusHref(trustedOrigin, application.referenceFor(task.id)) } };
      }
      if ((!id && request.method === 'POST') || (id && request.method === 'PATCH')) {
        authorizeWrite();
        const input = await readJsonBody(131072);
        if (!id) return { status: 201, body: application.create(input) };
        const association = input?.addExecutionSession;
        if (association && typeof association === 'object' && !Array.isArray(association) && !Object.hasOwn(association, 'label')) {
          if (Object.keys(association).some(key => key !== 'sessionId' && key !== 'deviceId') || input.removeExecutionSession !== undefined) {
            throw workTaskError('执行会话参数无效。');
          }
          const task = application.read(id);
          if (task.revision !== input.expectedRevision) throw workTaskError('任务已变化，请重新读取。', 409);
          const target = sessionTarget(association);
          const existing = task.executionSessions?.find(item =>
            item.sessionId === target.sessionId && (item.deviceId ?? 'local') === (target.deviceId ?? 'local'));
          if (existing?.customLabel) {
            return { status: 200, body: application.update(id, { ...input, addExecutionSession: existing }) };
          }
          const reply = await cindy('sessions', { targets: [target], titleOnly: true }, webProfile).catch(() => undefined) as {
            sessions?: Array<{ sessionId?: string; deviceId?: string; available?: boolean; title?: string }>;
          } | undefined;
          const observed = Array.isArray(reply?.sessions) && reply.sessions.length === 1 ? reply.sessions[0] : undefined;
          const title = observed?.available === true && observed.sessionId === target.sessionId && observed.deviceId === target.deviceId
            && typeof observed.title === 'string' ? observed.title.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 160) : '';
          if (!title) throw workTaskError('未能读取 Cindy 会话标题，请填写显示名后保存。', 409);
          return { status: 200, body: application.update(id, { ...input, addExecutionSession: { ...target, label: title } }) };
        }
        return { status: 200, body: application.update(id, input) };
      }
      return null;
    },
  };
}

export function developmentWorkbenchCli(application: Application, verifyWebOrigin: () => Promise<string | null>) {
  return {
    key: 'development-workbench', surface: 'agent-machine',
    summary: '读取或维护本机开发工作台用户任务，与网页共用记录。',
    help: [
      'Usage: buildr development-workbench list [--input <JSON>] [--json]',
      '       buildr development-workbench history [--input <JSON>] [--json]',
      'history: {goal?, conversation?, workspace?, q?, cursor?, limit?: 1–50}。只读查询已归档执行的要求、分工和回报，按收取顺序由新到旧，原条件带 nextCursor 续查。',
      '       buildr development-workbench read <id|工作台链接|buildr-workbench://...> [--json]',
      '       buildr development-workbench reference <id> [--link] [--json]',
      '       buildr development-workbench related --input <JSON> [--json]',
      '       buildr development-workbench create --input <JSON> [--json]',
      '       buildr development-workbench update <id> --input <JSON> [--json]',
      '       buildr development-workbench change-status <id> --input <JSON> [--json]',
      'list: {workspace?: "all"|"unassigned"|<workspaceId>, q?, status?: "todo"|"active"|"review"|"completed"|"abandoned"|"open"|"live"|"ready"|"all", limit?: 1–100, cursor?}',
      'reference: 只读返回已有任务的 {id, reference}。--link 核对当前配置的运行实例，并返回可供 Cindy 使用的 href。',
      'create: {title, expected, status?: "todo"|"active", workspaceIds?: [<workspaceId>, ...], registeredFrom?: {sessionId, deviceId?}, requestId?}; registeredFrom 仅登记创建者已核实的 Cindy 伙伴会话。默认待办，原创建请求重试沿用 requestId。expected 写用户目标与验收通过口径，不写内部技能或流程套话。',
      'update: {expectedRevision, title?, expected?, progress?, nextStep?, attention?: {kind:"acceptance"|"decision", reason}|null, status?: "active"|"completed"|"abandoned", result?: {summary}, workspaceIds?: [<workspaceId>, ...], addLink?: {label, href}, addExecutionSession?: {label, sessionId, deviceId?, customLabel?}, removeExecutionSession?: {sessionId, deviceId?}, addFormalTask?: {workspaceId, taskId}, removeFormalTask?: {workspaceId, taskId}}',
      '字段写入规范：progress 与 nextStep 维护当前态快照（2–4 句日常人话，更新时覆写收敛，不无限追加历史流水；提交号、作业号、详细测试数等工程明细留在任务资料或正式任务中）。',
      '任务资料：update 使用当前 expectedRevision，逐项提交 addMaterial: {workspaceId, path, label, description?}、editMaterial: {id, label, description?} 或 removeMaterial: <material-id>。同主题迭代优先原位更新文件并复用已有资料关联（配合 editMaterial 更新用途或 removeMaterial 清理过时项），避免每次部署重复平铺新卡片。',
      'change-status: 显式手动修改状态，输入 {expectedRevision, status: "todo"|"active"|"acceptance"|"decision"|"completed"|"abandoned", reason?}。待验收、需决策、完成和取消须提供对应说明；任务重新打开时保留已有结论。',
      '资料来源须为已登记工作空间 .buildr/local/artifacts/ 下的相对路径，支持 Markdown、SQL、.txt。read 返回 materials 的关联 ID，解除关联保留原文件。',
      'related: {workspaceId, taskId}；按已核实的正式任务查询关联工作台。详情的 formalTasks 包含当前来源名称和状态或不可访问原因。',
      '同一设备与会话标识重加可更新离线备用名称，customLabel: true 设为显式显示名，false 恢复默认。removeExecutionSession 仅解除任务关联，会话历史保留。证据及历史链接使用 addLink。',
      'live 为仍需推进的活跃目标，ready 为待交付，completed 不含取消，all 包含取消。交付时间、方式和版本见 deliveryFact。review 是进行中任务的待处理视图（含待验收 acceptance 与需决策 decision）。结束须显式写入结论或取消原因。按标题或描述先定位准确任务，再读取版本。',
      '使用同一 Buildr 应用配置。预览的 CLI 可通过 BUILDR_APP_DATA_DIR 指向预览数据目录。',
    ],
    match: ({ domain }: { domain: string }) => domain === 'development-workbench',
    async run(_runtime: unknown, context: { argv: string[] }) {
      const [action = 'list', ...args] = context.argv.slice(3);
      if (args.at(-1) === '--json') args.pop();
      let result;
      if (action === 'list' && (!args.length || (args.length === 2 && args[0] === '--input'))) {
        result = application.list(args.length ? parseInput(args[1]) : {});
      }
      else if (action === 'history' && (!args.length || (args.length === 2 && args[0] === '--input'))) result = application.history(args.length ? parseInput(args[1]) : {});
      else if (action === 'related' && args.length === 2 && args[0] === '--input') result = application.related(parseInput(args[1]));
      else if (action === 'read' && args.length === 1) result = application.read(args[0]);
      else if (action === 'reference' && (args.length === 1 || (args.length === 2 && args[1] === '--link'))) {
        const task = application.readReference(args[0]);
        if (args[1] === '--link') {
          const origin = await verifyWebOrigin();
          if (!origin) {
            throw Object.assign(new Error('无法核实当前配置的 Buildr Web 实例。请核对运行实例和应用数据目录，或单独请求任务引用。'), {
              code: 'development_workbench_instance_unavailable',
            });
          }
          result = { ...task, href: workbenchFocusHref(origin, task.reference) };
        } else {
          result = task;
        }
      }
      else if (action === 'create' && args.length === 2 && args[0] === '--input') result = application.create(parseInput(args[1]));
      else if (action === 'update' && args.length === 3 && args[1] === '--input') result = application.update(args[0], parseInput(args[2]));
      else if (action === 'change-status' && args.length === 3 && args[1] === '--input') result = application.changeStatus(args[0], parseInput(args[2]));
      else throw workTaskError('请使用 buildr help development-workbench 查看工作台命令和参数。');
      console.log(JSON.stringify(result, null, 2));
      return result;
    },
  };
}

function parseInput(value: string): unknown {
  try { return JSON.parse(value); }
  catch { throw workTaskError('--input 必须为有效 JSON。'); }
}

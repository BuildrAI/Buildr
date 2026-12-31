import type { Bots } from '../application/bot-instances.ts';
import { workTaskError } from '../application/development-workbench.ts';
import { developmentWorkbenchHttp } from './development-workbench.ts';

const base = '/api/v1/agent-bot-v2/instances';
export function botInstancesHttp(bots: Bots) {
  return {
    id: 'agent-bot-v2.http',
    async handleTopLevel(ctx: Parameters<ReturnType<typeof developmentWorkbenchHttp>['handleTopLevel']>[0]) {
      const { request, pathname } = ctx;
      if (pathname === base) {
        if (request.method === 'GET') {
          ctx.authorizeRead();
          const ids = bots.list();
          return { status: 200, body: {
            ids,
            ...(ctx.searchParams.has('retirements') ? { retirements:bots.records() } : {}),
            ...(ctx.searchParams.get('alerts') === '1' ? { alerts: bots.alertHeads(ids) } : {}),
            ...(ctx.searchParams.get('discussions') === '1' ? { discussions: bots.discussions(ids) } : {}),
          } };
        }
        if (request.method === 'POST') {
          ctx.authorizeWrite();
          const input = await ctx.readJsonBody(256);
          if (!input || Object.keys(input).length !== 1) throw workTaskError('请提供助手实例标识。');
          return { status: 201, body: bots.create(input.id) };
        }
        return null;
      }
      if (!pathname.startsWith(base + '/')) return null;
      const deletion = /^([a-f0-9-]{36})\/deletion$/.exec(pathname.slice(base.length + 1));
      if (deletion) {
        const id = deletion[1]!;
        if (request.method === 'GET') {
          ctx.authorizeRead();
          return {status:200,body:bots.status(id)};
        }
        if (request.method !== 'POST') return null;
        ctx.authorizeWrite();
        return {status:200,body:await bots.deletion(id,await ctx.readJsonBody(1024*1024))};
      }
      const match =
        /^([a-f0-9-]{36})\/((?:assistant\/[^/]+|tasks(?:\/[a-f0-9-]{36}(?:\/status|\/materials\/[a-f0-9-]{36})?)?))$/.exec(
          pathname.slice(base.length + 1),
        );
      if (!match) return null;
      // Resolve only after the same authorization that protects the underlying action.
      if (request.method === 'GET') ctx.authorizeRead();
      else if (request.method === 'POST' && match[2] === 'assistant/attachments') ctx.authorizeMutation();
      else ctx.authorizeWrite();
      if (request.method === 'POST' && match[2] === 'tasks') throw workTaskError('请在主聊中交办目标。', 405);
      const { goals, assistant } = bots.open(match[1]!);
      const handler = developmentWorkbenchHttp(goals, undefined, assistant, { activityState: true });
      const handle = () => handler.handleTopLevel({ ...ctx, pathname: '/api/v1/development-workbench/' + match[2] });
      return request.method === 'GET' ? handle() : bots.writing(match[1]!,handle);
    },
  };
}

import type { Plans } from '../application/local-plans.ts';
import type { Bots } from '../application/bot-instances.ts';
import type { developmentWorkbenchHttp } from './development-workbench.ts';

export function plansHttp(plans: Plans, bots: Bots) {
  return {
    id: 'local-plans.http',
    async handleTopLevel(ctx: Parameters<ReturnType<typeof developmentWorkbenchHttp>['handleTopLevel']>[0]) {
      const match = /^\/api\/v1\/(?:agent-bot-v2\/instances\/([a-f0-9-]{36})\/)?plans$/.exec(ctx.pathname);
      if (!match) return null;
      const owner = match[1];
      if (ctx.request.method === 'GET') {
        ctx.authorizeRead();
        if (owner) bots.open(owner);
        const id = ctx.searchParams.get('id');
        const body = id
          ? plans.detail(id, owner)
          : ctx.searchParams.has('models')
            ? await plans.models()
            : { ...plans.context(), plans: plans.list(owner), owners: owner ? [owner] : bots.list() };
        return { status: 200, body };
      }
      if (ctx.request.method !== 'POST') return null;
      ctx.authorizeWrite();
      if (owner) bots.open(owner);
      const input = await ctx.readJsonBody(32768);
      return {
        status: 200,
        body: input?.action === 'preview' ? plans.preview({ ...input, owner }) : plans.mutate(input, owner),
      };
    },
  };
}

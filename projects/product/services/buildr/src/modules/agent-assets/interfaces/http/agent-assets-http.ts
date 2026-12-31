import { AGENT_ASSETS_HTTP_OPERATIONS, AGENT_ASSETS_HTTP_SCHEMAS, validateAgentAssetsHttp } from './agent-assets-http-contracts.ts';

const operation = (id: any) => AGENT_ASSETS_HTTP_OPERATIONS.find((item: any) => item.id === id);

export function createAgentAssetsHttpContribution(application: any): any  {
  function request(operationId: any, body: any): any  {
    const item = operation(operationId);
    if (!item) throw new Error(`Agent Assets HTTP operation is missing: ${operationId}`);
    return validateAgentAssetsHttp(item.requestSchemaId, body, operationId);
  }

  function success(operationId: any, body: any): any  {
    const item = operation(operationId);
    if (!item) throw new Error(`Agent Assets HTTP operation is missing: ${operationId}`);
    return validateAgentAssetsHttp(item.successSchemaId, body, operationId, 'response');
  }

  return Object.freeze({
    id: 'agent-assets.http',
    async handle({ request: httpRequest, suffix, searchParams, root, authorizeWrite, readJsonBody }: any): Promise<any>  {
      if (httpRequest.method === 'GET' && suffix === '/agent-assets/effective-skills') {
        for (const _key of searchParams.keys()) request('agent-assets.effective-skills.list', { [_key]: searchParams.get(_key) });
        request('agent-assets.effective-skills.list', {});
        return { status: 200, body: success('agent-assets.effective-skills.list', application.listEffectiveSkills(root)) };
      }
      const openEffective = suffix.match(/^\/agent-assets\/effective-skills\/([^/]+)\/open$/);
      if (httpRequest.method === 'POST' && openEffective) {
        authorizeWrite();
        for (const _key of searchParams.keys()) request('agent-assets.effective-skills.open', { [_key]: searchParams.get(_key) });
        request('agent-assets.effective-skills.open', await readJsonBody());
        return { status: 200, body: success('agent-assets.effective-skills.open', await application.openEffectiveSkill(root, decodeURIComponent(openEffective[1]))) };
      }
      const effectiveMatch = suffix.match(/^\/agent-assets\/effective-skills\/([^/]+)(\/file)?$/);
      if (httpRequest.method === 'GET' && effectiveMatch) {
        const id = decodeURIComponent(effectiveMatch[1]);
        if (effectiveMatch[2]) {
          for (const key of searchParams.keys()) {
            if (key !== 'file' || searchParams.getAll(key).length !== 1) request('agent-assets.effective-skills.file', { [key]: searchParams.get(key) });
          }
          const input = request('agent-assets.effective-skills.file', { id, path: searchParams.get('file') || 'SKILL.md' });
          return { status: 200, body: success('agent-assets.effective-skills.file', application.effectiveSkillFile(root, input.id, input.path)) };
        }
        for (const key of searchParams.keys()) request('agent-assets.effective-skills.detail', { [key]: searchParams.get(key) });
        request('agent-assets.effective-skills.detail', { id });
        return { status: 200, body: success('agent-assets.effective-skills.detail', application.effectiveSkillDetail(root, id)) };
      }
      if (httpRequest.method === 'GET' && suffix === '/agent-assets/skills') {
        request('agent-assets.skills.list', {});
        return { status: 200, body: success('agent-assets.skills.list', application.listSkills(root)) };
      }
      if (httpRequest.method === 'GET' && suffix === '/agent-assets/skill-candidates') return { status: 200, body: success('agent-assets.skills.candidates', application.skillRegistrationCandidates(root)) };
      if (httpRequest.method === 'POST' && suffix === '/agent-assets/skills') {
        authorizeWrite();
        return { status: 200, body: success('agent-assets.skills.register', application.registerLocalSkill(root, request('agent-assets.skills.register', await readJsonBody()))) };
      }
      const openSource = suffix.match(/^\/agent-assets\/skills\/([^/]+)\/open$/);
      if (httpRequest.method === 'POST' && openSource) {
        authorizeWrite();
        request('agent-assets.skills.open', await readJsonBody());
        return { status: 200, body: success('agent-assets.skills.open', await application.openSkillSource(root, decodeURIComponent(openSource[1]))) };
      }
      const removal = suffix.match(/^\/agent-assets\/skills\/([^/]+)\/removal$/);
      if (httpRequest.method === 'GET' && removal) return { status: 200, body: success('agent-assets.skills.removal', application.skillRemoval(root, decodeURIComponent(removal[1]))) };
      const removeSkill = suffix.match(/^\/agent-assets\/skills\/([^/]+)$/);
      if (httpRequest.method === 'DELETE' && removeSkill) {
        authorizeWrite();
        return { status: 200, body: success('agent-assets.skills.remove', application.removeRegisteredSkill(root, decodeURIComponent(removeSkill[1]), request('agent-assets.skills.remove', await readJsonBody()))) };
      }
      const skillMatch = suffix.match(/^\/agent-assets\/skills\/([^/]+)(\/file)?$/);
      if (httpRequest.method === 'GET' && skillMatch) {
        const id = decodeURIComponent(skillMatch[1]);
        if (skillMatch[2]) {
          const input = request('agent-assets.skills.file', { id, path: searchParams.get('file') || 'SKILL.md' });
          return { status: 200, body: success('agent-assets.skills.file', application.skillFile(root, input.id, input.path)) };
        }
        request('agent-assets.skills.detail', { id });
        return { status: 200, body: success('agent-assets.skills.detail', application.skillDetail(root, id)) };
      }
      if (httpRequest.method === 'GET' && suffix === '/agent-assets') {
        request('agent-assets.inventory', {});
        return { status: 200, body: success('agent-assets.inventory', application.listAgentAssets(root)) };
      }
      return null;
    },
    operations: AGENT_ASSETS_HTTP_OPERATIONS,
    schemas: AGENT_ASSETS_HTTP_SCHEMAS,
  });
}

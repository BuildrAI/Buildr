import { compileJsonSchemaCatalog } from '../../../../infrastructure/contracts/json-schema-validator.ts';

const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';
const ROOT = 'https://schemas.buildr.ai/http/agent-assets';
const text: any = { type: 'string', minLength: 1 };
const closed = (properties: any, required: any = []) => ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) });
const schema = (id: any, title: any, body: any) => Object.freeze({ $schema: DRAFT_2020_12, $id: `${ROOT}/${id}/v1`, title, ...body });

const nullableText = { type: ['string', 'null'] };
const skillSummary = closed({ id: text, title: text, description: { type: 'string' }, sourceLabel: text,
  sourcePath: nullableText, sourceReference: nullableText, enabled: { type: 'boolean' }, required: { type: 'boolean' }, contentIssue: nullableText },
  ['id', 'title', 'description', 'sourceLabel', 'sourcePath', 'sourceReference', 'enabled', 'required', 'contentIssue']);
const skillFileEntry = closed({ path: text, size: { type: 'number' }, readable: { type: 'boolean' }, reason: nullableText }, ['path', 'size', 'readable', 'reason']);
const effectiveSkillScope = { enum: ['workspace', 'user'] };
const effectiveSkillRoot = { enum: ['.agents/skills', '.claude/skills'] };
const effectiveSkillOwnership = { enum: ['buildr-managed', 'external'] };
const effectiveSkillStatus = { enum: ['normal', 'modified', 'conflict'] };
const effectiveSkillSummary = closed({
  entryId: text,
  id: text,
  title: text,
  description: { type: 'string' },
  scope: effectiveSkillScope,
  primaryRoot: effectiveSkillRoot,
  runtimeRoots: { type: 'array', minItems: 1, items: effectiveSkillRoot },
  runtimePath: text,
  locationPath: text,
  resolvedPath: text,
  isSymlink: { type: 'boolean' },
  ownership: effectiveSkillOwnership,
  status: effectiveSkillStatus,
  statusReason: nullableText,
  registeredInWorkspace: { type: 'boolean' },
  contentIssue: nullableText,
  digest: nullableText,
  sourceWorkspaceId: nullableText,
}, [
  'entryId', 'id', 'title', 'description', 'scope', 'primaryRoot', 'runtimeRoots',
  'runtimePath', 'locationPath', 'resolvedPath', 'isSymlink', 'ownership', 'status',
  'statusReason', 'registeredInWorkspace', 'contentIssue', 'digest', 'sourceWorkspaceId',
]);

export const AGENT_ASSETS_HTTP_SCHEMAS: Readonly<Record<string, any>> = Object.freeze({
  skillOpenRequest: schema('skills/open/request', 'SkillOpenRequest', closed({})),
  skillOpenResponse: schema('skills/open/response', 'SkillOpenResponse', closed({requested:{const:true}}, ['requested'])),
  skillCandidatesRequest: schema('skills/candidates/request', 'SkillCandidatesRequest', closed({})),
  skillCandidatesResponse: schema('skills/candidates/response', 'SkillCandidatesResponse', closed({ revision: text, candidates: { type: 'array', items: closed({ id: text, path: text, description: { type: 'string' }, observation: text }, ['id', 'path', 'description', 'observation']) }, diagnostics: { type: 'array', items: text } }, ['revision', 'candidates', 'diagnostics'])),
  skillRegisterRequest: schema('skills/register/request', 'SkillRegisterRequest', closed({ revision: text, id: text, description: text, content: text, path: text, observation: text }, ['revision'])),
  skillRemoveRequest: schema('skills/remove/request', 'SkillRemoveRequest', closed({ revision: text }, ['revision'])),
  skillRemovalResponse: schema('skills/removal/response', 'SkillRemovalResponse', closed({ revision: text, removable: { type: 'boolean' }, reason: { type: 'string' }, impacts: { type: 'array', items: { type: 'object', additionalProperties: true } } }, ['revision', 'removable', 'reason', 'impacts'])),
  skillMutationResponse: schema('skills/mutation/response', 'SkillMutationResponse', closed({ id: text, revision: text, impacts: { type: 'array', items: { type: 'object', additionalProperties: true } } }, ['id', 'revision'])),
  skillsListRequest: schema('skills/list/request', 'SkillsListRequest', closed({})),
  skillsListResponse: schema('skills/list/response', 'SkillsListResponse', closed({ skills: { type: 'array', items: skillSummary } }, ['skills'])),
  skillDetailRequest: schema('skills/detail/request', 'SkillDetailRequest', closed({ id: text }, ['id'])),
  skillDetailResponse: schema('skills/detail/response', 'SkillDetailResponse', closed({ skill: skillSummary, files: { type: 'array', items: skillFileEntry }, truncated: { type: 'boolean' }, issue: nullableText }, ['skill', 'files', 'truncated', 'issue'])),
  skillFileRequest: schema('skills/file/request', 'SkillFileRequest', closed({ id: text, path: text }, ['id', 'path'])),
  skillFileResponse: schema('skills/file/response', 'SkillFileResponse', closed({ path: text, content: { type: 'string' }, readingContent: { type: 'string' }, format: { enum: ['markdown', 'text'] }, digest: text }, ['path', 'content', 'readingContent', 'format', 'digest'])),
  effectiveSkillsListRequest: schema('effective-skills/list/request', 'EffectiveSkillsListRequest', closed({})),
  effectiveSkillsListResponse: schema('effective-skills/list/response', 'EffectiveSkillsListResponse', closed({ skills: { type: 'array', items: effectiveSkillSummary }, diagnostics: { type: 'array', items: text }, observedAt: text }, ['skills', 'diagnostics', 'observedAt'])),
  effectiveSkillDetailRequest: schema('effective-skills/detail/request', 'EffectiveSkillDetailRequest', closed({ id: text }, ['id'])),
  effectiveSkillDetailResponse: schema('effective-skills/detail/response', 'EffectiveSkillDetailResponse', closed({ skill: effectiveSkillSummary, files: { type: 'array', items: skillFileEntry }, truncated: { type: 'boolean' }, issue: nullableText }, ['skill', 'files', 'truncated', 'issue'])),
  effectiveSkillFileRequest: schema('effective-skills/file/request', 'EffectiveSkillFileRequest', closed({ id: text, path: text }, ['id', 'path'])),
  effectiveSkillFileResponse: schema('effective-skills/file/response', 'EffectiveSkillFileResponse', closed({ path: text, content: { type: 'string' }, readingContent: { type: 'string' }, format: { enum: ['markdown', 'text'] }, digest: text }, ['path', 'content', 'readingContent', 'format', 'digest'])),
  effectiveSkillOpenRequest: schema('effective-skills/open/request', 'EffectiveSkillOpenRequest', closed({})),
  effectiveSkillOpenResponse: schema('effective-skills/open/response', 'EffectiveSkillOpenResponse', closed({ requested: { const: true } }, ['requested'])),
  inventoryRequest: schema('inventory/request', 'AgentAssetsInventoryRequest', closed({}, [])),
  inventoryResponse: schema('inventory/response', 'AgentAssetsInventoryResponse', closed({
    schemaVersion: { const: 'buildr.agent-assets-inventory/v1' },
    skills: { type: 'array', items: { type: 'object', additionalProperties: true } },
    commands: { type: 'array', items: { type: 'object', additionalProperties: true } },
    components: { type: 'array', items: { type: 'object', additionalProperties: true } },
    builtins: { type: 'array', items: { type: 'object', additionalProperties: true } },
    runtimeProjection: { type: 'object', additionalProperties: true },
  }, ['schemaVersion', 'skills', 'commands', 'components', 'builtins', 'runtimeProjection'])),
  mutationResponse: schema('mutation/response', 'AgentAssetsMutationResponse', closed({ operation: text, inventory: { type: 'object', additionalProperties: true } }, ['operation', 'inventory'])),
  errorResponse: schema('error/response', 'AgentAssetsErrorResponse', closed({ error: closed({ code: text, message: text, details: {} }, ['code', 'message']) }, ['error'])),
});

export const AGENT_ASSETS_HTTP_OPERATIONS = Object.freeze([
  ['agent-assets.skills.open', 'POST', '/agent-assets/skills/:id/open', 'skillOpenRequest', 'skillOpenResponse'],
  ['agent-assets.skills.candidates', 'GET', '/agent-assets/skill-candidates', 'skillCandidatesRequest', 'skillCandidatesResponse'],
  ['agent-assets.skills.register', 'POST', '/agent-assets/skills', 'skillRegisterRequest', 'skillMutationResponse'],
  ['agent-assets.skills.removal', 'GET', '/agent-assets/skills/:id/removal', 'skillDetailRequest', 'skillRemovalResponse'],
  ['agent-assets.skills.remove', 'DELETE', '/agent-assets/skills/:id', 'skillRemoveRequest', 'skillMutationResponse'],
  ['agent-assets.skills.list', 'GET', '/agent-assets/skills', 'skillsListRequest', 'skillsListResponse'],
  ['agent-assets.skills.detail', 'GET', '/agent-assets/skills/:id', 'skillDetailRequest', 'skillDetailResponse'],
  ['agent-assets.skills.file', 'GET', '/agent-assets/skills/:id/file', 'skillFileRequest', 'skillFileResponse'],
  ['agent-assets.effective-skills.list', 'GET', '/agent-assets/effective-skills', 'effectiveSkillsListRequest', 'effectiveSkillsListResponse'],
  ['agent-assets.effective-skills.detail', 'GET', '/agent-assets/effective-skills/:id', 'effectiveSkillDetailRequest', 'effectiveSkillDetailResponse'],
  ['agent-assets.effective-skills.file', 'GET', '/agent-assets/effective-skills/:id/file', 'effectiveSkillFileRequest', 'effectiveSkillFileResponse'],
  ['agent-assets.effective-skills.open', 'POST', '/agent-assets/effective-skills/:id/open', 'effectiveSkillOpenRequest', 'effectiveSkillOpenResponse'],
  ['agent-assets.inventory', 'GET', '/agent-assets', 'inventoryRequest', 'inventoryResponse'],
].map(([id, method, path, request, success]: any) => Object.freeze({ id, method, path, requestSchemaId: AGENT_ASSETS_HTTP_SCHEMAS[request].$id, successSchemaId: AGENT_ASSETS_HTTP_SCHEMAS[success].$id, errorSchemaId: AGENT_ASSETS_HTTP_SCHEMAS.errorResponse.$id })));

export const AGENT_ASSETS_HTTP_VALIDATORS = compileJsonSchemaCatalog(Object.values(AGENT_ASSETS_HTTP_SCHEMAS));

export function validateAgentAssetsHttp(schemaId: any, value: any, operationId: any, phase: any = 'request'): any  {
  const result = AGENT_ASSETS_HTTP_VALIDATORS.validate(schemaId, value);
  if (result.valid) return value;
  const error: Error & Record<string, any> = new Error(`Agent Assets HTTP ${phase} DTO 不符合契约：${operationId}。`);
  error.code = phase === 'request' ? 'agent_assets_http_request_invalid' : 'agent_assets_http_response_invalid';
  error.status = 400;
  error.details = { operationId, schemaId, errors: result.errors };
  throw error;
}

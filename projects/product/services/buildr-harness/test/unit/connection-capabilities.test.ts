import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexExecutor } from '../../src/executors/codex/index.ts';
import { AGENT_SERVICE_HTTP_SCHEMAS as schemas, AGENT_SERVICE_HTTP_VALIDATORS as validators } from '../../src/interfaces/http/agent-service-http-contracts.ts';

test('Codex restricted sessions keep the entire HTTP connection list readable', () => {
  const { id, label, capabilities } = createCodexExecutor().descriptor;
  const codex = { id, label, provider: id, revision: '1', enabled: true, status: 'ready', models: [], capabilities };
  const { restrictedSessions, ...legacy } = capabilities;
  assert.ok(restrictedSessions);
  const connections = [{ ...codex, id: 'legacy', capabilities: legacy }, codex];
  const result = validators.validate(schemas.connections.$id, { connections });
  assert.ok(result.valid, JSON.stringify(result.errors));
  assert.ok(validators.validate(schemas.connection.$id, codex).valid);
  for (const invalid of [{ providers: [] }, { steer: true }, { ...restrictedSessions, steer: 'true' },
    { ...restrictedSessions, providers: [42] }, { ...restrictedSessions, unknown: true }]) {
    assert.equal(validators.validate(schemas.connection.$id, {
      ...codex, capabilities: { ...capabilities, restrictedSessions: invalid },
    }).valid, false);
  }
});

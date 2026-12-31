import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { checkedGateway, consumerBinding, gatewayModel, type ExecutorGateway } from '../../../src/executors/model-gateway.ts';
import { qoderGatewayPolicy, qoderGatewaySettings } from '../../../src/executors/qoder/gateway.ts';
import { writeGatewayPatch, DshRuntime } from '../../../src/executors/dsh/index.ts';
import { createCodexExecutor } from '../../../src/executors/codex/index.ts';
import { createQoderExecutor } from '../../../src/executors/qoder/index.ts';

const lease: ExecutorGateway = { identity: 'source/account/model/conversation', baseUrl: 'http://127.0.0.1:8317/v1', apiKey: 'local-only-lease', models: [{ id: 'opaque-model-route', label: 'GPT · Devin', contextWindow: 200000, maxOutputTokens: 32000, vision: true, tools: true, reasoningEfforts: [{ id: 'high', label: 'High' }], defaultReasoningEffort: 'high' }] };
test('a model lease binds source identity across endpoint/key rotation and refuses another source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-gateway-binding-'));
  try {
    const executable = join(root, 'codex.mjs'); await writeFile(executable, '');
    const options = { connectionId: 'c', configRoot: root, environment: {}, gateway: lease };
    const binding = await consumerBinding('codex', executable, '0.163.0', root, options);
    const rotated = await consumerBinding('codex', executable, '0.164.0', root, { ...options, gateway: { ...lease, apiKey: 'replacement', baseUrl: 'http://127.0.0.1:9000/v1' }, binding });
    assert.equal(rotated.identity, binding.identity);
    await assert.rejects(consumerBinding('codex', executable, '0.163.0', root, { ...options, gateway: { ...lease, identity: 'other-source' }, binding }), /binding_mismatch/);
    await assert.rejects(consumerBinding('codex', executable, '0.163.0', root, { ...options, gateway: undefined, binding }), /binding_mismatch/);
    assert.throws(() => checkedGateway({ ...lease, baseUrl: 'https://remote.example/v1' }), /lease_invalid/);
    assert.throws(() => gatewayModel(lease, 'unbound-model'), /model_mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('consumerBinding and AgentService preserve both pre-reboot and post-reboot bindings across st_dev drift while rejecting replaced homes', async () => {
  const { stat, rename } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { createAgentService } = await import('../../../src/application/agent-service.ts');
  const { ConversationRepository } = await import('../../../src/persistence/conversation-repository.ts');
  const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const root = await mkdtemp(join(tmpdir(), 'buildr-gateway-dev-drift-'));
  let service: ReturnType<typeof createAgentService> | undefined;
  try {
    const executable = join(root, 'codex.mjs');
    await writeFile(executable, await readFile(new URL('./fixtures/codex-cli.mjs', import.meta.url)));
    const cfgDir = join(root, 'cfg'); await mkdir(cfgDir, { recursive: true });
    const cfgReal = await realpath(cfgDir), cfgStat = await stat(cfgReal);
    const oldDev = Math.floor(cfgStat.dev / 256) * 256 + ((cfgStat.dev + 2) % 256);
    const oldProv = { format: 'buildr-native-binding/v2', provider: 'codex', executable: await realpath(executable), config: cfgReal, dev: oldDev, ino: cfgStat.ino, series: '0.163' };
    const oldGatewayIdentity = sha256(['buildr-model-gateway/v1', sha256(oldProv), lease.identity]);

    // 1. Direct consumerBinding with bindingData, legacy preferredBinding (no data), and volumeDevs
    const rebound = await consumerBinding('codex', executable, '0.164.0', cfgDir, {
      connectionId: 'codex', configRoot: cfgDir, environment: {}, gateway: lease,
      binding: { identity: oldGatewayIdentity, data: { ...oldProv, observedVersion: '0.163.0', gatewayIdentity: lease.identity } },
    });
    assert.equal(rebound.identity, oldGatewayIdentity);
    assert.equal(rebound.data.dev, oldDev);

    const legacyPreferred = await consumerBinding('codex', executable, '0.164.0', cfgDir, {
      connectionId: 'codex', configRoot: cfgDir, environment: {}, gateway: lease,
      preferredBinding: { identity: oldGatewayIdentity },
    });
    assert.equal(legacyPreferred.identity, oldGatewayIdentity);
    assert.equal(legacyPreferred.data.dev, oldDev);

    // Non-matching preferredBinding falls back cleanly without throwing so caller can surface agent_binding_changed
    const mismatchedPreferred = await consumerBinding('codex', executable, '0.164.0', cfgDir, {
      connectionId: 'codex', configRoot: cfgDir, environment: {}, gateway: lease,
      preferredBinding: { identity: 'tampered-identity' },
    });
    assert.notEqual(mismatchedPreferred.identity, 'tampered-identity');

    // Replaced directory (changed inode) still rejects strict binding
    await rename(cfgDir, `${cfgDir}-old`); await mkdir(cfgDir);
    await assert.rejects(consumerBinding('codex', executable, '0.164.0', cfgDir, {
      connectionId: 'codex', configRoot: cfgDir, environment: {}, gateway: lease,
      binding: { identity: oldGatewayIdentity, data: { ...oldProv, observedVersion: '0.163.0', gatewayIdentity: lease.identity } },
    }), /binding_mismatch/);

    // 2. End-to-end AgentService: connection check + pre-reboot AND post-reboot gateway conversations coexist across st_dev drift
    const dataRoot = join(root, 'service-data'); await mkdir(dataRoot, { recursive: true });
    const workDir = join(root, 'workspace'); await mkdir(workDir, { recursive: true });
    const syntheticProvider = {
      id: 'synth-acct',
      label: 'Synthetic Gateway',
      linked: true,
      open: async () => ({
        protocol: 'responses' as const,
        identity: async () => 'synth-account-1',
        inspect: async () => ({
          status: 'ready' as const,
          identity: 'synth-account-1',
          label: 'Synthetic Account',
          models: [{ id: 'gpt-synth', label: 'GPT Synth', contextWindow: 128000, maxOutputTokens: 16000, images: true, tools: true }],
        }),
        beginLogin: async () => {},
        cancelLogin: async () => {},
        infer: async () => new Response(
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[]}}\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
        close: async () => {},
      }),
    };
    const openService = () => createAgentService({
      dataRoot,
      executors: [createCodexExecutor()],
      modelProviders: [syntheticProvider],
      environment: { PATH: process.env.PATH ?? '' },
      resolveWorkspace: async () => ({ rootPath: workDir }),
    });
    service = openService();
    const initialConn = service.connections.read('codex');
    const enabled = await service.connections.connect('codex', {
      expectedRevision: initialConn.revision,
      executable,
    });
    assert.equal(enabled.status, 'ready');
    await service.models.accounts.list({ refresh: true });
    const checkedAcct = await service.models.accounts.check('synth-acct');
    const enabledAcct = await service.models.accounts.preferences('synth-acct', {
      expectedRevision: checkedAcct.revision,
      models: [{ id: 'gpt-synth', enabled: true }],
    });
    assert.equal(enabledAcct.status, 'ready');

    const waitRun = async (conversationId: string, runId: string) => {
      for (let i = 0; i < 80; i++) {
        const view = service!.conversations.read('ws', conversationId);
        if (view.run?.id === runId && ['completed', 'failed'].includes(view.run.status)) return view;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail(`run ${runId} did not settle`);
    };

    const chatPre = await service.conversations.create('ws', {});
    const sentPre = service.conversations.send('ws', chatPre.id, {
      expectedRevision: chatPre.revision,
      clientRequestId: 'pre-reboot-1',
      connectionId: 'codex',
      modelAccountId: 'synth-acct',
      model: 'gpt-synth',
      text: '重启前第一轮网关会话 [finish]',
    });
    assert.equal((await waitRun(chatPre.id, sentPre.run.id)).run?.status, 'completed');

    const chatPost = await service.conversations.create('ws', {});
    const sentPost = service.conversations.send('ws', chatPost.id, {
      expectedRevision: chatPost.revision,
      clientRequestId: 'post-reboot-1',
      connectionId: 'codex',
      modelAccountId: 'synth-acct',
      model: 'gpt-synth',
      text: '重启后新建网关会话 [finish]',
    });
    assert.equal((await waitRun(chatPost.id, sentPost.run.id)).run?.status, 'completed');
    await service.close(); service = undefined;

    // Simulate OS reboot in SQLite: connection + chatPre were recorded under rebootOldDev (with legacy missing participant.bindingData), while chatPost used current dev
    const agentRoot = join(dataRoot, 'agent-service');
    const repo = new ConversationRepository(agentRoot);
    const connStored = repo.readConnection('codex')!;
    const homeDir = await realpath(join(agentRoot, 'connections', 'codex', 'codex-home'));
    const homeStat = await stat(homeDir);
    const rebootOldDev = Math.floor(homeStat.dev / 256) * 256 + ((homeStat.dev + 5) % 256);
    const oldConnProv = {
      format: 'buildr-native-binding/v2',
      provider: 'codex',
      executable: connStored.bindingData!.executable,
      config: homeDir,
      dev: rebootOldDev,
      ino: homeStat.ino,
      series: connStored.bindingData!.series,
    };
    const oldConnIdentity = sha256(oldConnProv);
    connStored.bindingIdentity = oldConnIdentity;
    connStored.bindingData = { ...connStored.bindingData, ...oldConnProv };
    const priorConnRev = connStored.view.revision;
    connStored.view.revision = randomUUID();
    repo.saveConnection(connStored, priorConnRev);

    const preStored = repo.readConversation(chatPre.id)!;
    for (const part of preStored.participants) {
      const leaseId = String(part.bindingData?.gatewayIdentity);
      assert.ok(leaseId.length > 0);
      const oldGwIdentity = sha256(['buildr-model-gateway/v1', oldConnIdentity, leaseId]);
      part.bindingIdentity = oldGwIdentity;
      delete part.bindingData; // Exercise legacy pre-fix participant without bindingData
      if (part.contextRef?.data?.native) {
        const parsed = JSON.parse(String(part.contextRef.data.native));
        parsed.bindingIdentity = oldGwIdentity;
        part.contextRef.data.native = JSON.stringify(parsed);
      }
      for (const att of preStored.attempts) {
        if (att.executionRef?.data?.resourceBinding) att.executionRef.data.resourceBinding = oldGwIdentity;
      }
    }
    const priorPreRev = preStored.view.revision;
    preStored.view.revision = randomUUID();
    repo.saveConversation(preStored, priorPreRev);

    // Reopen AgentService after simulated reboot: connection check AND both pre-reboot & post-reboot gateway conversations succeed!
    service = openService();
    const checked = await service.connections.check('codex');
    assert.equal(checked.status, 'ready');

    const latestPre = service.conversations.read('ws', chatPre.id);
    const sentPre2 = service.conversations.send('ws', chatPre.id, {
      expectedRevision: latestPre.revision,
      clientRequestId: 'pre-reboot-2',
      connectionId: 'codex',
      modelAccountId: 'synth-acct',
      model: 'gpt-synth',
      text: '跨重启继续原网关会话 [finish]',
    });
    assert.equal((await waitRun(chatPre.id, sentPre2.run.id)).run?.status, 'completed');

    const latestPost = service.conversations.read('ws', chatPost.id);
    const sentPost2 = service.conversations.send('ws', chatPost.id, {
      expectedRevision: latestPost.revision,
      clientRequestId: 'post-reboot-2',
      connectionId: 'codex',
      modelAccountId: 'synth-acct',
      model: 'gpt-synth',
      text: '继续重启后新建网关会话 [finish]',
    });
    assert.equal((await waitRun(chatPost.id, sentPost2.run.id)).run?.status, 'completed');
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
});
test('DSH overlay adds the gateway route without putting secrets into configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-dsh-gateway-'));
  try {
    await writeFile(join(root, 'cordis.patch.yml'), 'existing-user-content\n');
    const patch = JSON.parse(await readFile(await writeGatewayPatch(root, lease), 'utf8'));
    assert.equal(patch[0].config.providers['buildr-models'].api, 'openai-responses');
    assert.equal(patch[0].config.providers['buildr-models'].models[0].contextWindow, 200000);
    assert.ok(!JSON.stringify(patch).includes(lease.apiKey));
    assert.equal(await readFile(join(root, 'cordis.patch.yml'), 'utf8'), 'existing-user-content\n');
    const runtime = Reflect.construct(DshRuntime, ['binding', {}, { remote: { account: { getState() { throw new Error('native account must not be required'); } } } }]);
    runtime.gateway = lease;
    assert.equal((await runtime.inspectAccount()).status, 'ready');
    assert.equal((await runtime.models())[0].id, 'opaque-model-route');
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('Codex gateway consumes a private catalog and can run without an OpenAI account', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-gateway-')); let runtime: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  try {
    const executable = join(root, 'codex.mjs');
    const source = (await readFile(new URL('./fixtures/codex-cli.mjs', import.meta.url), 'utf8')).replace("if(m.method==='initialize'){", "if(m.method==='initialize'){fs.writeFileSync(path.join(process.env.CODEX_HOME,'launch.json'),JSON.stringify({args:process.argv,key:process.env.BUILDR_MODEL_GATEWAY_KEY}));").replace("{account:{type:'chatgpt',planType:'fixture'}}", "{account:null,requiresOpenaiAuth:false}");
    await writeFile(executable, source);
    const gateway = { ...lease, models: [{ ...lease.models[0]!, defaultReasoningEffort: 'persistent', reasoningEfforts: [{ id: 'persistent', label: 'Keep working on long-running tasks' }] }] };
    runtime = await createCodexExecutor().open({ connectionId: 'codex', configRoot: root, executable, environment: { PATH: process.env.PATH ?? '' }, gateway });
    assert.equal((await runtime.inspectAccount()).status, 'ready');
    assert.equal((await runtime.models())[0].id, lease.models[0].id);
    const launch = JSON.parse(await readFile(join(root, 'codex-home/launch.json'), 'utf8'));
    assert.equal(launch.key, lease.apiKey);
    assert.ok(launch.args.includes('model_providers.buildr-models.requires_openai_auth=false'));
    assert.ok(!launch.args.join(' ').includes(lease.apiKey));
    // The lease-specific catalog lives in the lease root, not the shared native home.
    const catalog = JSON.parse(await readFile(join(root, 'buildr-model-catalog.json'), 'utf8'));
    assert.equal(catalog.models[0].slug, lease.models[0].id);
    assert.equal(catalog.models[0].context_window, 200000);
    assert.equal(catalog.models[0].supported_reasoning_levels[0].effort, 'persistent');
    await assert.rejects(readFile(join(root, 'codex-home/buildr-model-catalog.json')), { code: 'ENOENT' });
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});
test('Codex gateway leases share one home per connection; lease files stay out of the shared home', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-shared-home-'));
  let a: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  let b: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  try {
    const shared = join(root, 'connections', 'codex');
    const leaseA = join(shared, 'model-bindings', 'lease-a');
    const leaseB = join(shared, 'model-bindings', 'lease-b');
    const executable = join(root, 'codex.mjs');
    const source = (await readFile(new URL('./fixtures/codex-cli.mjs', import.meta.url), 'utf8')).replace("if(m.method==='initialize'){", "if(m.method==='initialize'){fs.writeFileSync(path.join(process.env.CODEX_HOME,'launch.json'),JSON.stringify({home:process.env.CODEX_HOME}));");
    await writeFile(executable, source);
    a = await createCodexExecutor().open({ connectionId: 'codex', configRoot: leaseA, nativeAccountConfigRoot: shared, executable, environment: { PATH: process.env.PATH ?? '' }, gateway: lease });
    b = await createCodexExecutor().open({ connectionId: 'codex', configRoot: leaseB, nativeAccountConfigRoot: shared, executable, environment: { PATH: process.env.PATH ?? '' }, gateway: lease });
    // Both leases resolve to the same shared native home, not a per-lease home.
    const launch = JSON.parse(await readFile(join(shared, 'codex-home/launch.json'), 'utf8'));
    assert.equal(launch.home, join(shared, 'codex-home'));
    await assert.rejects(readFile(join(leaseA, 'codex-home/launch.json')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(leaseB, 'codex-home/launch.json')), { code: 'ENOENT' });
    // Lease-specific catalogs live in each lease root, never in the shared home.
    assert.ok(JSON.parse(await readFile(join(leaseA, 'buildr-model-catalog.json'), 'utf8')).models.length);
    assert.ok(JSON.parse(await readFile(join(leaseB, 'buildr-model-catalog.json'), 'utf8')).models.length);
    await assert.rejects(readFile(join(shared, 'codex-home/buildr-model-catalog.json')), { code: 'ENOENT' });
  } finally { await a?.close(); await b?.close(); await rm(root, { recursive: true, force: true }); }
});
test('Qoder SDK uses the query-local direct provider for every model purpose without changing native account settings', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-qoder-gateway-')); let runtime: Awaited<ReturnType<ReturnType<typeof createQoderExecutor>['open']>> | undefined;
  try {
    const purposes = ['main', 'plan', 'task', 'compact', 'title', 'suggestion', 'generate', 'hook_prompt', 'subagent', 'web_fetch', 'image_gen', 'compression', 'utility'];
    const executable = join(root, 'qoder.mjs');
    const source = (await readFile(new URL('./fixtures/qoder-cli.mjs', import.meta.url), 'utf8'))
      .replace("import{createInterface}", "import fs from'node:fs';import path from'node:path';const policies=[];const si=process.argv.indexOf('--settings');const settings=si<0?{}:JSON.parse(process.argv[si+1]);const models=Object.entries(settings.providers??{}).flatMap(([providerId,provider])=>provider.models.map(model=>({value:providerId+'/'+model.model,displayName:model.displayName})));import{createInterface}")
      .replaceAll("models:[{value:'fixture-model',displayName:'Fixture model'}]", 'models')
      .replace("if(t==='initialize'){", "if(t==='initialize'){fs.writeFileSync(path.join(process.env.QODER_CONFIG_DIR,'launch.json'),JSON.stringify({args:process.argv,settings,key:process.env.BUILDR_MODEL_GATEWAY_KEY,optIn:process.env.QODER_SDK_CUSTOM_BASE_URL_BYOK,configDir:process.env.QODER_CONFIG_DIR}));")
      .replace("if(m.type==='user'){input=m;", `if(m.type==='control_response'&&m.response.request_id.startsWith('policy-')){policies.push(m.response.response);fs.writeFileSync(path.join(process.env.QODER_CONFIG_DIR,'policies.json'),JSON.stringify(policies));if(policies.length===${purposes.length})emit({type:'result',subtype:'success',is_error:false,terminal_reason:'completed',session_id:sid,uuid:'end',num_turns:1,usage:{},modelUsage:{},permission_denials:[],result:'ok'});return;}if(m.type==='user'){sid=m.session_id;for(const purpose of ${JSON.stringify(purposes)})emit({type:'control_request',request_id:'policy-'+purpose,request:{type:'get_model_policy',purpose,sessionId:sid,turnIndex:0,resolvedModel:'fixture-model',models}});return;input=m;`);
    await writeFile(executable, source);
    const ownerConfig = join(root, 'native-account/qoder-config'), ownerSettings = join(ownerConfig, 'settings.json');
    await mkdir(ownerConfig, { recursive: true }); await writeFile(ownerSettings, 'native-owner-settings\n');
    runtime = await createQoderExecutor().open({ connectionId: 'qoder', configRoot: root, nativeAccountConfigRoot: join(root, 'native-account'), executable, environment: { PATH: process.env.PATH ?? '' }, gateway: lease });
    const contextRef = await runtime.createContext({ cwd: root });
    await assert.rejects(runtime.send({ contextRef, cwd: root, text: 'must not reach the CLI', images: [], model: lease.models[0].id, reasoningEffort: 'ultra', clientRequestId: '13d3bbaf-94b6-4712-8641-856eb0e3cf94', onEvent() { assert.fail('unsupported effort emitted an execution event'); } }), (error: any) => error.code === 'agent_reasoning_unavailable');
    await assert.rejects(readFile(join(ownerConfig, 'policies.json')), { code: 'ENOENT' });
    await runtime.send({ contextRef, cwd: root, text: 'local protocol test', images: [], model: lease.models[0].id, reasoningEffort: 'high', clientRequestId: 'd147cb04-e958-48e4-98c3-010f0727ece5', onEvent() {} });
    const launch = JSON.parse(await readFile(join(ownerConfig, 'launch.json'), 'utf8'));
    assert.equal(launch.optIn, '1'); assert.equal(launch.key, lease.apiKey);
    assert.equal(launch.configDir, ownerConfig);
    assert.deepEqual(launch.settings.providers, qoderGatewaySettings(lease).providers);
    assert.equal(launch.settings.skills.loadFromAgentsDirectory, true);
    assert.equal(launch.args[launch.args.indexOf('--setting-sources') + 1], 'user,project,local');
    assert.equal(launch.args[launch.args.indexOf('--model') + 1], qoderGatewayPolicy(lease).model);
    assert.ok(!launch.args.join(' ').includes(lease.apiKey));
    assert.equal(await readFile(ownerSettings, 'utf8'), 'native-owner-settings\n');
    await assert.rejects(readFile(join(root, 'qoder-config/settings.json')), { code: 'ENOENT' });
    const policies = JSON.parse(await readFile(join(ownerConfig, 'policies.json'), 'utf8'));
    assert.equal(policies.length, purposes.length);
    for (const policy of policies) {
      assert.equal(policy.model, qoderGatewayPolicy(lease).model);
      assert.equal(policy.custom_model, undefined);
      assert.equal(policy.parameters.reasoningEffort, 'high');
    }
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});
test('Qoder reports its required platform login without demanding native paid models', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-qoder-auth-gateway-'));
  let runtime: Awaited<ReturnType<ReturnType<typeof createQoderExecutor>['open']>> | undefined;
  try {
    const executable = join(root, 'qoder.mjs');
    const source = (await readFile(new URL('./fixtures/qoder-cli.mjs', import.meta.url), 'utf8')).replace("account:{userId:'fixture-user',subscriptionType:'test'}", 'account:{}').replace("ack(m.request_id,{userId:'fixture-user'});", 'ack(m.request_id,{});');
    await writeFile(executable, source);
    runtime = await createQoderExecutor().open({ connectionId: 'qoder', configRoot: root, executable, environment: { PATH: process.env.PATH ?? '' }, gateway: lease });
    const contextRef = await runtime.createContext({ cwd: root });
    await assert.rejects(runtime.send({ contextRef, cwd: root, text: 'must not reach native work', images: [], model: lease.models[0].id, clientRequestId: '1bc40922-e013-4f49-a502-cfcff95fb7cd', onEvent() { assert.fail('preflight failure emitted work'); } }), /qoder_platform_login_required/);
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});
test('Qoder preserves SDK login expiration even when no auth-expired callback is delivered', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-qoder-expired-gateway-'));
  let runtime: Awaited<ReturnType<ReturnType<typeof createQoderExecutor>['open']>> | undefined;
  try {
    const executable = join(root, 'qoder.mjs');
    const source = (await readFile(new URL('./fixtures/qoder-cli.mjs', import.meta.url), 'utf8'))
      .replace("models:[{value:'fixture-model',displayName:'Fixture model'}],account:", 'account:')
      .replace("if(t==='get_models'){", `if(t==='get_models'){emit({type:'control_response',response:{subtype:'error',request_id:m.request_id,error:'Local login has expired. Run "qodercli login" to refresh.'}});return;`);
    await writeFile(executable, source);
    runtime = await createQoderExecutor().open({ connectionId: 'qoder', configRoot: root, executable, environment: { PATH: process.env.PATH ?? '' }, gateway: lease });
    const contextRef = await runtime.createContext({ cwd: root });
    await assert.rejects(runtime.send({ contextRef, cwd: root, text: 'must not reach native work', images: [], model: lease.models[0].id, clientRequestId: '1bc40922-e013-4f49-a502-cfcff95fb7cd', onEvent() { assert.fail('preflight failure emitted work'); } }), /qoder_platform_login_expired/);
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});
test('Qoder rejects an unavailable external model route before any work input is sent', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-qoder-gateway-unavailable-'));
  let runtime: Awaited<ReturnType<ReturnType<typeof createQoderExecutor>['open']>> | undefined;
  try {
    const executable = join(root, 'qoder.mjs');
    const source = (await readFile(new URL('./fixtures/qoder-cli.mjs', import.meta.url), 'utf8'))
      .replace("if(m.type==='user'){input=m;", "if(m.type==='user')throw new Error('work input must not be sent');if(m.type==='user'){input=m;");
    await writeFile(executable, source);
    runtime = await createQoderExecutor().open({ connectionId: 'qoder', configRoot: root, executable, environment: { PATH: process.env.PATH ?? '' }, gateway: lease });
    const contextRef = await runtime.createContext({ cwd: root });
    await assert.rejects(runtime.send({ contextRef, cwd: root, text: 'must not reach native work', images: [], model: lease.models[0].id, clientRequestId: '1bc40922-e013-4f49-a502-cfcff95fb7cd', onEvent() { assert.fail('preflight failure emitted work'); } }), /qoder_gateway_model_unavailable/);
  } finally { await runtime?.close(); await rm(root, { recursive: true, force: true }); }
});
test('Codex forks within one shared home without copying the source rollout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-shared-fork-'));
  let source: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  let target: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  try {
    const executable = join(root, 'codex.mjs');
    await writeFile(executable, await readFile(new URL('./fixtures/codex-cli.mjs', import.meta.url)));
    const shared = join(root, 'connections', 'codex');
    await mkdir(join(shared, 'codex-home'), { recursive: true });
    const parent = { id: 'parent', cwd: root, turns: ['one', 'two'].map(id => ({ id, status: 'completed', items: [{ id: 'answer-' + id, type: 'agentMessage', text: id }] })) };
    await writeFile(join(shared, 'codex-home', 'state.json'), JSON.stringify({ parent }));
    const open = (leaseName: string) => createCodexExecutor().open({ connectionId: 'codex', configRoot: join(shared, 'model-bindings', leaseName), nativeAccountConfigRoot: shared, executable, environment: { PATH: process.env.PATH ?? '' } });
    source = await open('lease-a');
    const ref = (source as any).context('parent', root);
    target = await open('lease-b');
    let known = '';
    const child = await target.forkContext!({ source, contextRef: ref, cwd: root, executionRef: { id: 'one' }, itemId: 'answer-one', onCreated(value: { id: string }) { known = value.id; } });
    assert.equal(known, child.id); assert.notEqual(child.id, ref.id); assert.ok(known.startsWith('fork-'));
    assert.deepEqual((await target.readHistory({ contextRef: child, cwd: root })).map(item => item.text), ['one']);
    assert.equal((await source.readHistory({ contextRef: ref, cwd: root })).length, 2);
    // Same shared home: no per-lease native home and no imported rollout copy.
    await assert.rejects(readFile(join(shared, 'model-bindings', 'lease-a', 'codex-home', 'state.json')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(shared, 'model-bindings', 'lease-b', 'codex-home', 'state.json')), { code: 'ENOENT' });
    const files = await readdir(join(shared, 'codex-home', 'sessions'));
    assert.equal(files.filter(file => file.startsWith('parent')).length, 1, 'the source rollout is not duplicated');
    assert.ok(files.some(file => file.startsWith('fork-')), 'the fork lives in the same shared home');
  } finally { await source?.close(); await target?.close(); await rm(root, { recursive: true, force: true }); }
});
test('Codex gateway and native login use one root sequentially without touching auth.json', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-same-root-'));
  let gatewayRuntime: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  let nativeRuntime: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  try {
    const executable = join(root, 'codex.mjs');
    await writeFile(executable, await readFile(new URL('./fixtures/codex-cli.mjs', import.meta.url)));
    const shared = join(root, 'connections', 'codex');
    await mkdir(join(shared, 'codex-home'), { recursive: true });
    const auth = join(shared, 'codex-home', 'auth.json');
    await writeFile(auth, 'native-credential');
    // Gateway mode first: credentials travel by lease key, never through auth.json.
    gatewayRuntime = await createCodexExecutor().open({ connectionId: 'codex', configRoot: join(shared, 'model-bindings', 'lease'), nativeAccountConfigRoot: shared, executable, environment: { PATH: process.env.PATH ?? '' }, gateway: lease });
    assert.equal((await gatewayRuntime.inspectAccount()).status, 'ready');
    assert.equal(await readFile(auth, 'utf8'), 'native-credential');
    await gatewayRuntime.close(); gatewayRuntime = undefined;
    // Native login second on the same root: home continuity, auth.json still untouched.
    nativeRuntime = await createCodexExecutor().open({ connectionId: 'codex', configRoot: shared, executable, environment: { PATH: process.env.PATH ?? '' } });
    assert.equal((await nativeRuntime.inspectAccount()).status, 'ready');
    assert.equal(await readFile(auth, 'utf8'), 'native-credential');
    await assert.rejects(readFile(join(shared, 'model-bindings', 'lease', 'codex-home', 'auth.json')), { code: 'ENOENT' });
  } finally { await gatewayRuntime?.close(); await nativeRuntime?.close(); await rm(root, { recursive: true, force: true }); }
});
// Explicit opt-in exercises the real managed program against a local synthetic model only.
if (process.env.BUILDR_CODEX_FORK_EXECUTABLE) test('real Codex resumes a real turn across processes on one shared home', { timeout: 90_000 }, async () => {
  const root = await realpath(await mkdtemp('/tmp/buildr-shared-home-resume-'));
  let calls = 0;
  let a: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  let b: Awaited<ReturnType<ReturnType<typeof createCodexExecutor>['open']>> | undefined;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain input without inspecting it */ }
    calls++;
    const id = 'response-' + calls, item = { id: 'message-' + calls, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Synthetic answer ' + calls, annotations: [] }] };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
      { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'Synthetic answer ' + calls },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
    ]) response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const shared = join(root, 'connections', 'codex');
  const open = (leaseName: string) => createCodexExecutor().open({ connectionId: 'codex', configRoot: join(shared, 'model-bindings', leaseName), nativeAccountConfigRoot: shared, executable: process.env.BUILDR_CODEX_FORK_EXECUTABLE, environment: { PATH: process.env.PATH ?? '' },
    gateway: { identity: 'synthetic-' + leaseName, baseUrl: 'http://127.0.0.1:' + address.port, apiKey: 'synthetic-key', models: [{ id: 'synthetic-model', label: 'Synthetic model', isDefault: true, tools: false }] } });
  try {
    a = await open('lease-a');
    const ref = await a.createContext({ cwd: root });
    await a.send({ contextRef: ref, cwd: root, text: 'Synthetic question 1', images: [], clientRequestId: randomUUID(), onEvent() {} });
    assert.equal(calls, 1, 'the first turn made exactly one synthetic model request');
    await a.close(); a = undefined;
    // A different process on the SAME shared home resumes the real turn from the shared rollout.
    b = await open('lease-a');
    await b.resumeContext({ contextRef: ref, cwd: root });
    const history = await b.readHistory({ contextRef: ref, cwd: root });
    assert.ok(history.some(item => item.text === 'Synthetic question 1'), 'cross-process resume reads the original question');
    assert.ok(history.some(item => item.text === 'Synthetic answer 1'), 'cross-process resume reads the original answer');
    await b.send({ contextRef: ref, cwd: root, text: 'Synthetic question 2', images: [], clientRequestId: randomUUID(), onEvent() {} });
    assert.equal(calls, 2);
    const continued = await b.readHistory({ contextRef: ref, cwd: root });
    assert.ok(continued.some(item => item.text === 'Synthetic answer 2'), 'the resumed context continues in the second process');
  } finally {
    await a?.close(); await b?.close();
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('只有显式受限网关使用临时登录存储，普通无工具模型和原生登录仍复用原目录', async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-restricted-login-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const executable = join(root,'codex.mjs'), shared = join(root,'shared'), home = join(shared,'codex-home');
  await mkdir(home,{recursive:true});
  await writeFile(join(home,'auth.json'),'original');
  const source = (await readFile(new URL('./fixtures/codex-cli.mjs', import.meta.url),'utf8'))
    .replace("if(m.method==='initialize'){", `if(m.method==='initialize'){
      fs.writeFileSync(path.join(process.env.CODEX_HOME,'mode.txt'),process.argv.filter(v=>v.startsWith('cli_auth_credentials_store=')).join(','));`);
  await writeFile(executable,source);
  const model = { ...lease.models[0]!, tools:false };
  const options = { connectionId:'codex', executable, nativeAccountConfigRoot:shared, environment:{PATH:process.env.PATH ?? ''} };
  for (const mode of ['restricted','gateway','native'] as const) {
    const runtime = await createCodexExecutor().open({ ...options, configRoot:join(root,mode),
      gateway:mode==='native' ? undefined : {...lease,models:[model],restrictedGeneration:mode==='restricted' ? true : undefined} });
    try {
      assert.equal(await readFile(join(home,'mode.txt'),'utf8'),`cli_auth_credentials_store="${mode==='restricted'?'ephemeral':'file'}"`);
      assert.equal(await readFile(join(home,'auth.json'),'utf8'),'original');
    } finally { await runtime.close(); }
  }
  await assert.rejects(createCodexExecutor().open({ ...options, configRoot:join(root,'invalid'),
    gateway:{...lease,models:[{...model, tools:true}],restrictedGeneration:true} }), /agent_gateway_lease_invalid/);
});

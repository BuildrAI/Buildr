import assert from 'node:assert/strict';
import { showPrimaryNavigation } from '../../../buildr-web/test/browser/primary-navigation-controls.ts';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { createRuntime, runtimeProvide } from '../../src/bootstrap/runtime.ts';
import { WORKSPACE_APPLICATION } from '../../src/modules/workspace/module.ts';
import { CONNECTION_SKILLS_APPLICATION } from '../../src/modules/connection-skills/module.ts';
import { AGENT_SERVICE_APPLICATION } from '../../src/modules/agent-service/module.ts';
import { stopAgentProcess } from '@buildr-ai/buildr-harness';
import { createLocalWorkspaceServer } from '../../src/web/http/server.ts';
import { launchTestBrowser } from './browser-launch.ts';

const serviceRoot = path.resolve(import.meta.dirname, '../..');
const smokeRoot = process.env.BUILDR_SMOKE_ROOT!, workspaceRoot = process.env.BUILDR_SMOKE_WORKSPACE_ROOT!;
assert.ok(smokeRoot && workspaceRoot, 'Use the isolated workspace smoke runner.');
assert.equal(process.env.BUILDR_APP_DATA_DIR, path.join(smokeRoot, 'app-data'));
assert.equal(process.env.BUILDR_PRODUCT_DATA_DIR, path.join(smokeRoot, 'product-data'));
const initialized = spawnSync(process.execPath, [path.join(serviceRoot, 'bin/buildr.mjs'), 'init', '--target', workspaceRoot, '--name', 'connection-browser', '--description', 'Isolated connection browser fixture.', '--profile', 'team'], { cwd: serviceRoot, env: process.env, encoding: 'utf8' });
assert.equal(initialized.status, 0, initialized.stderr);
const skillRoot = path.join(workspaceRoot, 'skills/connections/browser-connection');
fs.mkdirSync(path.join(skillRoot, 'assets'), { recursive: true }); fs.mkdirSync(path.join(skillRoot, 'scripts'));
fs.writeFileSync(path.join(skillRoot, 'SKILL.md'), '---\nname: browser-connection\ndescription: 离线浏览器接入夹具。\n---\n\n仅用于隔离测试，不调用外部系统。\n');
const definition = {
  schemaVersion: 'buildr.connection-definition/v1', definitionId: 'browser', name: '浏览器夹具', description: '离线测试接入', category: 'configuration', systemId: 'browser-fixture', configVersion: 1,
  config: { fields: [{ key: 'endpoint', label: '网站地址', type: 'url', required: true }, { key: 'scope', label: '命名空间', type: 'select', required: true, optionsFrom: 'scopes' }, { key: 'apiMode', label: '接口版本', type: 'enum', values: ['auto', 'v1'], default: 'auto' }, { key: 'production', label: '生产环境', type: 'boolean', default: true }] },
  authentication: { fields: [{ key: 'username', label: '用户名', type: 'string', required: true }, { key: 'password', label: '密码', type: 'secret', required: true }], targetFields: ['endpoint'] },
  programs: { cli: { kind: 'bundled', runtime: 'node', entry: 'scripts/client.mjs', contextProtocol: 'buildr.connection-context/v1' }, exporter: { kind: 'installed', executable: 'buildr-browser-fixture-missing-exporter' } },
  hooks: { test: { program: 'cli', args: ['test'], effect: 'read' }, scopes: { program: 'cli', args: ['scopes'], effect: 'read', inputs: ['config.endpoint', 'authentication.username', 'authentication.password'] } },
  presentation: { summaryFields: ['endpoint', 'scope'], websiteField: 'endpoint', categoryLabel: '配置系统', methodLabel: '夹具标准接入', groups: [{ id: 'connection', title: '地址与账号', fields: ['config.endpoint', 'authentication.username', 'authentication.password', 'config.production'] }, { id: 'scope', title: '默认范围', fields: ['config.scope'] }, { id: 'advanced', title: '更多设置', fields: ['config.apiMode'], collapsed: true }] },
};
fs.writeFileSync(path.join(skillRoot, 'assets/connection.yml'), YAML.stringify(definition));
fs.writeFileSync(path.join(skillRoot, 'assets/alternative.yml'), YAML.stringify({ ...definition, definitionId: 'browser-alternative', presentation: { ...definition.presentation, methodLabel: '夹具另一接入' } }));
fs.writeFileSync(path.join(skillRoot, 'assets/personal.yml'), YAML.stringify({
  ...definition, definitionId: 'browser-personal', systemId: 'browser-personal', name: '个人账号夹具',
  authentication: { ...definition.authentication, allowedSources: ['personal'], targetFields: ['endpoint', 'apiMode'] },
}));
fs.writeFileSync(path.join(skillRoot, 'scripts/client.mjs'), `process.once('message', ({context}) => { const auth=context.connections.primary.authentication; const fail=auth.values.password==='fixture-wrong'; const result=process.argv[2]==='scopes'?{status:'success',options:[{value:'scope-a',label:'测试空间'},{value:'scope-b',label:'另一个空间'}]}:{status:fail?'failure':'success',checks:fail?[]:['登录及范围读取通过','账号：'+auth.values.username],diagnostics:fail?['模拟账号拒绝']:[],limitations:['离线夹具不证明真实接入']}; console.log(JSON.stringify(result)); process.disconnect(); process.exitCode=fail?1:0; });`);
const manifestPath = path.join(workspaceRoot, 'skills/manifest.yml'), manifest = YAML.parse(fs.readFileSync(manifestPath, 'utf8'));
manifest.skills.push({ id: 'browser-connection', path: 'connections/browser-connection', enabled: true, assetIdentity: 'workspace:browser-connection', sourceIdentity: 'workspace:browser-fixture', connectionDefinitions: ['assets/connection.yml', 'assets/alternative.yml', 'assets/personal.yml'] });
fs.writeFileSync(manifestPath, YAML.stringify(manifest));

const runtime = createRuntime(), workspace: any = runtimeProvide(runtime, WORKSPACE_APPLICATION), connections: any = runtimeProvide(runtime, CONNECTION_SKILLS_APPLICATION);
const entry = connections.definitions(workspaceRoot).definitions.find((item: any) => item.definition.definitionId === 'browser');
assert.ok(entry, 'Fixture definition must be discoverable.');
const binding = { skillAssetIdentity: entry.skill.assetIdentity, sourceIdentity: entry.skill.sourceIdentity, definitionId: entry.definition.definitionId, configVersion: 1 };
const created = connections.save(workspaceRoot, null, { name: '浏览器连接', environment: '测试', enabled: true, binding, config: { endpoint: 'https://fixture.example.test/', scope: 'scope-a' }, authentication: { intent: 'replace', values: { username: 'fixture-team-user', password: 'fixture-team-password' } }, expected: { teamRevision: 'absent', definitionRevision: entry.revision } }).instance;
const personalEntry = connections.definitions(workspaceRoot).definitions.find((item: any) => item.definition.definitionId === 'browser-personal');
const personalAccount = { username: 'fixture-personal-user', password: 'fixture-personal-password' };
const personalConfig = { endpoint: 'https://personal.example.invalid/', scope: 'scope-a', apiMode: 'auto' };
const personalBinding = { ...binding, definitionId: 'browser-personal' };
const personalCreated = connections.save(workspaceRoot, null, {
  name: '个人账号保存夹具', binding: personalBinding, config: personalConfig, authentication: { intent: 'remove' },
  expected: { teamRevision: 'absent', definitionRevision: personalEntry.revision },
}).instance;
const readPersonal = () => connections.get(workspaceRoot, personalCreated.id).instance;
const patchPersonal = (config: typeof personalConfig, name = personalCreated.name) => {
  const current = readPersonal();
  return connections.save(workspaceRoot, current.id, {
    name, binding: personalBinding, config, authentication: { intent: 'remove' },
    expected: { teamRevision: current.teamRevision, definitionRevision: current.definitionRevision },
  }).instance;
};
connections.saveAuth(workspaceRoot, personalCreated.id, {
  intent: 'replace', values: personalAccount, expected: {
    teamRevision: personalCreated.teamRevision, definitionRevision: personalCreated.definitionRevision, localRevision: personalCreated.localRevision,
  },
});
const mysqlEntry = connections.definitions(workspaceRoot).definitions.find((item: any) => item.skill.assetIdentity === 'buildr:skill:mysql-connection' && item.definition.definitionId === 'mysql');
assert.ok(mysqlEntry, 'The builtin MySQL definition must be available for the query UI fixture.');
const offlineMySql = (name: string) => connections.save(workspaceRoot, null, {
  name, environment: '测试', enabled: true,
  binding: { skillAssetIdentity: mysqlEntry.skill.assetIdentity, sourceIdentity: mysqlEntry.skill.sourceIdentity, definitionId: 'mysql', configVersion: 1 },
  config: { host: 'offline-query.example.invalid', port: 3306 },
  authentication: { intent: 'replace', values: { username: 'fixture-query-reader', password: 'fixture-query-password' } },
  expected: { teamRevision: 'absent', definitionRevision: mysqlEntry.revision },
}).instance;
offlineMySql('A 备用查询夹具');
const queryInstance = offlineMySql('离线查询界面夹具');
assert.equal(created.programAvailability.cli.ready, true);
assert.equal(created.programAvailability.exporter.ready, false, 'A missing optional exporter stays a program-level diagnostic.');
const teamFile = path.join(workspaceRoot, created.sourcePath), teamInitial = fs.readFileSync(teamFile, 'utf8');
const host = createLocalWorkspaceServer(runtime, { targetRoot: workspaceRoot, ensureRegisteredTarget: workspace.ensureRegisteredTarget, resolveRegisteredWorkspace: workspace.resolveRegisteredWorkspace, staticRoot: process.env.BUILDR_BROWSER_WEB_DIST_ROOT || path.join(serviceRoot, 'build/connection-skills-web-dist') });
const browser = await launchTestBrowser();
let page: Awaited<ReturnType<typeof browser.newPage>> | undefined;
const screenshots = process.env.BUILDR_SCREENSHOT_DIR || path.resolve(serviceRoot, '../../../../.buildr/local/connection-skills');
fs.mkdirSync(screenshots, { recursive: true });
try {
  const { url, initialWorkspaceId } = await host.ready;
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const returnToConnectionList = async () => {
    // A drawer's right-edge controls can leave the pointer over the conversation rail.
    await page!.locator('#connection-skills-search').hover();
    await page!.locator('#agent-conversation-panel').waitFor({ state: 'hidden' });
  };
  const browserErrors: string[] = []; let journeyScene = 'start'; page.on('pageerror', error => browserErrors.push(`${journeyScene}: ${error.stack || error.message}`));
  const legacyRequests: string[] = []; page.on('request', request => { if (/\/api\/v1\/workspaces\/[^/]+\/connections(?:\/|$)/u.test(new URL(request.url()).pathname)) legacyRequests.push(request.url()); });
  const queryRequests: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
  const queryDatabases = ['orders', 'billing', 'analytics', 'inventory', 'reporting', 'saas_biz_common', 'saas_erp', 'saas_freshx', 'saasx_config', 'saasx_job', 'sys', 'test', 'trading_business', 'wvp', '__recycle_bin__', 'warehouse_reporting_archive_with_a_long_database_name'];
  let failNextTables = false;
  let queryGate: Promise<void> | null = null, failNextQuery = false;
  const tableReads = new Map<string, number>();
  let preferenceVersion = 0;
  let queryPreferences: { enabledDatabases: string[]; currentDatabase: string | null; revision: string } = { enabledDatabases: ['orders', 'billing'], currentDatabase: 'orders', revision: 'fixture-query-preferences-0' };
  // This fixture proves the query UI contract only; no database or real query backend is contacted.
  await page.route('**/mysql-query/connections/**', async route => {
    const request = route.request(), target = new URL(request.url()), operation = target.pathname.split('/').at(-1);
    const body = request.method() === 'POST' || request.method() === 'PUT' ? request.postDataJSON() as Record<string, unknown> : null;
    queryRequests.push({ path: target.pathname, method: request.method(), body });
    assert.ok(target.pathname.includes(`/mysql-query/connections/${queryInstance.id}/`));
    assert.equal(body?.connectionRevision ?? target.searchParams.get('revision'), queryInstance.revision, 'The UI pins every query operation to the observed instance revision.');
    let result: unknown;
    if (operation === 'databases') result = { connectionId: queryInstance.id, databases: queryDatabases };
    else if (operation === 'tables') {
      const database = target.searchParams.get('database')!;
      tableReads.set(database, (tableReads.get(database) || 0) + 1);
      if (failNextTables) { failNextTables = false; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'fixture_metadata_failure', message: '模拟表列表读取失败' } }) }); return; }
      result = { connectionId: queryInstance.id, database, tables: (database === 'billing' ? ['invoice_headers', 'invoice_lines'] : ['order_headers', 'order_lines', 'orders_with_a_very_long_name_for_layout_verification']).map(name => ({ name, type: 'BASE TABLE' })) };
    }
    else if (operation === 'query-preferences') {
      if (request.method() === 'PUT') {
        assert.equal(body!.expectedRevision, queryPreferences.revision, 'Every preference save uses the last confirmed preference revision.');
        const enabledDatabases = body!.enabledDatabases as string[];
        assert.ok(Array.isArray(enabledDatabases) && enabledDatabases.every(database => queryDatabases.includes(database)));
        assert.ok(body!.currentDatabase === null || enabledDatabases.includes(body!.currentDatabase as string));
        queryPreferences = { enabledDatabases, currentDatabase: body!.currentDatabase as string | null, revision: `fixture-query-preferences-${++preferenceVersion}` };
      }
      result = queryPreferences;
    }
    else {
      assert.equal(operation, 'query', 'The UI fixture supports database discovery, tables, preferences and a read query.');
      if (queryGate) await queryGate;
      if (failNextQuery) { failNextQuery = false; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'fixture_query_failure', message: '模拟查询失败' } }) }); return; }
      const wide = String(body!.sql).includes('LIMIT 500');
      const columns = wide
        ? Array.from({ length: 60 }, (_, column) => ({ name: `field_${column + 1}`, type: 'VAR_STRING' }))
        : [{ name: 'id', type: 'BIGINT' }, { name: 'amount', type: 'DECIMAL' }];
      const rows = wide
        ? Array.from({ length: 500 }, (_, row) => columns.map((_, column) => `r${row + 1} c${column + 1}`))
        : [['9007199254740993123', '123456789012345.123456789']];
      result = { connectionId: queryInstance.id, database: 'orders', submittedSql: body!.sql, executedSql: body!.sql, columns, rows, rowCount: rows.length, rowLimit: wide ? 500 : 1, elapsedMs: 1, limitReached: wide };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
  });
  const base = `${url}/workspaces/${initialWorkspaceId}`;
  const reads = { directory: 0, instances: 0, definitions: 0, legacy: 0 };
  page.on('request', request => {
    if (request.method() !== 'GET') return;
    const pathname = new URL(request.url()).pathname;
    if (pathname === `/api/v1/workspaces/${initialWorkspaceId}/connection-skills/directory`) reads.directory++;
    if (pathname === `/api/v1/workspaces/${initialWorkspaceId}/connection-skills/instances`) reads.instances++;
    if (pathname === `/api/v1/workspaces/${initialWorkspaceId}/connection-skills/definitions`) reads.definitions++;
    if (pathname === `/api/v1/workspaces/${initialWorkspaceId}/connections`) reads.legacy++;
  });
  journeyScene = 'legacy-redirect';
  await page.goto(`${base}/connections`);
  await page.waitForURL(`${base}/connection-skills`);
  await page.locator('#connection-skills-table').waitFor({ state: 'visible' });
  assert.equal(legacyRequests.length, 0);
  assert.equal(reads.legacy, 0);

  journeyScene = 'connection-edit-test-save';
  const row = page.locator('#connection-skills-table').locator(`[data-row-key="${created.id}"]`);
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await page.locator('#connection-skill-editor').waitFor({ state: 'visible' });
  await page.locator('#test-connection-skill').click();
  await page.getByText('本次只读测试通过', { exact: false }).waitFor({ state: 'visible' });
  await page.locator('#connection-skill-name').fill('浏览器连接（已更新）');
  await page.locator('#save-connection-skill-team').click();
  await page.locator('#connection-skill-editor').waitFor({ state: 'hidden' });
  await row.filter({ hasText: '浏览器连接（已更新）' }).waitFor({ state: 'visible' });

  journeyScene = 'personal-connection-save';
  const personalRow = page.locator(`[data-row-key="${personalCreated.id}"]`);
  const openPersonal = async () => {
    await personalRow.getByRole('button', { name: '编辑', exact: true }).click();
    await page!.locator('#connection-skill-editor').waitFor();
  };
  const personalSave = page.locator('#save-connection-skill-team');
  const personalNotice = page.locator('#connection-skill-save-notice');
  const accountPassword = page.locator('#connection-skill-editor input[type=password]');
  const fillPersonal = async () => {
    await page!.getByRole('textbox', { name: '用户名', exact: true }).fill(personalAccount.username);
    await accountPassword.fill(personalAccount.password);
  };
  let interference: 'after-patch' | 'before-put' | 'lose-read' | undefined;
  await page.route(new RegExp(`/connection-skills/instances/${personalCreated.id}(?:/auth)?$`), async route => {
    const method = route.request().method();
    if (interference === 'after-patch' && method === 'PATCH') {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      patchPersonal({ ...personalConfig, apiMode: 'v1' });
      await route.fulfill({ response });
    } else if (interference === 'before-put' && method === 'PUT') {
      patchPersonal(readPersonal().config, '个人账号保存夹具（并发）');
      await route.continue();
    } else if (interference === 'lose-read' && method === 'GET') {
      // Transport disconnects are retried automatically. Exercise a definitive
      // read failure after the real write, not an indefinitely reconnecting GET.
      await route.fulfill({ status: 500, json: { error: { code: 'fixture_confirmation_error', message: '模拟确认读取失败' } } });
    } else await route.continue();
  });
  const initialLocal = readPersonal().localRevision;
  await openPersonal();
  await personalSave.click();
  await page.getByText('连接已保存，已确认沿用本机个人账号。外部登录未验证。').waitFor();
  await page.locator('#connection-skill-editor').waitFor({ state: 'hidden' });
  assert.equal(readPersonal().localRevision, initialLocal);
  await openPersonal();
  interference = 'after-patch';
  await personalSave.click();
  await personalNotice.getByText('连接配置已保存；个人账号结果无法确认，请重新读取后核对。').waitFor();
  assert.equal(readPersonal().authentication.personal.configured, false);
  assert.equal(readPersonal().localRevision, initialLocal);
  interference = undefined;
  await page.locator('#reread-connection-skill').click();
  await personalNotice.getByText('已读取最新配置', { exact: false }).waitFor();
  await fillPersonal();
  interference = 'before-put';
  await personalSave.click();
  await personalNotice.getByText('连接配置已保存；个人账号尚未保存，请核对后重试。').waitFor();
  assert.equal(await accountPassword.inputValue(), personalAccount.password);
  assert.equal(readPersonal().localRevision, initialLocal);
  interference = undefined;
  await page.locator('#reread-connection-skill').click();
  await personalNotice.getByText('已读取最新配置', { exact: false }).waitFor();
  await personalSave.click();
  await page.getByText('连接和本机个人账号已保存。外部登录未验证。').waitFor();
  await page.locator('#connection-skill-editor').waitFor({ state: 'hidden' });
  assert.equal(readPersonal().authentication.personal.configured, true);
  assert.notEqual(readPersonal().localRevision, initialLocal);

  await openPersonal();
  const prior = readPersonal().localRevision;
  await page.getByRole('button', { name: '更换账号' }).click();
  await fillPersonal();
  interference = 'lose-read';
  await personalSave.click();
  await personalNotice.getByText('连接配置已保存；个人账号结果无法确认，请重新读取后核对。').waitFor();
  assert.notEqual(readPersonal().localRevision, prior, 'The write landed despite the failed confirmation read.');
  assert.equal(readPersonal().authentication.personal.configured, true);
  assert.equal(await personalSave.isDisabled(), true);
  interference = undefined;
  await page.locator('#close-connection-skill-editor').click();
  await page.locator('#connection-skill-editor').waitFor({ state: 'hidden' });
  await returnToConnectionList();
  await openPersonal();
  const oldPageLocal = readPersonal().localRevision;
  patchPersonal({ ...readPersonal().config, endpoint: 'https://changed.example.invalid/' });
  await personalSave.click();
  await page.locator('#connection-skill-error').waitFor();
  await page.locator('#reread-connection-skill').waitFor();
  assert.equal(await personalNotice.count(), 0);
  assert.equal(readPersonal().localRevision, oldPageLocal);
  assert.equal(readPersonal().authentication.personal.configured, false);
  await page.locator('#close-connection-skill-editor').click();
  await page.locator('#connection-skill-editor').waitFor({ state: 'hidden' });
  await returnToConnectionList();

  journeyScene = 'mysql-query-smoke';
  const preloadedOrders = page.waitForResponse(response => {
    const target = new URL(response.url());
    return target.pathname.endsWith('/tables') && target.searchParams.get('database') === 'orders';
  });
  await page.locator('#connection-skills-table').locator(`[data-row-key="${queryInstance.id}"]`).getByRole('button', { name: '查询', exact: true }).click();
  const sqlEditor = page.locator('#mysql-query-editor .cm-content');
  await sqlEditor.waitFor({ state: 'visible' });
  assert.equal((await preloadedOrders).status(), 200);
  const orders = page.locator('[data-database="orders"]');
  const orderTables = page.getByRole('list', { name: 'orders 中的表', exact: true });
  await orders.click();
  await orderTables.getByText('order_headers', { exact: true }).waitFor();
  const warmExpandP95Ms = await orders.evaluate(async toggle => {
    const button = toggle as HTMLButtonElement;
    const list = () => document.getElementById(button.getAttribute('aria-controls') || '');
    const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const samples: number[] = [];
    for (let attempt = 0; attempt < 12; attempt++) {
      button.click();
      await painted();
      const start = performance.now();
      button.click();
      await painted();
      if (!list()?.querySelector('[data-table="order_headers"]')) throw new Error('The warm catalog did not paint on reopen.');
      samples.push(performance.now() - start);
    }
    samples.sort((left, right) => left - right);
    return Math.round(samples[Math.ceil(samples.length * 0.95) - 1]);
  });
  assert.equal(tableReads.get('orders'), 1, 'Preload, expand and reopen reuse the same table metadata read.');
  assert.equal(tableReads.size, 1, 'Other databases remain lazy.');
  const refreshedOrders = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/tables'));
  await page.getByRole('button', { name: '刷新 orders 的表', exact: true }).click();
  assert.equal((await refreshedOrders).status(), 200);
  await orderTables.getByText('order_headers', { exact: true }).waitFor();
  assert.equal(tableReads.get('orders'), 2, 'The single-database refresh bypasses the catalog cache.');
  await sqlEditor.fill('SELECT id, amount FROM orders LIMIT 1;');
  await page.locator('#run-mysql-query:not([disabled])').waitFor();
  await page.locator('#run-mysql-query').click();
  await page.locator('#mysql-query-results').getByText('9007199254740993123', { exact: true }).waitFor();
  assert.equal(queryRequests.filter(request => request.path.endsWith('/query')).length, 1);

  journeyScene = 'mysql-query-wide-result';
  await sqlEditor.fill('SELECT * FROM orders LIMIT 500;');
  let finishQuery!: () => void;
  queryGate = new Promise(resolve => { finishQuery = resolve; });
  await page.locator('#run-mysql-query').click();
  const results = page.locator('#mysql-query-results');
  try {
    await page.getByText('查询运行中 · 正显示上次成功结果', { exact: true }).waitFor();
    await results.getByText('9007199254740993123', { exact: true }).waitFor();
  } finally {
    finishQuery();
    queryGate = null;
  }
  await results.getByText('r1 c1', { exact: true }).waitFor();
  const renderedRows = await results.locator('[role="row"][aria-rowindex]:not([aria-rowindex="1"])').count();
  assert.ok(renderedRows > 0 && renderedRows < 500, 'Only a viewport-sized subset of the wide result is mounted.');
  await page.getByRole('textbox', { name: '搜索已返回行', exact: true }).fill('r500 c60');
  await results.getByText('r500 c1', { exact: true }).waitFor();
  await results.focus();
  await results.press('Shift+ArrowRight');
  assert.equal(await results.locator('[role="gridcell"][aria-selected="true"]').count(), 2);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 CSV', exact: true }).click();
  const csvPath = await (await downloaded).path();
  assert.ok(csvPath);
  const csv = fs.readFileSync(csvPath, 'utf8');
  assert.equal(csv.trim().split(/\r?\n/).length, 2);
  assert.match(csv, /"r500 c60"/u);
  assert.equal(queryRequests.filter(request => request.path.endsWith('/query')).length, 2, 'Exploring and exporting returned rows does not run SQL.');

  journeyScene = 'mysql-query-failure-preserves-previous-result';
  failNextQuery = true;
  await page.locator('#run-mysql-query').click();
  await page.getByText('本次查询失败 · 正显示上次成功结果', { exact: true }).waitFor();
  await results.getByText('r500 c1', { exact: true }).waitFor();

  assert.deepEqual(browserErrors, []);
  process.stdout.write(JSON.stringify({ schemaVersion: 'buildr.workspace-smoke-scenario/v1', status: 'passed', checks: ['legacy-route-redirect', 'connection-edit-test-save', 'mysql-query-ui-smoke', 'mysql-query-catalog-reuse', 'mysql-query-wide-result', 'mysql-query-failure-preserves-previous-result'], renderedRows, warmExpandP95Ms, realExternalSystem: false, queryBackend: 'intercepted-ui-fixture' }) + '\n');
} catch (error) {
  if (page) { process.stderr.write(JSON.stringify({ body: (await page.locator('body').innerText()).slice(-5000) }) + '\n'); await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'connection-skills-failure.png') }); }
  throw error;
} finally {
  try { await browser.close(); } finally {
    // This direct HTTP fixture owns its callback bridge and isolated daemon.
    // Closing browser pages alone cannot release the daemon's host connection.
    try { await runtimeProvide(runtime, AGENT_SERVICE_APPLICATION).close(); } finally {
      try { await stopAgentProcess({ dataRoot: path.join(smokeRoot, 'app-data'), mode: 'stop-owned' }); }
      finally { await host.shutdown(); }
    }
  }
}

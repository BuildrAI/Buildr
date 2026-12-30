import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { after, before, describe, test } from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createRuntime } from '../helpers/runtime-harness.ts';
import { runCliInProcess } from '../helpers/in-process-cli.ts';
import { PUBLIC_JSON_SCHEMAS, withJsonSchema } from '../../src/infrastructure/contracts/public-json.ts';

const productRoot: any = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const buildr: any = path.join(productRoot, 'bin', 'buildr.mjs');
const fixtureRuntime: any = createRuntime();
const fixtureRoot: any = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-json-contract-context-'));
const fixtureEnv: any = { ...process.env, BUILDR_APP_DATA_DIR: path.join(fixtureRoot, 'local-app') };
const fixtureContexts: any = {
  plain: path.join(fixtureRoot, 'plain'),
  codex: path.join(fixtureRoot, 'codex'),
  managed: path.join(fixtureRoot, 'managed'),
};

function spawnRun(args: any, options: any = {}): any  {
  return new Promise((resolve: any, reject: any) => {
    const child: any = spawn(process.execPath, [buildr, ...args], { cwd: productRoot, env: options.env || process.env });
    let stdout: any = '';
    let stderr: any = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: any) => { stdout += chunk; });
    child.stderr.on('data', (chunk: any) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status: any) => {
      try {
        assert.equal(status, options.expectedStatus ?? 0, `${args.join(' ')}: ${stderr || stdout}`);
        resolve(options.json === false || !stdout.trim() ? stdout : JSON.parse(stdout));
      } catch (error: any) {
        reject(error);
      }
    });
  });
}

async function run(args: any, options: any = {}): Promise<any> {
  const result = await runCliInProcess(args, options.expectedStatus ?? 0, { cwd: productRoot, env: options.env });
  return options.json === false || !result.stdout.trim() ? result.stdout : JSON.parse(result.stdout);
}

function fixtureWorkspace(t: any, context: any): any  {
  const root: any = fs.mkdtempSync(path.join(fixtureRoot, `${context}-case-`));
  // Keep peer runtime mirrors relative to this copy, not the fixture source.
  fs.cpSync(fixtureContexts[context], root, { recursive: true, verbatimSymlinks: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

before(async () => {
  await spawnRun(['init', '--source-only', '--target', fixtureContexts.plain, '--name', 'json-contracts', '--description', 'JSON contracts fixture', '--profile', 'team'], { json: false, env: fixtureEnv });
  fs.cpSync(fixtureContexts.plain, fixtureContexts.codex, { recursive: true });
  // A full runtime sync (not a bare render) completes the shared-resource entry check.
  fixtureRuntime.syncRuntime('codex', ['--target', fixtureContexts.codex]);
  fs.cpSync(fixtureContexts.codex, fixtureContexts.managed, { recursive: true });
  // init no longer writes root rules; the claude-code bridge needs a user-authored AGENTS.md to reference.
  fs.writeFileSync(path.join(fixtureContexts.managed, 'AGENTS.md'), '# json-contracts fixture rules\n');
  fixtureRuntime.syncRuntime('claude-code', ['--target', fixtureContexts.managed]);
});

after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));

describe('public JSON contracts', () => {

test('JSON helper 只接受登记 schema 和对象 payload', () => {
  assert.deepEqual(withJsonSchema(PUBLIC_JSON_SCHEMAS.doctor, { ok: true }), {
    schemaVersion: 'buildr.doctor/v2',
    ok: true,
  });
  assert.throws(() => withJsonSchema('buildr.unknown/v1', {}), /Unknown public JSON schema/);
  assert.throws(() => Reflect.apply(withJsonSchema, undefined, [PUBLIC_JSON_SCHEMAS.doctor, []]), /must be an object/);
});

test('全部 workspace JSON command family 输出登记的 schemaVersion', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'plain');
  const env: any = { ...process.env, BUILDR_APP_DATA_DIR: path.join(root, 'local-app') };

  const cases: any[] = [
    [['version', '--json'], PUBLIC_JSON_SCHEMAS.version],
    [['unknown-command', '--json'], PUBLIC_JSON_SCHEMAS.cliError, 2],
    [['runtime', 'list', '--json'], PUBLIC_JSON_SCHEMAS.runtimeList],
    [['installation', 'status', '--json'], PUBLIC_JSON_SCHEMAS.installationStatus],
    [['web', 'preview', 'list', '--json'], PUBLIC_JSON_SCHEMAS.localAppPreview],
    [['web', 'launcher', 'status', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.launcherStatus],
    [['doctor', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.doctor],
    [['commands', 'check', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.commandsCheck],
    [['component', 'list', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.componentList],
    [['component', 'check', 'openspec', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.componentCheck],
    [['builtin', 'list', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.builtinList],
    [['task', 'create', 'json-task', '--title', 'JSON Task', '--intent', '验证公开 JSON family', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.taskRecordResult],
    [['task', 'list', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.taskRecordList],
    [['task', 'changed-files', 'json-task', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.taskChangedFiles],
    [['task', 'commits', 'json-task', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.taskCommits],
    [['task', 'review', 'inspect', 'json-task', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.taskReviewOperationResult],
    [['task', 'verification', 'inspect', 'json-task', '--target', root, '--json'], PUBLIC_JSON_SCHEMAS.taskVerificationOperationResult],
  ];
  for (const [args, expected, expectedStatus = 0] of cases) {
    const runner = args[0] === 'version' || args[0] === 'unknown-command' ? spawnRun : run;
    assert.equal((await runner(args, { expectedStatus, env })).schemaVersion, expected, args.join(' '));
  }
});

test('schema registry 覆盖全部当前公开 JSON family', () => {
  assert.equal(PUBLIC_JSON_SCHEMAS.agentAssetSourceObservations, 'buildr.agent-asset-source-observations/v1');
  assert.equal(PUBLIC_JSON_SCHEMAS.agentAssetSourceResult, 'buildr.agent-asset-source-result/v1');
  assert.equal(PUBLIC_JSON_SCHEMAS.localAppPreview, 'buildr.local-app-preview/v1');
  assert.equal(PUBLIC_JSON_SCHEMAS.launcherStatus, 'buildr.launcher-status/v1');
  assert.deepEqual(Object.keys(PUBLIC_JSON_SCHEMAS).sort(), [
    'agentAssetSourceObservations',
    'agentAssetSourceResult',
    'artifactResult',
    'builtinList',
    'cliError',
    'commandsCheck',
    'componentCheck',
    'componentList',
    'doctor',
    'gitWorktreeResult',
    'installationStatus',
    'launcherStatus',
    'localAppPreview',
    'longRunningOperationSummary',
    'openspecConverge',
    'openspecConvergenceInspect',
    'openspecConvergencePreflight',
    'parentCoordinationResult',
    'parentPlan',
    'releaseAwareness',
    'runtimeList',
    'taskChangedFiles',
    'taskCommits',
    'taskRecordList',
    'taskRecordResult',
    'taskRecordView',
    'taskReviewOperationResult',
    'taskVerificationOperationResult',
    'update',
    'updateCheck',
    'verificationEvidenceCleanup',
    'version',
  ]);
});

test('doctor JSON默认compact且full必须显式请求', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'codex');
  const compact: any = await spawnRun(['doctor', '--agent', 'codex', '--target', root, '--json']);
  const explicitCompact: any = await run(['doctor', '--agent', 'codex', '--target', root, '--json', '--detail', 'compact']);
  assert.deepEqual(compact, explicitCompact);
  assert.deepEqual(Object.keys(compact), [
    'schemaVersion', 'targetRoot', 'scope', 'agentRuntime', 'productInstallation', 'releaseAwareness', 'notices', 'ok', 'summary', 'health', 'domainHealth', 'findings', 'repairPlan', 'nextSteps',
  ]);
  assert.equal(compact.releaseAwareness.schemaVersion, PUBLIC_JSON_SCHEMAS.releaseAwareness);
  assert.equal(compact.releaseAwareness.freshness.status, 'unavailable');
  assert.deepEqual(compact.notices, []);
  assert.equal(compact.health.ready, true, `Release Awareness unavailable must not block Doctor readiness: ${JSON.stringify(compact.findings)}`);
  assert.ok(Array.isArray(compact.domainHealth));
  for (const field of ['workspace', 'capabilities', 'components', 'builtins', 'commandLineTools', 'runtime']) assert.equal(field in compact, false, field);

  const full: any = await run(['doctor', '--agent', 'codex', '--target', root, '--json', '--detail', 'full']);
  for (const field of ['workspace', 'capabilities', 'components', 'builtins', 'commandLineTools', 'runtime']) assert.equal(field in full, true, field);
  for (const field of ['releaseAwareness', 'notices', 'ok', 'summary', 'health', 'domainHealth', 'findings', 'repairPlan', 'nextSteps']) assert.deepEqual(full[field], compact[field], field);
  const contracts: any = full.capabilities.graphs.flatMap((graph: any) => graph.contracts);
  assert.ok(contracts.length > 0);
  assert.ok(contracts.every((contract: any) => /^[a-f0-9]{64}$/.test(contract.digest)));
});

test('human Doctor separates npm, development, Launcher and Host identities', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'codex');
  const appData: any = path.join(root, 'human-installation-status');
  fs.mkdirSync(appData, { recursive: true });
  const instance: any = {
    schemaVersion: 'buildr.local-app-instance/v1',
    url: 'http://127.0.0.1:4317',
    secret: 'must-not-be-reported',
    pid: 2147483647,
    launcherIdentity: null,
    productIdentity: {
      channel: 'npm',
      version: '1.2.3',
      protocolIdentity: 'buildr.web-protocol/v1',
      applicationPayloadDigest: `sha256-${'a'.repeat(64)}`,
      installationIdentity: `sha256-${'b'.repeat(64)}`,
      runtime: {
        role: 'host',
        version: '24.15.0',
        executable: '/usr/local/bin/node',
        identity: `sha256-${'c'.repeat(64)}`,
      },
    },
  };
  fs.writeFileSync(path.join(appData, 'instance.json'), `${JSON.stringify(instance, null, 2)}\n`);
  const env: any = { ...process.env, BUILDR_APP_DATA_DIR: appData };
  const output: any = await run(['doctor', '--agent', 'codex', '--target', root], { json: false, env });
  for (const expected of [
    'Product installations:',
    'npm: channel=npm',
    'development: channel=development',
    'npm launcher: status=',
    'current instance: status=',
    'Runtime identities:',
    'Host Node:',
    'Development Node:',
    'Current main process:',
    'current instance: status=stale',
    'identity: Buildr=1.2.3 protocol=buildr.web-protocol/v1',
    `payload=sha256-${'a'.repeat(64)} ownership=sha256-${'b'.repeat(64)}`,
    'runtime: role=host Node=24.15.0 executable=/usr/local/bin/node',
  ]) assert.equal(output.includes(expected), true, expected);
  assert.equal(output.includes(instance.secret), false);

  const status: any = await run(['installation', 'status'], { json: false, env });
  for (const expected of [
    'npm: channel=npm status=',
    'development: channel=development status=',
    'npm launcher: status=',
    'current installation: channel=development status=current',
    'current instance: status=stale readiness=not-probed',
    'identity: channel=npm Buildr=1.2.3 protocol=buildr.web-protocol/v1',
    `payload=sha256-${'a'.repeat(64)} ownership=sha256-${'b'.repeat(64)}`,
    'runtime: role=host Node=24.15.0 executable=/usr/local/bin/node',
  ]) assert.equal(status.includes(expected), true, expected);
  assert.equal(status.includes(instance.secret), false);
});

test('doctor 严格报告 workspace identity 与独立 readiness', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'plain');

  const initialized: any = await run(['doctor', '--target', root, '--json', '--detail', 'full']);
  assert.equal(initialized.workspace.identity.state, 'valid');
  assert.equal(initialized.workspace.initialized, true);
  assert.equal(initialized.health.workspaceValid, true);
  assert.equal(typeof initialized.health.ready, 'boolean');
  assert.deepEqual(Object.keys(initialized.diagnosticProfile).sort(), ['conditional', 'core', 'id', 'specialty']);
  assert.deepEqual(initialized.agentRuntime.detectedAgents, []);
  assert.deepEqual(initialized.agentRuntime.checkedAgents, ['agents-standard']);
  assert.equal(initialized.agentRuntime.runtimeId, null);
  assert.equal(initialized.agentRuntime.adapterId, 'agents-standard');
  assert.equal(initialized.agentRuntime.diagnosticMode, 'managed-runtime-inventory');
  assert.ok(initialized.runtime.agentsStandard.length > 0);
  assert.ok(initialized.findings.some((finding: any) => finding.code === 'runtime.agents_standard_stale' && finding.userActionRequired === false));

  fs.rmSync(path.join(root, '.buildr', 'workspace.yml'));
  const incomplete: any = await run(['doctor', '--target', root, '--json', '--detail', 'full'], { expectedStatus: 1 });
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.workspace.initialized, false);
  assert.equal(incomplete.workspace.identity.state, 'incomplete');
  assert.deepEqual(incomplete.workspace.identity.missing, ['.buildr/workspace.yml']);
  assert.equal(incomplete.health.workspaceValid, false);
  assert.equal(incomplete.health.ready, false);
  assert.equal(incomplete.health.actionRequired, true);
  assert.ok(incomplete.findings.some((finding: any) => finding.code === 'workspace.identity_incomplete'));

  fs.rmSync(path.join(root, 'projects'), { recursive: true, force: true });
  const absent: any = await run(['doctor', '--target', root, '--json', '--detail', 'full'], { expectedStatus: 1 });
  assert.equal(absent.workspace.identity.state, 'absent');
  assert.deepEqual(absent.workspace.identity.missing, ['.buildr/workspace.yml', 'projects']);
  assert.ok(absent.findings.some((finding: any) => finding.code === 'workspace.not_initialized'));
});

test('Codex partial inventory 作为 assurance metadata 保留且不产生 doctor warning', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'codex');

  const report: any = await run(['doctor', '--agent', 'codex', '--target', root, '--json', '--detail', 'full']);
  assert.equal(report.findings.some((finding: any) => finding.code === 'runtime.codex_warning'), false);
  assert.equal(report.summary.warning, 0, JSON.stringify(report.findings));
  assert.deepEqual(report.runtime.agentsStandard[0].skillInventoryEvidence, {
    evidence: 'partial',
    roots: [
      { source: 'workspace', destination: 'workspace' },
      { source: 'user', destination: 'user' },
    ],
    opaqueSources: ['admin', 'system', 'plugin'],
    precedence: 'not-guaranteed',
  });
  assert.equal(report.health.ready, true);
  assert.equal(report.health.actionRequired, false);
  assert.equal(report.health.actionableCount, 0);
  assert.deepEqual(report.repairPlan, []);
  assert.deepEqual(report.nextSteps, []);
});

test('doctor 从 canonical 所有权回执发现 runtime，并明确报告旧路径迁移与 dual conflict', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'codex');
  const canonicalRoot: any = path.join(root, '.buildr', 'agent-runtime', 'workspace', 'agents-standard', 'skill-projection-ownership-receipts');
  const legacyRoot: any = path.join(root, '.agents', 'buildr', 'skill-projection-receipts', 'agents-standard');
  fs.mkdirSync(path.dirname(legacyRoot), { recursive: true });
  fs.renameSync(canonicalRoot, legacyRoot);

  const legacyOnly: any = await run(['doctor', '--agent', 'codex', '--target', root, '--json', '--detail', 'full']);
  assert.deepEqual(legacyOnly.agentRuntime.detectedAgents, ['agents-standard']);
  const runtimeFindings: any = legacyOnly.runtime.agentsStandard.flatMap((scope: any) => scope.findings);
  assert.ok(runtimeFindings.some((finding: any) => finding.code === 'runtime.skill_projection_ownership_receipt_missing'));
  assert.ok(runtimeFindings.some((finding: any) => finding.code === 'runtime.skill_projection_ownership_receipt_legacy'));

  const legacyFile: any = fs.readdirSync(legacyRoot, { recursive: true })
    .map((relative: any) => path.join(legacyRoot, relative))
    .find((file: any) => fs.existsSync(file) && fs.lstatSync(file).isFile() && file.endsWith('.json'));
  const relative: any = path.relative(legacyRoot, legacyFile);
  const canonicalFile: any = path.join(canonicalRoot, relative);
  const conflicting: any = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
  conflicting.sourceIdentity = 'conflicting-owner';
  fs.mkdirSync(path.dirname(canonicalFile), { recursive: true });
  fs.writeFileSync(canonicalFile, `${JSON.stringify(conflicting, null, 2)}\n`);

  const conflict: any = await run(['doctor', '--agent', 'codex', '--target', root, '--json', '--detail', 'full'], { expectedStatus: 1 });
  assert.match(JSON.stringify(conflict), /canonical and legacy receipts differ/);
});

test('doctor 默认只盘点受管 runtime，显式 agent 才把对应 drift 变为可操作项', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'managed');

  const healthy: any = await run(['doctor', '--target', root, '--json']);
  assert.deepEqual(healthy.agentRuntime.detectedAgents, ['claude-code', 'agents-standard']);
  assert.deepEqual(healthy.agentRuntime.checkedAgents, ['claude-code', 'agents-standard']);
  assert.equal(healthy.agentRuntime.diagnosticMode, 'managed-runtime-inventory');

  // Remove one managed mirror in the copy without touching its shared target.
  const mirror = path.join(root, '.claude', 'skills', 'buildr');
  assert.ok(fs.lstatSync(mirror).isSymbolicLink());
  fs.unlinkSync(mirror);

  const inventory: any = await run(['doctor', '--target', root, '--json']);
  const inventoryDrift: any = inventory.findings.find((finding: any) => finding.code === 'runtime.claude_code_stale');
  assert.ok(inventoryDrift, JSON.stringify(inventory.findings));
  assert.equal(inventoryDrift.userActionRequired, false);
  assert.equal(inventory.health.ready, true, JSON.stringify(inventory.findings));
  assert.equal(inventory.health.actionRequired, false);
  assert.equal(inventory.health.actionableCount, 0);
  assert.deepEqual(inventory.repairPlan, []);
  assert.deepEqual(inventory.nextSteps, []);

  const selected: any = await run(['doctor', '--agent', 'claude-code', '--target', root, '--json']);
  const selectedDrift: any = selected.findings.find((finding: any) => finding.code === 'runtime.claude_code_stale');
  assert.deepEqual(selected.agentRuntime.detectedAgents, ['claude-code', 'agents-standard']);
  assert.deepEqual(selected.agentRuntime.checkedAgents, ['claude-code']);
  assert.equal(selected.agentRuntime.diagnosticMode, 'selected-runtime');
  assert.ok(selectedDrift);
  assert.equal(selectedDrift.userActionRequired, true);
  assert.equal(selected.health.ready, false);
  assert.equal(selected.health.actionRequired, true);
  assert.equal(selected.health.actionableCount, 1);
  assert.equal(selected.repairPlan.length, 1);
  assert.equal(selected.nextSteps.length, 1);
});

test('doctor 对未登记 Project 只报告登记根因并输出去重 repair plan', async (t: any) => {
  const root: any = fixtureWorkspace(t, 'plain');
  fs.mkdirSync(path.join(root, 'projects', 'orphan'), { recursive: true });

  const report: any = await run(['doctor', '--target', root, '--json']);
  const orphanCodes: any = report.findings
    .filter((finding: any) => finding.path === 'projects/orphan')
    .map((finding: any) => finding.code);
  assert.deepEqual(orphanCodes, ['projects.unregistered']);
  assert.equal(report.health.workspaceValid, true);
  assert.equal(report.health.ready, false);
  assert.equal(report.health.actionRequired, true);
  assert.equal(report.repairPlan.filter((step: any) => step.codes.includes('projects.unregistered')).length, 1);
  assert.equal(report.nextSteps.filter((step: any) => step.codes.includes('projects.unregistered')).length, 1);

  const textReport: any = await run(['doctor', '--target', root], { json: false });
  assert.match(textReport, /Health: workspaceValid=true ready=false actionRequired=true/);
  assert.match(textReport, /Repair plan:/);
});

});


test('task list v7 is a bounded list projection rather than a record envelope', async (t:any)=>{
 const root=fixtureWorkspace(t,'plain');const env={...fixtureEnv,BUILDR_APP_DATA_DIR:path.join(root,'local-app')};
 await run(['task','create','list-contract','--title','List contract','--intent','verify list identity','--target',root,'--json'],{env});
 const value=await run(['task','list','--target',root,'--json'],{env});
 assert.equal(value.schemaVersion,PUBLIC_JSON_SCHEMAS.taskRecordList);assert.equal(value.pageSize,20);assert.equal(value.filters.status,'open');
 assert.ok(Array.isArray(value.tasks));assert.equal(typeof value.hasMore,'boolean');assert.equal(value.nextCursor,null);
 assert.equal(value.tasks[0].record.taskId,'list-contract');assert.equal('brief' in value.tasks[0].record,false);
 assert.equal('record' in value,false);assert.doesNotMatch(JSON.stringify(value),/workspace-sqlite|\.sqlite/);
});

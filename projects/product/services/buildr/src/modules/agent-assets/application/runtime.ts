import path from 'node:path';
import { consumeRuntimeAdapterOption, selectWorkspaceRuntime } from './runtime-selection.ts';
import process from 'node:process';
import { parseInstallClaudeCodeBuildrSkillArgs } from '../infrastructure/runtime/render-claude-code.ts';
import { assembleRuntimeProjection } from '../infrastructure/runtime/projection.ts';
import { RUNTIME_CHECKERS, RUNTIME_CHECK_PRINTERS } from '../infrastructure/runtime/check-runtime.ts';
import {
  RUNTIME_ADAPTERS,
  SUPPORTED_AGENT_IDS,
  runtimeDiscoveryPayload,
  selectAdapterImplementation,
} from '../infrastructure/runtime/adapter-contract.ts';
import { reconcileRuntimePlan } from '../infrastructure/runtime/runtime-reconciler.ts';
import { PUBLIC_JSON_SCHEMAS, withJsonSchema } from '../../../infrastructure/contracts/public-json.ts';

export interface RuntimeApplicationDependencies {
  assertNoUnknownOptions: typeof import('../../../infrastructure/cli-arguments.ts').assertNoUnknownOptions;
  isValidAssetId: ReturnType<typeof import('./package-maintenance/package-assets.ts').registerAgentAssetsPackageAssets>['isValidAssetId'];
  hasFlag: typeof import('../../../infrastructure/cli-arguments.ts').hasFlag;
  existsDirectory: (file: string) => boolean;
}

export function registerDomainsRuntime(dependencies: RuntimeApplicationDependencies) {
  const {
    assertNoUnknownOptions,
    isValidAssetId,
    hasFlag,
    existsDirectory,
  } = dependencies;

  function assertName(value: any, label: any): any  {
    if (!isValidAssetId(value)) {
      throw new Error(`${label} must contain only letters, digits, dots, underscores, or dashes: ${value || ''}`);
    }
  }

  function assertAgentId(value: any): any  {
    if (!isValidAssetId(value)) {
      throw new Error(`Agent id must contain only letters, digits, dots, underscores, or dashes: ${value || ''}`);
    }
  }

  function runtimeList(args: any): any  {
    assertNoUnknownOptions(args, new Set(['--json']));
    const json = hasFlag(args, '--json');
    const payload = runtimeDiscoveryPayload();
    if (json) {
      process.stdout.write(`${JSON.stringify(withJsonSchema(PUBLIC_JSON_SCHEMAS.runtimeList, payload), null, 2)}\n`);
      return;
    }

    console.log('Buildr supported Agent runtime adapters');
    console.log('');
    for (const agent of SUPPORTED_AGENT_IDS) {
      const adapter = RUNTIME_ADAPTERS[agent];
      const rulesEntry = adapter.renderCapabilities['rules-entry'];
      console.log(`- ${adapter.id} (${adapter.displayName})`);
      console.log(`  render targets: ${adapter.runtimeTargets.join(', ')}`);
      console.log(`  rules: ${rulesEntry.projection.mode}; ${rulesEntry.sourceDiscovery.mode} ${rulesEntry.sourceDiscovery.pattern}; includes ancestors: ${rulesEntry.sourceDiscovery.includesAncestors}`);
      console.log(`  sync: ${adapter.recommendedCommands.syncWorkspaceEntry}`);
      console.log(`  render: ${adapter.recommendedCommands.renderScope}`);
      console.log(`  skills render: ${adapter.recommendedCommands.renderSkillsScope}`);
      console.log(`  skill install: ${adapter.recommendedCommands.installProductSkill}`);
      console.log(`  runtime check: ${adapter.recommendedCommands.runtimeCheckScope}`);
    }
    console.log('');
    console.log('Default adapter: agents-standard. Unlisted valid runtime identities use standard files; host discovery and session consumption remain unconfirmed.');
  }

  function runtimeImplementation(adapter: any, kind: any, implementations: any): any  {
    return selectAdapterImplementation(adapter, kind, implementations);
  }

  function installProductRuntimeSkill(agent: any, args: any, options: any = {}): any  {
    const repoRoot = options.repoRoot ?? process.cwd();
    const command = options.command ?? `buildr skill install ${agent}`;
    const selectionArgs = consumeRuntimeAdapterOption(args);
    const parsed = parseInstallClaudeCodeBuildrSkillArgs(selectionArgs.args, command);
    const targetRoot = path.resolve(repoRoot, parsed.target);
    const selected = options.runtimeSelection ?? selectWorkspaceRuntime(targetRoot, { runtimeId: agent ?? null, adapterId: selectionArgs.adapterId });
    if (!existsDirectory(targetRoot)) throw new Error(`Target directory does not exist: ${targetRoot}`);
    const { plan } = assembleRuntimeProjection({ repoRoot, targetRoot, scope: '.', runtimeId: selected.runtimeId, adapterId: selected.adapterId, selection: { productSkill: true } });
    reconcileRuntimePlan(plan);
    return { targetRoot, files: [...plan.writes, ...plan.skillLinks].map((item: any) => item.targetFile), plan };
  }

  return Object.freeze({
    assertName,
    assertAgentId,
    runtimeList,
    runtimeImplementation,
    installProductRuntimeSkill,
    RUNTIME_CHECKERS,
    RUNTIME_CHECK_PRINTERS,
  });
}

import path from 'node:path';
import process from 'node:process';
import fs from 'node:fs';

import type { GitWorktreeCleanupDeliveryInput } from '../../domain/git-worktree.ts';

type GitWorktreeOperation = 'create' | 'inspect' | 'cleanup' | 'prune';
type GitWorktreeRepositoryResult = {
  selector: string;
  state: string;
  checkoutPath: string;
};
type GitWorktreeResult = {
  operation: string;
  status: string;
  taskId: string;
  repositories: GitWorktreeRepositoryResult[];
  diagnostic?: { message: string } | null;
  effects?: Array<{ type: string; branch?: string }>;
  dryRun?: boolean;
  candidates?: Array<{ taskId: string; path: string }>;
  removed?: Array<{ taskId: string; path: string }>;
  retained?: Array<{ taskId: string; path: string; reasons?: string[] }>;
};
export type GitWorktreeCliRuntime = {
  prepareGitWorktrees(input: {
    workspaceRoot: string;
    taskId: string;
    branch: string | null;
    startPoint: string;
    includes: string[];
  }): GitWorktreeResult;
  inspectGitWorktrees(input: { workspaceRoot: string; taskId: string; observedCheckouts?: unknown }): GitWorktreeResult;
  cleanupGitWorktrees(input: {
    workspaceRoot: string;
    taskId: string;
    cleanupDelivery: GitWorktreeCleanupDeliveryInput;
    allowCompleted: true;
    deleteBranch?: boolean;
    observedCheckouts?: unknown;
  }): GitWorktreeResult;
  pruneOrphanGitWorktreeEvidence(input: {
    workspaceRoot: string;
    taskId?: string | null;
    dryRun?: boolean;
  }): GitWorktreeResult;
};

type ParsedArguments = {
  taskId: string;
  targetRoot: string;
  json: boolean;
  branch: string | null;
  startPoint: string;
  includes: string[];
  cleanupDelivery: GitWorktreeCleanupDeliveryInput;
  observedCheckouts?: unknown;
  deleteBranch?: boolean;
  pruneTaskId: string | null;
  dryRun: boolean;
};

function syntax(operation: GitWorktreeOperation, message: string): Error {
  if (operation === 'prune') {
    return Object.assign(new Error(message), {
      code: 'git_worktree_cli.syntax',
      status: 400,
      usage: 'buildr worktree prune [--task <task-id>] [--dry-run] [--target <canonical-workspace>] [--json]',
    });
  }
  const options = operation === 'create'
    ? '[--branch <branch>] [--start-point <ref>] [--include <selector> ...]'
    : operation === 'cleanup'
      ? '--expected-source <selector>=<full-commit> --delivered-ref <selector>=<full-commit> [...] [--keep-branch | --delete-branch] [--observed-checkouts <json-file>]'
      : '[--observed-checkouts <json-file>]';
  return Object.assign(new Error(message), {
    code: 'git_worktree_cli.syntax',
    status: 400,
    usage: `buildr worktree ${operation} <task-id> ${options} [--target <canonical-workspace>] [--json]`.replace('  ', ' '),
  });
}

function stringValue(value: string | true | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseRepositoryPairs(
  operation: GitWorktreeOperation,
  sourceValues: readonly (string | true)[],
  targetValues: readonly (string | true)[],
): GitWorktreeCleanupDeliveryInput {
  const parse = (flag: string, entries: readonly (string | true)[]): Record<string, string> => {
    const result: Record<string, string> = {};
    for (const entry of entries) {
      if (typeof entry !== 'string') throw syntax(operation, `${flag} requires <selector>=<full-commit>.`);
      const separator = entry.indexOf('=');
      if (separator < 1 || separator === entry.length - 1) throw syntax(operation, `${flag} requires <selector>=<full-commit>.`);
      const selector = entry.slice(0, separator);
      if (Object.hasOwn(result, selector)) throw syntax(operation, `Duplicate repository selector: ${selector}`);
      result[selector] = entry.slice(separator + 1);
    }
    return result;
  };
  const expectedSources = parse('--expected-source', sourceValues);
  const deliveredRefs = parse('--delivered-ref', targetValues);
  if (!Object.keys(expectedSources).length || JSON.stringify(Object.keys(expectedSources).sort()) !== JSON.stringify(Object.keys(deliveredRefs).sort())) {
    throw syntax(operation, 'cleanup requires paired --expected-source and --delivered-ref values.');
  }
  return { expectedSources, deliveredRefs };
}

function parse(operation: GitWorktreeOperation, args: readonly string[]): ParsedArguments {
  const allowed = operation === 'create'
    ? new Set(['--branch', '--start-point', '--include', '--target', '--json'])
    : operation === 'cleanup'
      ? new Set(['--keep-branch', '--delete-branch', '--expected-source', '--delivered-ref', '--observed-checkouts', '--target', '--json'])
      : operation === 'prune'
        ? new Set(['--task', '--dry-run', '--target', '--json'])
        : new Set(['--observed-checkouts', '--target', '--json']);
  const flags = new Set(['--json', '--dry-run', '--keep-branch', '--delete-branch']);
  const repeatable = new Set(['--include', '--expected-source', '--delivered-ref']);
  const values = new Map<string, Array<string | true>>();
  const positions: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      positions.push(arg);
      continue;
    }
    if (!allowed.has(arg)) throw syntax(operation, `Unknown argument: ${arg}`);
    const entries = values.get(arg) ?? [];
    if (!repeatable.has(arg) && entries.length) throw syntax(operation, `Argument may only be provided once: ${arg}`);
    if (flags.has(arg)) entries.push(true);
    else {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw syntax(operation, `Missing value for ${arg}`);
      entries.push(value);
      index += 1;
    }
    values.set(arg, entries);
  }
  if (operation === 'prune') {
    if (positions.length > 0) throw syntax(operation, 'worktree prune does not accept positional arguments; use --task <task-id>.');
  } else if (positions.length !== 1) {
    throw syntax(operation, `worktree ${operation} requires exactly one <task-id>.`);
  }
  const one = (name: string): string | true | undefined => values.get(name)?.[0];
  if (one('--keep-branch') && one('--delete-branch')) throw syntax(operation, '分支保留与删除不能同时指定。');
  const observationFile = stringValue(one('--observed-checkouts'));
  let observedCheckouts: unknown;
  if (observationFile) {
    try {
      const stat = fs.statSync(observationFile);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('输入必须是小于 1 MiB 的 JSON 文件。');
      observedCheckouts = JSON.parse(fs.readFileSync(observationFile, 'utf8'));
    } catch (error) {
      throw syntax(operation, `无法读取 --observed-checkouts：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    taskId: positions[0] ?? '*',
    targetRoot: path.resolve(stringValue(one('--target')) ?? process.cwd()),
    json: one('--json') === true,
    branch: stringValue(one('--branch')) ?? null,
    startPoint: stringValue(one('--start-point')) ?? 'HEAD',
    includes: (values.get('--include') ?? []).filter((value): value is string => typeof value === 'string'),
    cleanupDelivery: operation === 'cleanup'
      ? parseRepositoryPairs(operation, values.get('--expected-source') ?? [], values.get('--delivered-ref') ?? [])
      : {},
    observedCheckouts,
    deleteBranch: one('--keep-branch') ? false : one('--delete-branch') ? true : undefined,
    pruneTaskId: stringValue(one('--task')) ?? null,
    dryRun: one('--dry-run') === true,
  };
}

function print(payload: GitWorktreeResult, json: boolean): GitWorktreeResult {
  if (json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  else {
    console.log(`Git worktree ${payload.operation}: ${payload.status}`);
    if (payload.operation === 'prune') {
      if (payload.taskId !== '*') console.log(`Task: ${payload.taskId}`);
      if (payload.dryRun) {
        for (const candidate of payload.candidates ?? []) console.log(`candidate: ${candidate.taskId} ${candidate.path}`);
      } else {
        for (const entry of payload.removed ?? []) console.log(`removed: ${entry.taskId} ${entry.path}`);
      }
      for (const entry of payload.retained ?? []) console.log(`retained: ${entry.taskId} ${entry.path}${entry.reasons?.length ? ` (${entry.reasons.join(', ')})` : ''}`);
    } else {
      console.log(`Task: ${payload.taskId}`);
      for (const effect of payload.effects ?? []) if (effect.type === 'local-branch-retained') console.log(`retained branch: ${effect.branch}`);
      for (const repository of payload.repositories) console.log(`${repository.selector}: ${repository.state} ${repository.checkoutPath}`);
    }
    if (payload.diagnostic) console.error(payload.diagnostic.message);
  }
  if (payload.status === 'blocked') process.exitCode = 1;
  return payload;
}

export function gitWorktreeCommand(runtime: GitWorktreeCliRuntime, operation: GitWorktreeOperation, args: readonly string[]): GitWorktreeResult {
  const parsed = parse(operation, args);
  if (operation === 'create') {
    return print(runtime.prepareGitWorktrees({
      workspaceRoot: parsed.targetRoot,
      taskId: parsed.taskId,
      branch: parsed.branch,
      startPoint: parsed.startPoint,
      includes: parsed.includes,
    }), parsed.json);
  }
  if (operation === 'inspect') {
    return print(runtime.inspectGitWorktrees({ workspaceRoot: parsed.targetRoot, taskId: parsed.taskId, observedCheckouts: parsed.observedCheckouts }), parsed.json);
  }
  if (operation === 'prune') {
    return print(runtime.pruneOrphanGitWorktreeEvidence({
      workspaceRoot: parsed.targetRoot,
      taskId: parsed.pruneTaskId,
      dryRun: parsed.dryRun,
    }), parsed.json);
  }
  return print(runtime.cleanupGitWorktrees({
    workspaceRoot: parsed.targetRoot,
    taskId: parsed.taskId,
    cleanupDelivery: parsed.cleanupDelivery,
    allowCompleted: true,
    deleteBranch: parsed.deleteBranch,
    observedCheckouts: parsed.observedCheckouts,
  }), parsed.json);
}

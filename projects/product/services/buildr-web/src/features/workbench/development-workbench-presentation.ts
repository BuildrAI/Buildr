import { executionSessionKey } from './execution-session-pull-requests.ts';

const deliveryStates = {
  ready: { label: '待交付', hint: 'ready' },
  keep: { label: '保留现场', hint: '目标已保留，不再自动推进或归档。保留不代表已完成。' },
  idle: { label: '已交付', hint: '目标已交付，尚未标记为已完成。' },
} as const;

export function deliveryPresentation(task: { status: string; delivery?: keyof typeof deliveryStates; attention?: unknown }) {
  return task.status === 'active' && !task.attention && task.delivery ? deliveryStates[task.delivery] : undefined;
}

export const DEFAULT_VISIBLE_MATERIALS = 3;
export const EXPECTED_INLINE_MAX_CHARS = 160;
export const EXPECTED_INLINE_MAX_LINES = 3;

export type MaterialEntry<M, L> =
  | { kind: 'material'; item: M }
  | { kind: 'link'; item: L };

export function formatLocalMaterialMeta(
  material: { workspaceId: string; format: 'markdown' | 'sql' | 'text' },
  taskWorkspaceIds: readonly string[],
  workspaceNames: Readonly<Record<string, string>>,
): string {
  const sameSingleWorkspace = taskWorkspaceIds.length === 1 && taskWorkspaceIds[0] === material.workspaceId;
  const parts: string[] = [];
  if (!sameSingleWorkspace) {
    parts.push(workspaceNames[material.workspaceId] ?? material.workspaceId.slice(0, 8));
  }
  if (material.format === 'sql') {
    parts.push('SQL');
  } else if (material.format === 'text') {
    parts.push('文本');
  }
  return parts.join(' · ');
}

export function partitionWorkMaterials<M, L>(
  materials: readonly M[],
  links: readonly L[],
  limit = DEFAULT_VISIBLE_MATERIALS,
): { visible: MaterialEntry<M, L>[]; hidden: MaterialEntry<M, L>[]; total: number } {
  const ordered: MaterialEntry<M, L>[] = [
    ...[...materials].reverse().map(item => ({ kind: 'material' as const, item })),
    ...[...links].reverse().map(item => ({ kind: 'link' as const, item })),
  ];
  const total = ordered.length;
  if (total <= limit) {
    return { visible: ordered, hidden: [], total };
  }
  return {
    visible: ordered.slice(0, limit),
    hidden: ordered.slice(limit),
    total,
  };
}

export function orderExecutionSessions<S extends { sessionId: string; deviceId?: string }>(
  sessions: readonly S[],
  pullRequests?: ReadonlyMap<string, readonly { statusLabel: string }[]>,
): S[] {
  const reversed = [...sessions].reverse();
  const active: S[] = [];
  const rest: S[] = [];
  for (const session of reversed) {
    const prs = pullRequests?.get(executionSessionKey(session));
    const hasActivePr = Boolean(prs?.some(pr => pr.statusLabel === '跟进中'));
    if (hasActivePr) active.push(session);
    else rest.push(session);
  }
  return [...active, ...rest];
}

export function hasActiveSessionPullRequest<S extends { sessionId: string; deviceId?: string }>(
  sessions: readonly S[],
  pullRequests?: ReadonlyMap<string, readonly { statusLabel: string }[]>,
): boolean {
  if (!pullRequests?.size) return false;
  return sessions.some(session => pullRequests.get(executionSessionKey(session))?.some(pr => pr.statusLabel === '跟进中'));
}

export function normalizeTextForDedup(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').replace(/[。；;!！?？\s]+$/u, '').toLowerCase();
}

export function shouldShowNextStep(task: {
  status: string;
  progress?: string;
  nextStep?: string;
  attention?: { kind: string; reason: string } | null;
}): boolean {
  const nextStep = task.nextStep?.trim();
  if (!nextStep) return false;
  const normalizedNext = normalizeTextForDedup(nextStep);
  if (task.status === 'active' && task.attention?.reason?.trim()) {
    if (normalizedNext === normalizeTextForDedup(task.attention.reason)) return false;
  }
  if (task.progress?.trim() && normalizedNext === normalizeTextForDedup(task.progress)) {
    return false;
  }
  return true;
}

export function shouldCollapseExpectedByDefault(task: {
  expected: string;
  progress?: string;
  nextStep?: string;
  attention?: { reason: string } | null;
  result?: { summary: string } | null;
}): boolean {
  const expected = task.expected.trim();
  if (!expected) return false;
  const hasOtherPrimaryBody = Boolean(
    task.progress?.trim()
    || task.nextStep?.trim()
    || task.attention?.reason?.trim()
    || task.result?.summary?.trim(),
  );
  if (!hasOtherPrimaryBody) return false;
  const nonEmptyLines = expected.split(/\r?\n/).filter(line => line.trim().length > 0).length;
  return expected.length > EXPECTED_INLINE_MAX_CHARS || nonEmptyLines > EXPECTED_INLINE_MAX_LINES;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const STRUCTURAL_LINE = /^(?: {0,3}(?:#{1,6}(?:[ \t]|$)|>|(?:[-*+]|\d+[.)])[ \t]|(?:[-*_][ \t]*){3,}$|\||(?:`{3,}|~{3,}))|(?:\t| {2,}))/;
const TABLE_SEPARATOR_OR_PIPE = /^ {0,3}(?:\||[-:]+\|)/;

function isPlainProseLine(line: string): boolean {
  if (!line.trim()) return false;
  if (STRUCTURAL_LINE.test(line) || TABLE_SEPARATOR_OR_PIPE.test(line)) return false;
  return true;
}

function closingFenceFor(line: string, fence: { marker: string; length: number }): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(match && match[1][0] === fence.marker && match[1].length >= fence.length);
}

/**
 * Preserve intentional single line breaks inside legacy plain-text summaries while keeping
 * Markdown blocks (lists, headings, tables, quotes, fenced code) intact for MarkdownHost.
 */
export function prepareWorkbenchMarkdown(raw: string): string {
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  const lines = normalized.split('\n');
  const out: string[] = [];
  let activeFence: { marker: string; length: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (activeFence) {
      out.push(line);
      if (closingFenceFor(line, activeFence)) activeFence = null;
      continue;
    }
    const openMatch = FENCE_OPEN.exec(line);
    if (openMatch && !(openMatch[1][0] === '`' && openMatch[2].includes('`'))) {
      activeFence = { marker: openMatch[1][0], length: openMatch[1].length };
      out.push(line);
      continue;
    }
    const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
    if (nextLine && isPlainProseLine(line) && isPlainProseLine(nextLine) && !line.endsWith('  ')) {
      out.push(`${line}  `);
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

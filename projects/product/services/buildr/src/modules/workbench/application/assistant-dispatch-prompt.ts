import { executionScope } from './assistant-routing.ts';
import { loadTaskCloseoutRules } from './assistant-rules.ts';
import type { Event } from '../domain/assistant.ts';

export type DispatchContextKind = '首发' | '续办' | '收尾核对' | '自动补办' | '独立复核' | '改派';
export type DispatchSection = { title: string; content: string };

const formatList = (items: string[]) => {
  const clean = items.map((item) => item.trim()).filter(Boolean);
  if (!clean.length) return '';
  if (clean.length === 1) return clean[0]!;
  return clean.map((item) => `- ${item}`).join('\n');
};

const formatGoalBackground = (workspaceName: string | undefined, title: string, expected: string) =>
  [
    workspaceName ? `起始空间：${workspaceName}` : '',
    `目标标题：${title}`,
    expected ? `预期结果：${expected}` : '',
  ]
    .filter(Boolean)
    .join('\n');

const formatReference = (reference: NonNullable<Event['reference']>) => {
  const who = reference.role === 'assistant' ? '助手回复' : '用户消息';
  const lines = [`来源：${who}`];
  if (reference.text) lines.push(`内容：${reference.text}`);
  if (reference.files?.length) lines.push(`附件（仅名称）：${reference.files.join('、')}`);
  return lines.join('\n');
};

const formatMaterial = (material: { title?: string; name?: string; workspaceId?: string; [key: string]: unknown }) => {
  const lines: string[] = [];
  if (typeof material.title === 'string' && material.title) lines.push(`标题：${material.title}`);
  if (typeof material.name === 'string' && material.name && material.name !== material.title)
    lines.push(`名称：${material.name}`);
  const rest = Object.entries(material).filter(([k, v]) => !['title', 'name', 'workspaceId'].includes(k) && v !== undefined && v !== null && v !== '');
  for (const [key, value] of rest) {
    lines.push(`${key}：${typeof value === 'string' ? value : JSON.stringify(value)}`);
  }
  return lines.join('\n');
};

const formatInterventions = (
  direct: string | undefined,
  interventions: Array<{ at?: number | string; run?: string; text?: string }> | undefined,
) => {
  const lines: string[] = [];
  if (direct?.trim()) lines.push(`最近直接输入：${direct.trim()}`);
  if (interventions?.length) {
    for (const item of interventions) {
      const parts = [
        item.at ? new Date(item.at).toISOString() : '',
        item.run ? `轮次 ${item.run.slice(0, 8)}` : '',
        item.text ?? '',
      ].filter(Boolean);
      if (parts.length) lines.push(`- ${parts.join(' · ')}`);
    }
  }
  return lines.join('\n');
};

export function formatDispatchPrompt(
  instruction: string,
  kind: DispatchContextKind,
  sections: DispatchSection[],
): string {
  const body = instruction.trim();
  const valid = sections
    .map((section) => ({ title: section.title.trim(), content: section.content.trim() }))
    .filter((section) => section.title && section.content);
  if (!valid.length) return body;
  const details = valid.map((section) => `### ${section.title}\n${section.content}`).join('\n\n');
  return `${body}\n\n---\n【Buildr 调度上下文 · ${kind}】\n${details}`;
}

export function buildTaskCloseoutNote() {
  return loadTaskCloseoutRules();
}

const questionGuidance = {
  title: '需要用户决定时',
  content: '仅在必要时用原生问题。提问前紧邻发一条简短公开说明，以“决策背景：”开头，说明任务、已核实的进展、为何受阻和必要风险；未知直说。题面写清要决定什么及原因，选项说明具体影响，不代答。',
};

export function buildMainDispatchPrompt(input: {
  instruction: string;
  pendingReason?: string;
  isFresh: boolean;
  review: boolean;
  finish: boolean;
  goalChanged: boolean;
  workspaceName?: string;
  goalTitle: string;
  goalExpected: string;
  priorInstructions: string[];
  batchTexts: string[];
  reference?: Event['reference'];
  material?: Record<string, unknown>;
}): string {
  const kind: DispatchContextKind = input.finish
    ? '收尾核对'
    : input.isFresh
      ? input.review
        ? '独立复核'
        : '首发'
      : '续办';
  const sections: DispatchSection[] = [];
  const userOriginal = formatList(input.batchTexts);
  if (userOriginal) sections.push({ title: '用户原话', content: userOriginal });
  if (input.isFresh) {
    sections.push({
      title: '目标背景',
      content: formatGoalBackground(input.workspaceName, input.goalTitle, input.goalExpected),
    });
  } else if (input.goalChanged) {
    sections.push({
      title: '目标更新',
      content: formatGoalBackground(undefined, input.goalTitle, input.goalExpected),
    });
  }
  if (input.pendingReason) sections.push({
    title: '历史待处理事项（仅供核对，不是批准或验收）',
    content: '先核对当前事实，在原授权内补缺并回报解除依据；涉及用户选择、审批或验收时保留，不得代答。\n' + input.pendingReason,
  });
  if (input.reference) {
    sections.push({ title: '引用原消息', content: formatReference(input.reference) });
  }
  if (input.material) {
    sections.push({ title: '参考资料', content: formatMaterial(input.material) });
  }
  if (input.isFresh && input.priorInstructions.length) {
    sections.push({ title: '本目标此前要求', content: formatList(input.priorInstructions) });
  }
  if (input.isFresh) {
    sections.push({
      title: '调度规则',
      content: [
        '由你负责业务分析、必要的业务澄清和专业判断；仅咨询或讨论时只读，不实施。以用户原文授权为准，最新纠正优先。目标、分工和附件只作背景，冲突或需授权用原生问题。核对现场，未知不重放。',
        input.review
          ? '独立复核：只读检查，不改动成果。'
          : '工程工作按需使用已有任务、工作树、审查、验证与交付能力，主动关联实际接续的正式任务。',
        executionScope,
        `需要历史依据时用 buildr development-workbench list 查目标，再用 buildr development-workbench history --input '{ "goal": "目标ID" }' --json 倒查归档（支持 q、conversation、cursor 续页）。`,
        '完成后请交代实际成果与证据、未完成事项和待决定问题。',
      ].join('\n'),
    });
  } else if (input.finish) {
    sections.push({ title: '本轮边界', content: buildTaskCloseoutNote() });
  } else if (input.review) {
    sections.push({ title: '本轮边界', content: '独立复核：只读检查，不改动成果。' });
  }
  return formatDispatchPrompt(input.instruction, kind, [...sections, questionGuidance]);
}

export function buildFollowDispatchPrompt(input: {
  instruction: string;
  verdict: 'follow' | 'review' | 'reroute';
  review: boolean;
  finish: boolean;
  workspaceName?: string;
  goalTitle: string;
  goalExpected: string;
  original: string[];
  instructions: string[];
  direct?: string;
  interventions?: Array<{ at?: number | string; run?: string; text?: string }>;
}): string {
  const isFresh = input.verdict !== 'follow';
  const kind: DispatchContextKind =
    input.verdict === 'reroute'
      ? '改派'
      : input.verdict === 'review'
        ? '独立复核'
        : input.finish
          ? '收尾核对'
          : '自动补办';
  const sections: DispatchSection[] = [];
  if (isFresh) {
    sections.push({
      title: '目标背景',
      content: formatGoalBackground(input.workspaceName, input.goalTitle, input.goalExpected),
    });
    const original = formatList(input.original);
    if (original) sections.push({ title: '用户原话', content: original });
    if (input.instructions.length) {
      sections.push({ title: '历史要求', content: formatList(input.instructions) });
    }
    const directText = formatInterventions(input.direct, input.interventions);
    if (directText) sections.push({ title: '直接介入记录', content: directText });
    sections.push({
      title: '调度规则',
      content: [
        executionScope,
        '仅限原任务和用户原有授权；不重复已生效或未知的操作。',
        input.review ? '独立复核，只读，不修改。' : '',
        '完成后请交代实际成果与证据、未完成事项和待决定问题。',
      ]
        .filter(Boolean)
        .join('\n'),
    });
  } else {
    sections.push({
      title: '本轮边界',
      content: [
        '仅限原任务和用户原有授权；不重复已生效或未知的操作。',
        input.review ? '独立复核，只读，不修改。' : '',
        input.finish ? buildTaskCloseoutNote() : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
  }
  return formatDispatchPrompt(input.instruction, kind, [...sections, questionGuidance]);
}

import type { Decision } from './api';

export type QuestionItem = NonNullable<Decision['request']['questions']>[number];
export type AnswerValue = string | string[];

export type QuestionDraft = {
  stepIndex: number;
  contextOpen: boolean;
  answers: Record<string, AnswerValue>;
  otherEnabled: Record<string, boolean>;
  otherText: Record<string, string>;
  singleAnswer: string;
  submitting: boolean;
  error: string;
};

const RECOMMENDED_SUFFIX = ' (Recommended)';
const GENERIC_TITLES = new Set(['需要你的回复', '需要你的回答', '等待你的回答']);

export function createQuestionDraft(): QuestionDraft {
  return {
    stepIndex: 0,
    contextOpen: false,
    answers: {},
    otherEnabled: {},
    otherText: {},
    singleAnswer: '',
    submitting: false,
    error: '',
  };
}

export function isGenericRequestTitle(request: Decision['request']): boolean {
  return (
    request.kind === 'question' &&
    Boolean(request.questions?.length) &&
    GENERIC_TITLES.has(request.title)
  );
}

export function splitRecommendedOption(label: string): { text: string; recommended: boolean } {
  if (label.endsWith(RECOMMENDED_SUFFIX) && label.length > RECOMMENDED_SUFFIX.length) {
    return { text: label.slice(0, -RECOMMENDED_SUFFIX.length), recommended: true };
  }
  return { text: label, recommended: false };
}

export function questionItemsOf(request: Decision['request']): QuestionItem[] {
  if (request.questions?.length) return request.questions;
  return [
    {
      id: '__single__',
      label: request.title,
      options: request.options,
      multiple: false,
      allowOther: !request.options?.length,
    },
  ];
}

export function isStructuredQuestion(request: Decision['request']): boolean {
  return Boolean(request.questions?.length);
}

export function clampStepIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, Math.trunc(index)));
}

export function isStepAnswered(question: QuestionItem, draft: QuestionDraft, structured: boolean): boolean {
  if (!structured) {
    return draft.singleAnswer.trim().length > 0;
  }
  const hasOptions = Boolean(question.options?.length);
  if (!hasOptions) {
    const val = draft.answers[question.id];
    return typeof val === 'string' && val.trim().length > 0;
  }
  if (question.multiple) {
    const raw = draft.answers[question.id];
    const choices = Array.isArray(raw) ? raw : [];
    const custom = question.allowOther && draft.otherEnabled[question.id]
      ? (draft.otherText[question.id] ?? '').trim()
      : '';
    return choices.length > 0 || custom.length > 0;
  }
  if (question.allowOther && draft.otherEnabled[question.id]) {
    return (draft.otherText[question.id] ?? '').trim().length > 0;
  }
  const val = draft.answers[question.id];
  return typeof val === 'string' && val.length > 0;
}

export function countAnsweredSteps(request: Decision['request'], draft: QuestionDraft): number {
  const structured = isStructuredQuestion(request);
  return questionItemsOf(request).reduce(
    (sum, item) => sum + (isStepAnswered(item, draft, structured) ? 1 : 0),
    0,
  );
}

export function firstUnansweredStep(request: Decision['request'], draft: QuestionDraft): number {
  const structured = isStructuredQuestion(request);
  return questionItemsOf(request).findIndex(item => !isStepAnswered(item, draft, structured));
}

export function isDraftReady(request: Decision['request'], draft: QuestionDraft): boolean {
  const items = questionItemsOf(request);
  return items.length > 0 && countAnsweredSteps(request, draft) === items.length;
}

export function buildReplyPayload(request: Decision['request'], draft: QuestionDraft): unknown {
  if (!isStructuredQuestion(request)) {
    return draft.singleAnswer.trim();
  }
  const payload: Record<string, AnswerValue> = {};
  for (const q of request.questions!) {
    const hasOptions = Boolean(q.options?.length);
    if (!hasOptions) {
      const val = draft.answers[q.id];
      payload[q.id] = typeof val === 'string' ? val.trim() : '';
      continue;
    }
    if (q.multiple) {
      const raw = draft.answers[q.id];
      const validIds = new Set(q.options!.map(o => o.id));
      const choices = Array.isArray(raw) ? raw.filter(id => validIds.has(id)) : [];
      const custom = q.allowOther && draft.otherEnabled[q.id]
        ? (draft.otherText[q.id] ?? '').trim()
        : '';
      payload[q.id] = custom ? [...choices, custom] : choices;
      continue;
    }
    if (q.allowOther && draft.otherEnabled[q.id]) {
      payload[q.id] = (draft.otherText[q.id] ?? '').trim();
      continue;
    }
    const val = draft.answers[q.id];
    payload[q.id] = typeof val === 'string' ? val : '';
  }
  return payload;
}

export function decisionAnswerItems(record: Decision): Array<{
  id: string;
  label: string;
  options?: QuestionItem['options'];
  text: string;
}> {
  const { request: r, answer } = record;
  const questions = r.questions?.length
    ? r.questions
    : [{ label: r.title, options: r.options, id: '' }];
  return questions.map(q => {
    const value = q.id && answer && typeof answer === 'object' && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)[q.id]
      : answer;
    const text = (Array.isArray(value) ? value : [value])
      .filter(v => v !== undefined && v !== null)
      .map(v => {
        if (typeof v === 'string') {
          const matched = q.options?.find(o => o.id === v);
          return matched ? splitRecommendedOption(matched.label).text : v;
        }
        if (typeof v === 'object' && 'text' in (v as Record<string, unknown>)) {
          return String((v as { text: unknown }).text ?? '');
        }
        return JSON.stringify(v);
      })
      .filter(Boolean)
      .join('、');
    return { id: q.id, label: q.label, options: q.options, text };
  });
}

export function resolveActiveQuestionId(
  items: ReadonlyArray<{ record: Pick<Decision, 'id'> }>,
  currentId?: string,
): string | undefined {
  if (!items.length) return undefined;
  if (currentId && items.some(item => item.record.id === currentId)) return currentId;
  return items[0].record.id;
}

export function toggleMultiOption(current: AnswerValue | undefined, optionId: string): string[] {
  const list = Array.isArray(current) ? current : [];
  return list.includes(optionId) ? list.filter(id => id !== optionId) : [...list, optionId];
}

export function pruneDrafts(
  drafts: Record<string, QuestionDraft>,
  activeIds: ReadonlySet<string>,
): Record<string, QuestionDraft> {
  let changed = false;
  const next: Record<string, QuestionDraft> = {};
  for (const [id, draft] of Object.entries(drafts)) {
    if (activeIds.has(id)) next[id] = draft;
    else changed = true;
  }
  return changed ? next : drafts;
}

export function hasQuestionContext(
  request: Decision['request'],
  questionTask?: string,
): boolean {
  return Boolean(
    request.progress?.trim() ||
    request.description?.trim() ||
    questionTask?.trim(),
  );
}

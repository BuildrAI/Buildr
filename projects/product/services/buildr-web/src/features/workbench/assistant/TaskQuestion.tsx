import { useEffect, useRef } from 'react';
import { Button } from 'antd';
import type { Decision, Job } from './api';
import { PendingOperation } from './api';
import {
  buildReplyPayload,
  clampStepIndex,
  countAnsweredSteps,
  createQuestionDraft,
  decisionAnswerItems,
  firstUnansweredStep,
  hasQuestionContext,
  isDraftReady,
  isGenericRequestTitle,
  isStructuredQuestion,
  questionItemsOf,
  resolveActiveQuestionId,
  splitRecommendedOption,
  toggleMultiOption,
  type QuestionDraft,
} from './question-draft';

export type QuestionEntry = { item: Job; record: Decision };

const labels = { pending: '待回答', unknown: '待确认', expired: '已失效', answered: '已回答' };

export function promptOf({ request: r }: Decision) {
  return r.questions?.map(q => q.label).join(' · ') || r.title;
}

function formatConfirmTime(value?: string | number) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Concise merged confirmation bubble appended to the end of the main chat after receipt. */
export function ConfirmBubble({ record, at }: { record: Decision; at?: number }) {
  const items = decisionAnswerItems(record);
  const timeText = formatConfirmTime(record.answeredAt ?? at);
  return (
    <article className="bot-message decision-confirm-bubble" aria-label={`已确认：${record.title}`}>
      <div className="confirm-bubble-head">
        <span className="confirm-bubble-check" aria-hidden="true">✓</span>
        <strong>已确认 · {record.title}</strong>
        {timeText && <time dateTime={record.answeredAt}>{timeText}</time>}
      </div>
      <ul className="confirm-bubble-list">
        {items.map((item, idx) => (
          <li key={item.id || String(idx)}>
            <strong>{item.label}：</strong>
            {item.text || '（无内容）'}
          </li>
        ))}
      </ul>
    </article>
  );
}

/** Retained compact card for expired requests and legacy answered records without confirmation bubbles. */
export function QuestionSummary({
  record,
  open,
  source,
}: {
  record: Decision;
  open?: () => void;
  source?: () => void;
}) {
  const { request: r, status } = record;
  const items = decisionAnswerItems(record);
  const count = items.reduce((n, q) => n + (q.options?.length ?? 0), 0);
  const custom = !r.questions?.length || r.questions.some(q => q.allowOther || !q.options?.length);
  return (
    <article className="decision-summary" data-status={status}>
      <header>
        <b>{labels[status]}</b>
        <button type="button" disabled={!source} onClick={source}>
          {record.title}
          {source && ' ↗'}
        </button>
      </header>
      <strong title={promptOf(record)}>{promptOf(record)}</strong>
      <footer>
        {status === 'answered' ? (
          <>
            <span>你的回答：{items.map(q => q.text).join('；')}</span>
            <time dateTime={record.answeredAt}>
              {record.answeredAt &&
                new Date(record.answeredAt).toLocaleString([], {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
            </time>
          </>
        ) : (
          <span>
            {count ? `${count} 个选项` : '自由回答'}
            {count > 0 && custom && ' · 可自定义回答'}
          </span>
        )}
        {status === 'pending' && open && (
          <Button size="small" onClick={open}>
            查看并回答
          </Button>
        )}
      </footer>
    </article>
  );
}

type QuestionDockProps = {
  items: QuestionEntry[];
  activeId?: string;
  onSelect: (id: string) => void;
  collapsed: boolean;
  onToggleCollapsed: (next: boolean) => void;
  drafts: Record<string, QuestionDraft>;
  onUpdateDraft: (id: string, updater: (prev: QuestionDraft) => QuestionDraft) => void;
  busy: boolean;
  unknownIds: string[];
  onSubmit: (item: Job, record: Decision, answer: unknown) => Promise<boolean>;
};

export function QuestionDock({
  items,
  activeId,
  onSelect,
  collapsed,
  onToggleCollapsed,
  drafts,
  onUpdateDraft,
  busy,
  unknownIds,
  onSubmit,
}: QuestionDockProps) {
  const otherInputRef = useRef<HTMLTextAreaElement>(null);
  const focusOtherNext = useRef(false);

  useEffect(() => {
    if (focusOtherNext.current && otherInputRef.current) {
      focusOtherNext.current = false;
      otherInputRef.current.focus();
    }
  });

  if (!items.length) return null;

  const resolvedId = resolveActiveQuestionId(items, activeId)!;
  const current = items.find(entry => entry.record.id === resolvedId) ?? items[0];
  const { item: activeJob, record: activeRecord } = current;
  const r = activeRecord.request;
  const draft = drafts[activeRecord.id] ?? createQuestionDraft();
  const structured = isStructuredQuestion(r);
  const questions = questionItemsOf(r);
  const total = questions.length;
  const stepIndex = clampStepIndex(draft.stepIndex, total);
  const q = questions[stepIndex];
  const answeredCount = countAnsweredSteps(r, draft);
  const allDone = isDraftReady(r, draft);
  const remaining = total - answeredCount;
  const isUnknown = activeRecord.status === 'unknown' || unknownIds.includes(activeRecord.id);
  const isSubmitting = draft.submitting;
  const locked = busy || !!activeJob.stopping || isSubmitting || isUnknown || activeRecord.status !== 'pending';
  const showContext = hasQuestionContext(r, activeJob.questionTask);
  const showRequestHeading = structured && !isGenericRequestTitle(r);

  const patchDraft = (updater: (prev: QuestionDraft) => QuestionDraft) => {
    onUpdateDraft(activeRecord.id, updater);
  };

  if (collapsed) {
    return (
      <div className="bot-question-dock">
        <button
          type="button"
          className="q-collapsed-bar"
          aria-expanded="false"
          onClick={() => onToggleCollapsed(false)}
        >
          <span className="q-count-pill">
            {items.length > 1 ? `${items.length} 个任务待回答` : isUnknown ? '待确认' : '待回答'}
          </span>
          <span className="q-collapsed-copy">
            <span className="q-collapsed-title">{activeJob.title}</span>
            <span className="q-collapsed-draft">
              {answeredCount > 0 ? `已暂存 ${answeredCount}/${total} 题` : `共 ${total} 题`}
            </span>
          </span>
          <span className="q-expand-label">展开回答 ▴</span>
        </button>
      </div>
    );
  }

  const options = q.options ?? [];
  const hasOptions = options.length > 0;
  const selectedMulti = Array.isArray(draft.answers[q.id]) ? (draft.answers[q.id] as string[]) : [];
  const singleValue = structured
    ? typeof draft.answers[q.id] === 'string'
      ? (draft.answers[q.id] as string)
      : ''
    : draft.singleAnswer;
  const otherActive = hasOptions && Boolean(q.allowOther) && Boolean(draft.otherEnabled[q.id]);

  const handleSubmit = async () => {
    if (!allDone || locked) return;
    const payload = buildReplyPayload(r, draft);
    patchDraft(prev => ({ ...prev, submitting: true, error: '' }));
    try {
      const submitted = await onSubmit(activeJob, activeRecord, payload);
      if (!submitted) {
        patchDraft(prev => ({ ...prev, submitting: false }));
      }
    } catch (error) {
      patchDraft(prev => ({
        ...prev,
        submitting: false,
        error:
          error instanceof PendingOperation
            ? '结果待确认，请勿重复提交。'
            : `回答失败，可重试。${error instanceof Error ? error.message : ''}`,
      }));
    }
  };

  return (
    <div className="bot-question-dock">
      <section className="q-card" aria-label={`任务提问：${activeJob.title}`}>
        <div className="q-card-head">
          <div className="q-head-main">
            {items.length >= 2 ? (
              <>
                <span className="q-count-pill">{items.length} 个任务待回答</span>
                <div className="q-task-tabs" role="tablist" aria-label="切换待回答任务">
                  {items.map(entry => {
                    const tDraft = drafts[entry.record.id] ?? createQuestionDraft();
                    const tTotal = questionItemsOf(entry.record.request).length;
                    const tDone = countAnsweredSteps(entry.record.request, tDraft);
                    const tUnknown = entry.record.status === 'unknown' || unknownIds.includes(entry.record.id);
                    const selected = entry.record.id === activeRecord.id;
                    return (
                      <button
                        key={entry.record.id}
                        type="button"
                        role="tab"
                        className="q-task-tab"
                        aria-selected={selected}
                        disabled={isSubmitting && !selected}
                        onClick={() => {
                          if (isSubmitting) return;
                          onSelect(entry.record.id);
                        }}
                      >
                        <span className="q-task-tab-label">{entry.item.title}</span>
                        <span className={'q-tab-progress' + (tDone === tTotal ? ' is-done' : '')}>
                          {tUnknown ? '待确认' : tDone === tTotal ? `✓ ${tDone}/${tTotal}` : `${tDone}/${tTotal}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <>
                <span className="q-count-pill">{isUnknown ? '待确认' : '待回答'}</span>
                <span className="q-single-title" title={activeJob.title}>
                  {activeJob.title}
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            className="q-collapse-btn"
            aria-expanded="true"
            onClick={() => onToggleCollapsed(true)}
          >
            收起 ▾
          </button>
        </div>

        <div className="q-card-body">
          {showContext && (
            <div className="q-context">
              <button
                type="button"
                className="q-context-toggle"
                aria-expanded={draft.contextOpen}
                onClick={() => patchDraft(prev => ({ ...prev, contextOpen: !prev.contextOpen }))}
              >
                <span className="q-context-caret" aria-hidden="true">▸</span>
                <span>{draft.contextOpen ? '收起背景说明' : '查看背景说明'}</span>
              </button>
              {draft.contextOpen && (
                <div className="q-context-panel">
                  {r.description && <p>{r.description}</p>}
                  {r.progress && <p>{r.progress}</p>}
                  {activeJob.questionTask && activeJob.questionTask !== r.description && (
                    <p className="q-context-task">任务说明：{activeJob.questionTask}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {(draft.error || isUnknown) && (
            <p className="q-card-alert" role="alert">
              {draft.error || '回答结果待确认，系统正在核对回执，请勿重复提交。'}
            </p>
          )}

          {showRequestHeading && <div className="q-request-title">{r.title}</div>}

          <div className="q-step-area">
            {total > 1 && (
              <div className="q-step-meta">
                <div className="q-step-indicator">
                  <span className="q-step-fraction">{stepIndex + 1} / {total}</span>
                  <span>已答 {answeredCount} / {total}</span>
                </div>
                <div className="q-step-pills" aria-label="跳转题目">
                  {questions.map((item, idx) => {
                    const done = countAnsweredSteps(
                      { ...r, questions: [item] },
                      draft,
                    ) > 0;
                    const isCur = idx === stepIndex;
                    return (
                      <button
                        key={item.id || String(idx)}
                        type="button"
                        className={'q-step-pill' + (isCur ? ' is-current' : done ? ' is-answered' : '')}
                        title={`第 ${idx + 1} 题：${item.label}${done ? '（已选）' : '（未答）'}`}
                        aria-label={`第 ${idx + 1} 题：${item.label}${done ? '（已选）' : '（未答）'}`}
                        aria-current={isCur ? 'step' : undefined}
                        onClick={() => patchDraft(prev => ({ ...prev, stepIndex: idx }))}
                      >
                        {done && !isCur ? '✓' : idx + 1}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <p className="q-step-title">
              {q.label}
              {q.multiple && <span className="q-type-tag">可多选</span>}
            </p>

            <div
              className="q-options"
              role={hasOptions ? (q.multiple ? 'group' : 'radiogroup') : undefined}
              aria-label={q.label}
            >
              {hasOptions ? (
                <>
                  {options.map(opt => {
                    const parsed = splitRecommendedOption(opt.label);
                    const checked = q.multiple
                      ? selectedMulti.includes(opt.id)
                      : !otherActive && singleValue === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role={q.multiple ? 'checkbox' : 'radio'}
                        aria-checked={checked}
                        disabled={locked}
                        className={
                          'q-option' +
                          (checked ? ' is-selected' : '') +
                          (locked ? ' is-disabled' : '')
                        }
                        onClick={() => {
                          if (locked) return;
                          patchDraft(prev => {
                            if (!structured) {
                              return { ...prev, singleAnswer: opt.id, error: '' };
                            }
                            if (q.multiple) {
                              return {
                                ...prev,
                                answers: {
                                  ...prev.answers,
                                  [q.id]: toggleMultiOption(prev.answers[q.id], opt.id),
                                },
                                error: '',
                              };
                            }
                            return {
                              ...prev,
                              otherEnabled: { ...prev.otherEnabled, [q.id]: false },
                              answers: { ...prev.answers, [q.id]: opt.id },
                              error: '',
                            };
                          });
                        }}
                      >
                        <span
                          className={'q-control ' + (q.multiple ? 'is-checkbox' : 'is-radio')}
                          aria-hidden="true"
                        />
                        <span className="q-option-copy">
                          <span className="q-option-label">
                            {parsed.text}
                            {parsed.recommended && <span className="ac-recommendation">推荐</span>}
                          </span>
                          {opt.description && <span className="q-option-desc">{opt.description}</span>}
                        </span>
                      </button>
                    );
                  })}

                  {q.allowOther && structured && (
                    <>
                      <button
                        type="button"
                        role={q.multiple ? 'checkbox' : 'radio'}
                        aria-checked={otherActive}
                        disabled={locked}
                        className={
                          'q-option' +
                          (otherActive ? ' is-selected' : '') +
                          (locked ? ' is-disabled' : '')
                        }
                        onClick={() => {
                          if (locked) return;
                          const nextEnabled = q.multiple ? !otherActive : true;
                          if (nextEnabled) focusOtherNext.current = true;
                          patchDraft(prev => ({
                            ...prev,
                            otherEnabled: { ...prev.otherEnabled, [q.id]: nextEnabled },
                            error: '',
                          }));
                        }}
                      >
                        <span
                          className={'q-control ' + (q.multiple ? 'is-checkbox' : 'is-radio')}
                          aria-hidden="true"
                        />
                        <span className="q-option-copy">
                          <span className="q-option-label">其他（自定义回答）</span>
                        </span>
                      </button>
                      {otherActive && (
                        <div className="q-other-wrap">
                          <textarea
                            ref={otherInputRef}
                            className="q-other-input"
                            rows={2}
                            disabled={locked}
                            placeholder="输入你的决定或补充说明…"
                            aria-label={`${q.label}：自定义回答`}
                            value={draft.otherText[q.id] ?? ''}
                            onChange={event => {
                              const value = event.target.value;
                              patchDraft(prev => ({
                                ...prev,
                                otherText: { ...prev.otherText, [q.id]: value },
                                error: '',
                              }));
                            }}
                          />
                        </div>
                      )}
                    </>
                  )}
                </>
              ) : (
                <textarea
                  className="q-other-input"
                  rows={2}
                  disabled={locked}
                  placeholder="输入你的回答…"
                  aria-label={q.label}
                  value={singleValue}
                  onChange={event => {
                    const value = event.target.value;
                    patchDraft(prev =>
                      structured
                        ? { ...prev, answers: { ...prev.answers, [q.id]: value }, error: '' }
                        : { ...prev, singleAnswer: value, error: '' },
                    );
                  }}
                />
              )}
            </div>
          </div>
        </div>

        <div className="q-card-foot">
          <div className="q-foot-left">
            {total > 1 && (
              <>
                <button
                  type="button"
                  className="q-nav-btn"
                  disabled={stepIndex === 0 || isSubmitting}
                  onClick={() => patchDraft(prev => ({ ...prev, stepIndex: clampStepIndex(stepIndex - 1, total) }))}
                >
                  上一题
                </button>
                <button
                  type="button"
                  className="q-nav-btn"
                  disabled={stepIndex === total - 1 || isSubmitting}
                  onClick={() => patchDraft(prev => ({ ...prev, stepIndex: clampStepIndex(stepIndex + 1, total) }))}
                >
                  下一题
                </button>
              </>
            )}
            {remaining > 0 ? (
              <button
                type="button"
                className="q-progress-status"
                title="跳到第一道未回答的问题"
                disabled={isSubmitting}
                onClick={() => {
                  const idx = firstUnansweredStep(r, draft);
                  if (idx >= 0) patchDraft(prev => ({ ...prev, stepIndex: idx }));
                }}
              >
                还差 {remaining} 题未答
              </button>
            ) : (
              <span className="q-progress-status is-ready">
                {total > 1 ? `全部 ${total} 题已选` : '已填写'}
              </span>
            )}
          </div>

          <button
            type="button"
            className="q-submit-btn"
            disabled={!allDone || locked}
            onClick={() => void handleSubmit()}
          >
            {isSubmitting ? (
              <>
                <span className="q-spinner" aria-hidden="true" />
                等待回执…
              </>
            ) : isUnknown ? (
              '待确认'
            ) : (
              '确认提交'
            )}
          </button>
        </div>
      </section>
    </div>
  );
}

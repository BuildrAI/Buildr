import test from 'node:test';
import assert from 'node:assert/strict';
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
  pruneDrafts,
  resolveActiveQuestionId,
  splitRecommendedOption,
  toggleMultiOption,
} from '../src/features/workbench/assistant/question-draft.ts';

const multiRequest = {
  id: 'req-1',
  kind: 'question',
  title: '需要你的回复',
  description: '发布前确认',
  progress: '决策背景：已完成预检',
  workspaceId: 'ws',
  conversationId: 'conv',
  runId: 'run',
  participantId: 'p',
  generation: 'g',
  questions: [
    {
      id: 'publish-mode',
      label: '本次采用哪种发布方式？',
      multiple: false,
      allowOther: true,
      options: [
        { id: 'prerelease', label: '公开 Pre-release (Recommended)', description: '内测升级' },
        { id: 'local', label: '仅本地构建' },
      ],
    },
    {
      id: 'artifacts',
      label: '包含哪些附属产物？',
      multiple: true,
      allowOther: true,
      options: [
        { id: 'manifest', label: '更新清单' },
        { id: 'sha', label: '校验和' },
      ],
    },
    {
      id: 'notes',
      label: '补充说明',
      multiple: false,
      allowOther: false,
    },
  ],
};

test('识别推荐后缀与通用标题', () => {
  assert.deepEqual(splitRecommendedOption('公开 Pre-release (Recommended)'), {
    text: '公开 Pre-release',
    recommended: true,
  });
  assert.deepEqual(splitRecommendedOption(' (Recommended)'), {
    text: ' (Recommended)',
    recommended: false,
  });
  assert.deepEqual(splitRecommendedOption('普通选项'), {
    text: '普通选项',
    recommended: false,
  });
  assert.equal(isGenericRequestTitle(multiRequest), true);
  assert.equal(isGenericRequestTitle({ ...multiRequest, title: '发布确认' }), false);
});

test('多题作答进度、未答题直跳与统一提交载荷', () => {
  let draft = createQuestionDraft();
  assert.equal(countAnsweredSteps(multiRequest, draft), 0);
  assert.equal(firstUnansweredStep(multiRequest, draft), 0);
  assert.equal(isDraftReady(multiRequest, draft), false);

  draft = {
    ...draft,
    answers: { 'publish-mode': 'prerelease', artifacts: ['manifest'] },
    otherEnabled: { artifacts: true },
    otherText: { artifacts: '  补充附件  ' },
  };
  assert.equal(countAnsweredSteps(multiRequest, draft), 2);
  assert.equal(firstUnansweredStep(multiRequest, draft), 2);
  assert.equal(isDraftReady(multiRequest, draft), false);

  draft = { ...draft, answers: { ...draft.answers, notes: '  按亮点版输出  ' } };
  assert.equal(countAnsweredSteps(multiRequest, draft), 3);
  assert.equal(firstUnansweredStep(multiRequest, draft), -1);
  assert.equal(isDraftReady(multiRequest, draft), true);

  assert.deepEqual(buildReplyPayload(multiRequest, draft), {
    'publish-mode': 'prerelease',
    artifacts: ['manifest', '补充附件'],
    notes: '按亮点版输出',
  });
});

test('单选题选择其他时必须填写非空自定义内容才算已答', () => {
  const draft = {
    ...createQuestionDraft(),
    answers: { 'publish-mode': 'prerelease' },
    otherEnabled: { 'publish-mode': true },
    otherText: { 'publish-mode': '   ' },
  };
  assert.equal(countAnsweredSteps(multiRequest, draft), 0);
  const filled = { ...draft, otherText: { 'publish-mode': '暂缓发布' } };
  assert.equal(countAnsweredSteps(multiRequest, filled), 1);
  assert.equal(buildReplyPayload(multiRequest, filled)['publish-mode'], '暂缓发布');
});

test('无 questions[] 的单题请求按单值兜底并支持自由输入与选项', () => {
  const singleText = {
    id: 'r2',
    kind: 'question',
    title: '请补充版本号',
    workspaceId: 'ws',
    conversationId: 'conv',
    runId: 'run',
    participantId: 'p',
    generation: 'g',
  };
  const empty = createQuestionDraft();
  assert.equal(isDraftReady(singleText, empty), false);
  const filled = { ...empty, singleAnswer: '  0.18.0  ' };
  assert.equal(isDraftReady(singleText, filled), true);
  assert.equal(buildReplyPayload(singleText, filled), '0.18.0');

  const singleOption = {
    ...singleText,
    options: [
      { id: 'yes', label: '继续' },
      { id: 'no', label: '暂缓' },
    ],
  };
  const picked = { ...empty, singleAnswer: 'yes' };
  assert.equal(isDraftReady(singleOption, picked), true);
  assert.equal(buildReplyPayload(singleOption, picked), 'yes');
});

test('多任务草稿清理、当前任务解析与确认气泡摘要映射推荐文案', () => {
  assert.deepEqual(toggleMultiOption(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggleMultiOption(['a', 'b'], 'a'), ['b']);
  assert.equal(clampStepIndex(-2, 3), 0);
  assert.equal(clampStepIndex(9, 3), 2);
  assert.equal(resolveActiveQuestionId([{ record: { id: 'q1' } }, { record: { id: 'q2' } }], 'q2'), 'q2');
  assert.equal(resolveActiveQuestionId([{ record: { id: 'q1' } }, { record: { id: 'q2' } }], 'missing'), 'q1');
  assert.equal(resolveActiveQuestionId([], 'q1'), undefined);

  const drafts = {
    q1: { ...createQuestionDraft(), stepIndex: 1 },
    q2: { ...createQuestionDraft(), stepIndex: 2 },
  };
  const pruned = pruneDrafts(drafts, new Set(['q2']));
  assert.deepEqual(Object.keys(pruned), ['q2']);
  assert.equal(pruned.q2.stepIndex, 2);

  assert.equal(hasQuestionContext(multiRequest), true);
  assert.equal(hasQuestionContext({ ...multiRequest, description: '', progress: '' }, '任务背景'), true);
  assert.equal(hasQuestionContext({ ...multiRequest, description: '', progress: '' }), false);

  const summary = decisionAnswerItems({
    id: 'question:1',
    title: '发版准备',
    status: 'answered',
    request: multiRequest,
    answer: {
      'publish-mode': 'prerelease',
      artifacts: ['manifest', '自定义'],
      notes: '亮点版',
    },
  });
  assert.deepEqual(
    summary.map(s => s.text),
    ['公开 Pre-release', '更新清单、自定义', '亮点版'],
  );
});

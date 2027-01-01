import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryMaterials } from '../../src/modules/workbench/application/assistant-delivery-materials.ts';

function fixture() {
  const reference = { id: 'q', text: '调整到 15px，未授权发布。', files: ['s.png'], role: 'assistant' as const };
  const user = 'user-identifier-123456789012345';
  const original = [
    { id: user, text: '照此实施', reference },
    { id: 'two', text: '更正为 16px', reference: { ...reference } },
  ];
  const tasks = [
    {
      task: 'worker',
      scope: 's',
      readOnly: false,
      run: 'x',
      receipt: { run: 'x', sources: [user], files: [], final: '本次未部署' },
    },
    {
      task: 'review',
      scope: 'a',
      readOnly: true,
      run: 'y',
      receipt: { run: 'y', sources: ['two'], files: [], final: '独立评估全文'.repeat(500) },
    },
  ];
  const prior = [
    {
      task: 'worker',
      run: 'old',
      assignment: '检查'.repeat(80) + '未授权发布',
      scope: 's',
      conversation: 'c',
      requests: [],
      goal: 'g',
      sources: [user],
      status: 'completed',
      files: ['验证图'],
      steps: [],
      final: '历史'.repeat(500) + '中间撤回' + '正文'.repeat(800),
    },
  ];
  const history = prior.map(({ task, run, assignment, sources }, index) => ({ index, task, run, assignment, sources }));
  const reports = [{ task: 'review', run: 'y', message: { id: 'q', text: reference.text } }];
  const evidence = { original, tasks, progress: reference.text, history };
  const make = () =>
    deliveryMaterials(evidence, prior, reports, { s: { name: '本地' }, a: null, b: { name: '无关' } }, ['s', 'a']);
  return { make, evidence, prior, reference, reports };
}
const data = (prompt: string) =>
  JSON.parse(
    prompt
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .at(-1)!,
  );

test('仅相同引用和进展共享原文，编号可逆，更正和跨空间现场保持', () => {
  const { make, evidence, reference } = fixture();
  const p = make(),
    d = data(p.first);
  assert.deepEqual(p.directory, { s: { name: '本地' }, a: null });
  assert.deepEqual(d.original[0].reference, reference);
  assert.deepEqual(d.original[1].reference, { sameAs: 'm0' });
  assert.equal(d.original[1].text, '更正为 16px');
  assert.equal(d.idMap[d.history[0].sources[0]], evidence.original[0]!.id);
  assert.equal(d.progress.sameAs, 'm0.reference.text');
  assert.equal(d.tasks[0].receipt.final, '本次未部署');
  assert.equal(d.tasks[1].receipt.final.read, 'r1');
  evidence.progress += '另有缺口';
  evidence.original[1]!.reference.files = ['另一张图'];
  assert.equal(data(make().first).progress, evidence.progress);
  assert.deepEqual(data(make().first).original[1].reference.files, ['另一张图']);
  evidence.original[1]!.reference = { ...reference, text: reference.text + '变更' };
  assert.equal(data(make().first).original[1].reference.text, reference.text + '变更');
});

test('补读保留完整分工、回报和附件，重复、越界及混合操作被拒绝', () => {
  const { make, evidence, prior } = fixture();
  const p = make();
  const a = p.next({ read: ['a0', 'r1'] });
  assert.equal(data(a.prompt).originalReceipt.a0.assignment, prior[0]!.assignment);
  assert.equal(data(a.prompt).originalReceipt.r1.final, evidence.tasks[1]!.receipt.final);
  const b = p.next({ read: [0] });
  assert.ok(b.prompt.startsWith(a.prompt + '\n\n'));
  assert.deepEqual(data(b.prompt).originalReceipt.h0, { final: prior[0]!.final, files: prior[0]!.files });
  const full = data(p.next({ readReview: 'full' }).prompt);
  assert.deepEqual(full.original, evidence.original);
  assert.equal(full.originalReceipt.h0.final, prior[0]!.final);
  assert.throws(() => p.next({ read: ['h0'] }));
  for (const bad of [
    { read: ['a0', 'a0'] },
    { read: [] },
    { read: ['r0'] },
    { read: ['h0'], ready: true },
    { read: ['__proto__'] },
  ])
    assert.throws(() => make().next(bad));
});

test('独立验证、未被实施引用和答复版本改变时不隐藏原始评估', () => {
  for (const mode of ['verify', 'other', 'changed']) {
    const { make, evidence, reports } = fixture();
    if (mode === 'verify') Object.assign(evidence.tasks[1]!, { verifies: { task: 'worker', run: 'x' } });
    if (mode === 'other') evidence.tasks[0]!.receipt.sources = ['other'];
    if (mode === 'changed') reports[0]!.message.text += '已撤回';
    assert.equal(data(make().first).tasks[1].receipt.final, evidence.tasks[1]!.receipt.final);
  }
});

test('短材料不为检索增加体积，避免不必要的再次调用', () => {
  const { make, evidence, prior } = fixture();
  evidence.tasks.pop();
  evidence.original.splice(0);
  evidence.progress = '本轮无重复';
  prior[0]!.final = '只验证甲';
  prior[0]!.assignment = evidence.history[0]!.assignment = '甲';
  const p = make();
  assert.equal(p.full, true);
  assert.equal(data(p.first).history[0].final, '只验证甲');
  assert.throws(() => p.next({ read: [0] }));
});

test('别名冲突退回原始 ID，材料绑定冲突时拒绝补读', () => {
  const { make, evidence, prior } = fixture();
  evidence.original[1]!.id = '@0';
  assert.equal(data(make().first).original[0].id, evidence.original[0]!.id);
  prior[0]!.run = 'other';
  assert.throws(make);
});

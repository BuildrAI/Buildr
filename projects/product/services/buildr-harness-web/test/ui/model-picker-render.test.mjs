import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from 'antd';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default {}', shortCircuit: true };
    try { return next(specifier, context); }
    catch (cause) {
      if (!specifier.startsWith('.') || !context.parentURL?.includes('/src/')) throw cause;
      for (const suffix of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (existsSync(fileURLToPath(url))) return next(url.href, context);
      }
      throw cause;
    }
  },
  load(url, context, next) {
    if (url.endsWith('.tsx')) {
      return {
        format: 'module',
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
        shortCircuit: true,
      };
    }
    return next(url, context);
  },
});

const { ModelPicker } = await import('../../src/components/ModelPicker.tsx');
const { modelPickerReasoning } = await import('../../src/lib/model-picker.ts');
const efforts = [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'persistent', label: 'Keep working' }];

function renderPicker(overrides = {}) {
  const no = () => {};
  const props = {
    selectedKey: 'codex:gpt-5',
    modelLabel: 'GPT-5',
    groups: [
      { id: 'native-codex', label: 'ChatGPT', options: [{ value: 'codex:gpt-5', label: 'GPT-5' }] },
      { id: 'native-qoder', label: 'Qoder', options: [{ value: 'qoder:qwen', label: 'Qwen' }] },
    ],
    reasoning: modelPickerReasoning(efforts, 'medium'),
    disabled: false,
    unavailable: false,
    tierSwitchable: true,
    tierDisabled: false,
    tierLabel: 'Fast',
    accelerated: true,
    onSelectModel: no,
    onSelectEffort: no,
    onCycleTier: no,
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(App, null, React.createElement(ModelPicker, props)));
}

test('ModelPicker 默认触发器渲染完整选择器标签、推理档位与加速标记', () => {
  const html = renderPicker();
  assert.match(html, /class="[^"]*ac-model-trigger/);
  assert.match(html, /aria-label="模型与推理强度"/);
  assert.ok(html.includes('GPT-5'));
  assert.match(html, /class="ac-model-effort">中</);
  assert.match(html, /class="[^"]*ac-tier-mark/);
});

test('ModelPicker 紧凑模式与不可用状态渲染正确的触发器语义与禁用属性', () => {
  const compactHtml = renderPicker({ compact: true, accelerated: true });
  assert.match(compactHtml, /class="[^"]*execution-model-trigger/);
  assert.match(compactHtml, /aria-label="选择执行模型"/);
  assert.doesNotMatch(compactHtml, /ac-tier-mark|ac-model-effort/);

  const unavailableHtml = renderPicker({ unavailable: true });
  assert.match(unavailableHtml, /<button[^>]*disabled/);
});

test('默认快速时仍可切回标准，闪电与档位提示跟随实际选择', async () => {
  const { isAcceleratedTier, nextServiceTier } = await import('../../src/lib/model-picker.ts');
  const tiers = [{id:'default'}, {id:'priority'}];
  const standard = nextServiceTier(tiers, undefined, 'priority');
  assert.equal(standard, 'default');
  const html = renderPicker({summaryLabel:'GPT-5',accelerated:isAcceleratedTier(tiers,standard,'priority'),tierLabel:'标准服务'});
  assert.doesNotMatch(html, /ac-tier-mark/);
  assert.match(html, /title="GPT-5 · 标准服务 · 中"/);
  assert.match(html, /class="ac-model-effort">中</);
  const fast = nextServiceTier(tiers,standard,'priority');
  assert.match(renderPicker({summaryLabel:'GPT-5',accelerated:isAcceleratedTier(tiers,fast,'priority')}), /ac-tier-mark/);
});

test('输入框在模型简称左侧显示加速标记、右侧显示当前强度，保留完整悬停信息', () => {
  const html = renderPicker({
    modelLabel: 'ChatGPT / team/GPT-5', summaryLabel: 'team/GPT-5',
    harness: { selected: 'codex', options: () => [{ id: 'codex', label: 'Codex' }] },
  });
  assert.match(html, /title="ChatGPT \/ team\/GPT-5 · Codex · Fast · 中"/);
  assert.match(html, /ac-tier-mark.*class="ac-model-label">team\/GPT-5<.*class="ac-model-effort">中</);
  assert.doesNotMatch(html, />Codex<|ac-harness-label|>ChatGPT/);
});

test('输入框摘要显示继承或显式选择的统一强度名称，无可用强度时省略', () => {
  const summary = reasoning => renderPicker({ summaryLabel: 'GPT-5', reasoning });
  assert.match(summary(modelPickerReasoning(efforts, undefined, 'high')), /class="ac-model-effort">高</);
  assert.match(summary(modelPickerReasoning(efforts, 'persistent', 'high')), /class="ac-model-effort">持续</);
  assert.doesNotMatch(summary(modelPickerReasoning([])), /ac-model-effort/);
});

test('输入框没有可切换的服务档位时不显示加速标记', async () => {
  const { isAcceleratedTier } = await import('../../src/lib/model-picker.ts');
  const html = renderPicker({
    summaryLabel: 'GPT-5', tierSwitchable: false,
    accelerated: isAcceleratedTier([{id:'default'}], 'default', 'default'),
    tierLabel: '标准服务',
  });
  assert.doesNotMatch(html, /ac-tier-mark/);
});

test('普通与任务底栏在缺报时仍显示上下文，仅高水位窗口警示', async () => {
  const { UsageFooter } = await import('../../src/features/agent-conversations/UsageFooter.tsx');
  const render = contextPercent => renderToStaticMarkup(React.createElement(UsageFooter, {cacheLabel:'99%',contextPercent,contextDetails:'窗口详情'}));
  assert.match(render(89), /aria-label="缓存命中率 99%".*anticon-database.*aria-label="上下文用量 89%".*ant-progress-circle/);
  assert.doesNotMatch(render(89), /data-warning/);
  assert.match(render(90), /aria-label="上下文用量 90%" data-warning="true"/);
  assert.match(render(), /上下文用量 —/);
});

test('主聊隐藏上下文而非显示缺报占位', async () => {
  const { UsageFooter } = await import('../../src/features/agent-conversations/UsageFooter.tsx');
  const html = renderToStaticMarkup(React.createElement(UsageFooter, {cacheLabel:'74.6%',cacheDetails:'缓存详情'}));
  assert.match(html, /缓存命中率 74.6%/);
  assert.doesNotMatch(html, /上下文|ant-progress/);
});

test('共享输入底栏保留统计，按场景展示位置与发送或复核提示', async () => {
  const { ComposerFooter } = await import('../../src/features/agent-conversations/ComposerFooter.tsx');
  const render = props => renderToStaticMarkup(React.createElement(ComposerFooter, props, '缓存命中 74%'));
  assert.match(render({}), /class="ac-location-meta"><\/div>缓存命中 74%.*Enter 发送 · Shift\+Enter 换行/);
  const review = render({location:'Buildr', reviewHint:'请调整输入'});
  assert.match(review, /Buildr.*缓存命中 74%.*请调整输入/);
  assert.doesNotMatch(review, /Enter 发送/);
});

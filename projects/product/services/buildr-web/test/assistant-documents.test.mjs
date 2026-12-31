import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const components = new URL('../src/features/workbench/assistant/AssistantDocuments.tsx', import.meta.url);
const loader = registerHooks({
  load(url, context, next) {
    if (url !== components.href) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(components, 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});
const { DiscussionSummary } = await import(components.href);
loader.deregister();

function render(state, handoff = {}) {
  const event = { id: 'handoff', role: 'user', ...state,
    discussionHandoff: { title: '书签设计', truncated: true, hasPreview: true, ...handoff } };
  return renderToStaticMarkup(createElement(DiscussionSummary, { event, open: assert.fail }));
}

test('首答前后同一交办都可读文档，等待时不把主题当作摘要', () => {
  const pending = render({ processing: true });
  const ready = render({ processing: true, answered: true },
    { summary: { background: '阅读需要定位', plan: '使用墨绿书签' } });
  for (const markup of [pending, ready]) {
    assert.match(markup, /class="bot-materials"><button[^>]*\bbot-document\b[^>]*aria-label="讨论方案（末轮原文）"/);
    assert.match(markup, /仅依据部分讨论内容/);
    assert.match(markup, /<strong>背景<\/strong>.*<strong>方案<\/strong>/);
    assert.doesNotMatch(markup, /讨论主题/);
  }
  assert.match(pending, /aria-busy="true"/);
  assert.match(ready, /阅读需要定位.*使用墨绿书签/);
  assert.doesNotMatch(ready, /aria-busy="true"/);
});

test('首答无摘要但仍在安排、失败及旧交办回退主题；无快照不显示文档', () => {
  for (const state of [{ processing: true, answered: true }, { processing: false }, {}]) {
    const markup = render(state, { hasPreview: false, truncated: false });
    assert.match(markup, /讨论主题.*书签设计/);
    assert.doesNotMatch(markup, /aria-busy="true"|<button|仅依据部分讨论内容/);
  }
  assert.equal(render({ role: 'assistant' }), '');
});

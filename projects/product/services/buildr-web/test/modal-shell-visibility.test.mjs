import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const ViewActive = React.createContext(true);
const EnvironmentVisible = React.createContext(true);
globalThis.__modalVisibility = { ViewActive, EnvironmentVisible, props: null };
const facade = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/components/ModalShell.tsx')) {
      if (specifier === 'antd') return facade('export const Modal=props=>{globalThis.__modalVisibility.props=props;return null;};');
      if (specifier === '@ant-design/icons') return facade('export const CloseOutlined=()=>null;');
      if (specifier.endsWith('/pageTabs')) return facade('export const WorkspaceViewActiveContext=globalThis.__modalVisibility.ViewActive;');
      if (specifier.endsWith('/work-environment-visibility')) return facade('export const WorkEnvironmentVisibleContext=globalThis.__modalVisibility.EnvironmentVisible;');
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('/components/ModalShell.tsx')) return {
      format: 'module', shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return next(url, context);
  },
});
const { ModalShell } = await import('../src/components/ModalShell.tsx');
const render = ({ view = true, environment = true, ...props } = {}) => {
  renderToStaticMarkup(React.createElement(ViewActive.Provider, { value: view },
    React.createElement(EnvironmentVisible.Provider, { value: environment },
      React.createElement(ModalShell, { title: '编辑工作空间', open: true, onClose() {}, ...props }, '草稿内容'))));
  return globalThis.__modalVisibility.props;
};

test('cached page or hidden environment conceals modal portals without destroying an open draft', () => {
  for (const scope of [{ view: false }, { environment: false }, { active: false }]) {
    let observed = 0;
    const props = render({ ...scope, afterOpenChange: () => observed++ });
    assert.equal(props.open, false);
    assert.equal(props.centered, true);
    assert.equal(props.destroyOnClose, false);
    props.afterOpenChange(false);
    assert.equal(observed, 0, 'presentation hiding does not report a domain close');
  }
});

test('visible modal surfaces render centered; explicit close cleans up and notifies', () => {
  const visible = render();
  assert.equal(visible.open, true);
  assert.equal(visible.centered, true);
  let observed = 0;
  const closed = render({ environment: false, open: false, afterOpenChange: () => observed++ });
  assert.equal(closed.open, false);
  assert.equal(closed.destroyOnClose, true);
  closed.afterOpenChange(false);
  assert.equal(observed, 1);
});

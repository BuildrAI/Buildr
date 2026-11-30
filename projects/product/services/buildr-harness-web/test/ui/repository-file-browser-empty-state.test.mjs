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
    try {
      return next(specifier, context);
    } catch (cause) {
      if (!specifier.startsWith('.') || !context.parentURL?.includes('/src/')) throw cause;
      for (const suffix of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (existsSync(fileURLToPath(url))) return next(url.href, context);
      }
      throw cause;
    }
  },
  load(url, context, next) {
    if (url.endsWith('/MarkdownHost.tsx')) {
      return { format: 'module', source: 'export function MarkdownHost() { return null; }', shortCircuit: true };
    }
    if (url.endsWith('/ReadOnlyFileCodeEditor.tsx')) {
      return { format: 'module', source: 'export function ReadOnlyFileCodeEditor() { return null; }', shortCircuit: true };
    }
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

const { RepositoryFileBrowser } = await import('../../src/workbench/explorer/RepositoryFileBrowser.tsx');

function renderBrowser(props) {
  return renderToStaticMarkup(
    React.createElement(
      App,
      null,
      React.createElement(RepositoryFileBrowser, {
        files: [],
        treeRepositories: [],
        selectedPath: '',
        location: '',
        version: '',
        context: React.createElement('div', null, '工作空间'),
        onSelect() {},
        onRetry() {},
        onViewCurrent() {},
        ...props,
      }),
    ),
  );
}

test('RepositoryFileBrowser renders custom treeEmpty and a single centered readerEmpty without overlapping default text', () => {
  const html = renderBrowser({
    treeEmpty: React.createElement('span', null, '暂无已登记代码库'),
    readerEmpty: React.createElement('span', null, '工作空间尚未登记代码库'),
  });

  assert.equal((html.match(/repository-reading-empty/g) || []).length, 1);
  assert.equal(html.includes('repository-tree-empty'), true);
  assert.equal(html.includes('暂无已登记代码库'), true);
  assert.equal(html.includes('工作空间尚未登记代码库'), true);
  assert.equal(html.includes('从目录选择一个文件'), false);
});

test('RepositoryFileBrowser renders default single centered empty copy when readerEmpty is omitted', () => {
  const html = renderBrowser({});
  assert.equal((html.match(/repository-reading-empty/g) || []).length, 1);
  assert.equal(html.includes('从目录选择一个文件'), true);
});

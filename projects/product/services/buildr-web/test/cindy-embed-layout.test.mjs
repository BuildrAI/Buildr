import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolvePrimaryNavigationLayout } from '../src/app/primary-navigation-layout.ts';

globalThis.__cindyEmbedLayoutTest = { React };
const stub = (source) => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/app/AppShellView.tsx')) {
      if (specifier === '../components/SplitDivider') return stub('export const SplitDivider = () => null;');
      if (specifier === '../components/PaneToggleButton') return stub('export const PaneToggleButton = () => null;');
      if (specifier === 'react-router-dom') {
        return stub('const { React } = globalThis.__cindyEmbedLayoutTest; export const Link = ({ to, children, ...props }) => React.createElement("a", { href: typeof to === "string" ? to : to?.pathname || "/", ...props }, children);');
      }
      if (specifier === 'antd') {
        return stub('const { React } = globalThis.__cindyEmbedLayoutTest; export const Button = ({ children, icon, ...props }) => React.createElement("button", props, icon, children); export const Dropdown = ({ children }) => React.createElement(React.Fragment, null, children);');
      }
      if (specifier === '@ant-design/icons') {
        return stub('export const CaretDownFilled = () => null; export const MenuFoldOutlined = () => null; export const MenuUnfoldOutlined = () => null;');
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('/app/AppShellView.tsx')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

const { AppShellHeader } = await import('../src/app/AppShellView.tsx');
const { withCindyEmbed } = await import('../src/app/cindy-embed.ts');

test('resolvePrimaryNavigationLayout keeps compact mode below 560px in Cindy embed and wide everywhere else', () => {
  assert.equal(resolvePrimaryNavigationLayout(360, true), 'compact');
  assert.equal(resolvePrimaryNavigationLayout(559, true), 'compact');
  assert.equal(resolvePrimaryNavigationLayout(560, true), 'transient-rail');
  assert.equal(resolvePrimaryNavigationLayout(719, true), 'transient-rail');
  assert.equal(resolvePrimaryNavigationLayout(720, true), 'slim-pinned');
  assert.equal(resolvePrimaryNavigationLayout(899, true), 'slim-pinned');
  assert.equal(resolvePrimaryNavigationLayout(900, true), 'wide');
  assert.equal(resolvePrimaryNavigationLayout(1280, true), 'wide');

  for (const width of [390, 559, 720, 1280]) {
    assert.equal(resolvePrimaryNavigationLayout(width, false), 'wide');
  }
});

test('AppShellHeader keeps development-topbar chrome with Cindy workbench and standalone mode entries', () => {
  const baseProps = {
    primaryNavigation: 'rail',
    developmentTopbar: true,
    brandHref: '/workspaces/ws-1/tasks',
    development: true,
    workspaceName: 'Buildr',
    workspaceMenuItems: [],
    area: 'workbench',
    workbenchHref: '/workspaces/ws-1/tasks',
    workspaceDestination: { to: '/workspaces/ws-1/workspace-overview' },
    actions: React.createElement('button', { type: 'button' }, '更多操作'),
  };

  const embeddedHtml = renderToStaticMarkup(React.createElement(AppShellHeader, {
    ...baseProps,
    modeNavigation: React.createElement('nav', { className: 'development-mode-navigation', 'aria-label': '主导航' },
      React.createElement('a', { href: '/development-workbench?embed=cindy' }, '工作台'),
      React.createElement('button', { type: 'button', 'aria-current': 'page' }, '工作空间')),
  }));
  assert.match(embeddedHtml, /class="topbar development-topbar"/);
  assert.match(embeddedHtml, /class="topbar-identity"/);
  assert.match(embeddedHtml, /<a href="\/development-workbench\?embed=cindy">工作台<\/a>/);
  assert.match(embeddedHtml, /<button type="button" aria-current="page">工作空间<\/button>/);
  assert.doesNotMatch(embeddedHtml, />智能体</);
  assert.doesNotMatch(embeddedHtml, /产品模式/);

  const standaloneHtml = renderToStaticMarkup(React.createElement(AppShellHeader, {
    ...baseProps,
    modeNavigation: React.createElement(
      'nav',
      { className: 'development-mode-navigation', 'aria-label': '产品模式' },
      React.createElement('button', { type: 'button' }, '智能体'),
      React.createElement('button', { type: 'button', 'aria-current': 'page' }, '工作台'),
    ),
  }));
  assert.match(standaloneHtml, /class="topbar development-topbar"/);
  assert.match(standaloneHtml, /class="topbar-identity"/);
  assert.match(standaloneHtml, /development-mode-navigation/);
  assert.match(standaloneHtml, />智能体</);
  assert.match(standaloneHtml, /工作台/);
  assert.match(standaloneHtml, /工作空间/);
  assert.match(standaloneHtml, /class="brand-link"/);
  assert.match(standaloneHtml, /id="development-environment-badge"/);

  const agentHtml = renderToStaticMarkup(React.createElement(AppShellHeader, {
    ...baseProps, showIdentity: false,
  }));
  assert.doesNotMatch(agentHtml, /topbar-identity|brand-link|development-environment-badge|workspace-switcher/);
  assert.match(agentHtml, /更多操作/);
});

test('explicit Cindy navigation retains query and fragment without changing ordinary browser links', () => {
  assert.equal(withCindyEmbed('/workspaces/ws-1/tasks', true), '/workspaces/ws-1/tasks?embed=cindy');
  assert.equal(withCindyEmbed('/?catalog=1', true), '/?catalog=1&embed=cindy');
  assert.equal(withCindyEmbed('/development-workbench?status=review#tasks', true), '/development-workbench?status=review&embed=cindy#tasks');
  assert.equal(withCindyEmbed('/development-workbench?task=abc&embed=cindy', true), '/development-workbench?task=abc&embed=cindy');
  assert.equal(withCindyEmbed('/development-workbench?status=review', false), '/development-workbench?status=review');
});

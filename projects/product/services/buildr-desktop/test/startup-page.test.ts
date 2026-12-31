import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STARTUP_LOG_URL,
  formatStartupLog,
  isStartupUrl,
  renderStartupPage,
  slowHintScript,
  stageUpdateScript,
  startupBackground,
  startupPageUrl,
  startupStages,
} from '../startup-page.ts';

test('启动页包含品牌图标、深浅色适配与安全 CSP，并按首次启动展示轻量欢迎提示', () => {
  assert.equal(startupBackground(false), '#f7f8f9');
  assert.equal(startupBackground(true), '#131618');

  const first = renderStartupPage({ firstRun: true, initialStage: 'verifying' });
  assert.match(first, /data:image\/png;base64,/);
  assert.match(first, /prefers-color-scheme: dark/);
  assert.match(first, /default-src 'none'; img-src data:; style-src 'unsafe-inline';/);
  assert.match(first, /正在校验应用…/);
  assert.match(first, /欢迎使用 Buildr/);
  assert.match(first, /id="slow" hidden/);
  assert.ok(first.includes(`href="${STARTUP_LOG_URL}"`));
  assert.doesNotMatch(first, /开发版|npm 版|外部 Agent/);

  const returning = renderStartupPage({ firstRun: false, initialStage: 'checking' });
  assert.match(returning, /正在连接本地服务…/);
  assert.doesNotMatch(returning, /欢迎使用 Buildr/);

  const url = startupPageUrl({ firstRun: false, initialStage: 'starting' });
  assert.equal(isStartupUrl(url), true);
  assert.equal(isStartupUrl('buildr://desktop/'), false);
  assert.equal(isStartupUrl('https://example.org/'), false);
});

test('启动阶段更新脚本与耗时日志输出安全可控', () => {
  for (const [key, label] of Object.entries(startupStages)) {
    const script = stageUpdateScript(key as keyof typeof startupStages);
    assert.ok(script.includes(JSON.stringify(label)));
  }
  assert.match(slowHintScript(true), /el\.hidden = false/);
  assert.match(slowHintScript(false), /el\.hidden = true/);
  assert.equal(
    formatStartupLog('backend-ready', 1234.6, 'line1\nline2'),
    '[startup] backend-ready (1235ms) line1 line2\n',
  );
  assert.equal(formatStartupLog('page-loaded', -5), '[startup] page-loaded (0ms)\n');
});

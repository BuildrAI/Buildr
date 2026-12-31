import { startupIconDataUrl } from './startup-icon.ts';

export const STARTUP_LOG_URL = 'buildr-startup://logs';
export const STARTUP_SLOW_MS = 10_000;

export const startupStages = {
  verifying: '正在校验应用…',
  checking: '正在连接本地服务…',
  starting: '正在启动本地服务…',
  waiting: '正在等待服务就绪…',
  loading: '即将进入工作台…',
} as const;

export type StartupStage = keyof typeof startupStages;

export function startupBackground(dark: boolean) {
  return dark ? '#131618' : '#f7f8f9';
}

export function isStartupUrl(value: string) {
  return value.startsWith('data:text/html;charset=utf-8,');
}

export function renderStartupPage(options: { firstRun: boolean; initialStage: StartupStage }) {
  const stageText = startupStages[options.initialStage];
  const welcomeBlock = options.firstRun
    ? `<aside class="welcome" aria-label="首次使用提示">
      <div class="welcome-title">欢迎使用 Buildr</div>
      <p class="welcome-body">你的数据和账号独立保存在本机。进入工作台后，按引导安装所需工具并登录即可。</p>
    </aside>`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';">
<meta name="color-scheme" content="light dark">
<title>Buildr</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f7f8f9;
    --fg: #181c20;
    --muted: #5f6973;
    --accent: #1a8cf0;
    --track: rgba(24, 28, 32, 0.08);
    --card-bg: #ffffff;
    --card-border: rgba(24, 28, 32, 0.08);
    --shadow: 0 10px 28px rgba(24, 28, 32, 0.08);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #131618;
      --fg: #eef1f4;
      --muted: #98a2ac;
      --accent: #3b9eff;
      --track: rgba(238, 241, 244, 0.12);
      --card-bg: #1b1f23;
      --card-border: rgba(238, 241, 244, 0.09);
      --shadow: 0 12px 32px rgba(0, 0, 0, 0.36);
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    height: 100%;
    background: var(--bg);
    color: var(--fg);
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px;
  }
  .shell {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    max-width: 420px;
    width: 100%;
  }
  .logo {
    width: 72px;
    height: 72px;
    border-radius: 18px;
    box-shadow: var(--shadow);
    margin-bottom: 18px;
    display: block;
  }
  h1 {
    margin: 0 0 14px;
    font-size: 22px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: 13.5px;
    min-height: 22px;
  }
  .spinner {
    width: 14px;
    height: 14px;
    border: 2px solid var(--track);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.9s linear infinite;
    flex: none;
  }
  .bar {
    width: 180px;
    height: 3px;
    border-radius: 999px;
    background: var(--track);
    overflow: hidden;
    margin-top: 16px;
    position: relative;
  }
  .bar::after {
    content: "";
    position: absolute;
    inset: 0;
    width: 42%;
    border-radius: 999px;
    background: linear-gradient(90deg, #1a8cf0, #0fa98d);
    animation: slide 1.5s ease-in-out infinite;
  }
  .welcome {
    margin-top: 28px;
    padding: 14px 18px;
    width: 100%;
    max-width: 392px;
    border-radius: 12px;
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.03);
    text-align: left;
  }
  .welcome-title {
    font-size: 13.5px;
    font-weight: 600;
    margin-bottom: 4px;
    color: var(--fg);
  }
  .welcome-body {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.6;
    color: var(--muted);
  }
  .slow {
    margin-top: 20px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .slow[hidden] { display: none; }
  .slow a {
    color: var(--accent);
    text-decoration: none;
    margin-left: 6px;
  }
  .slow a:hover { text-decoration: underline; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes slide {
    0% { transform: translateX(-100%); }
    50% { transform: translateX(70%); }
    100% { transform: translateX(240%); }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner { animation: none; border-top-color: var(--accent); border-right-color: var(--accent); }
    .bar::after { animation: none; width: 60%; left: 20%; }
  }
</style>
</head>
<body>
  <main class="shell">
    <img class="logo" src="${startupIconDataUrl}" width="72" height="72" alt="Buildr">
    <h1>Buildr</h1>
    <div class="status" role="status" aria-live="polite">
      <span class="spinner" aria-hidden="true"></span>
      <span id="stage">${stageText}</span>
    </div>
    <div class="bar" aria-hidden="true"></div>
    ${welcomeBlock}
    <p class="slow" id="slow" hidden>首次启动可能需要更长时间，请稍候…<a href="${STARTUP_LOG_URL}" target="_blank">查看日志</a></p>
  </main>
</body>
</html>`;
}

export function startupPageUrl(options: { firstRun: boolean; initialStage: StartupStage }) {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(renderStartupPage(options));
}

export function stageUpdateScript(stage: StartupStage) {
  return `(() => { const el = document.getElementById('stage'); if (el) el.textContent = ${JSON.stringify(startupStages[stage])}; })()`;
}

export function slowHintScript(visible: boolean) {
  return `(() => { const el = document.getElementById('slow'); if (el) el.hidden = ${visible ? 'false' : 'true'}; })()`;
}

export function formatStartupLog(event: string, elapsedMs: number, detail?: string) {
  const safeEvent = event.replace(/[\r\n]+/g, ' ').trim();
  const safeDetail = detail ? ' ' + detail.replace(/[\r\n]+/g, ' ').trim() : '';
  return `[startup] ${safeEvent} (${Math.max(0, Math.round(elapsedMs))}ms)${safeDetail}\n`;
}

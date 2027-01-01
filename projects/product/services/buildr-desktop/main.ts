import { titleBarOptions } from './platform.ts';
import {bindBrowserFiles} from './file-handoff.ts';
import {app, BrowserWindow, Menu, dialog, shell} from 'electron';
import {execFile, spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {reasons} from './restart-guard.ts';
import {leaveRisk, quitAndReopen, shellSession} from './shell-session.ts';
import {loadPage, retryDelay} from './reconnect.ts';
import {verify, type Target} from './runtime.ts';

const config: {root: string; node: string; canonical: string} =
  JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'dev.json'), 'utf8'));
const home = path.join(app.getPath('appData'), 'Buildr Desktop Dev');
app.setPath('userData', home);
const daily: Target = {
  data: path.join(app.getPath('appData'), 'Buildr Dev'),
  source: path.join(config.canonical, 'projects/product/services/buildr'),
  port: 4458,
};
const statusFile = path.join(daily.data, 'development-live.json');
const log = path.join(home, 'dev.log');
const env = {...process.env, PATH: [path.dirname(config.node), '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH].join(':')};
let main: BrowserWindow;
let quitting = false;
let compiling = false;
let origin: string | undefined;
let activePid: number | undefined;
let connecting = false;
let session: ReturnType<typeof shellSession>;

function running() {
  try {
    const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    if (status.phase === 'stopped' || !Number.isSafeInteger(status.pid) || status.pid < 1) return false;
    process.kill(status.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startService(hot: boolean) {
  const file = fs.openSync(log, 'a', 0o600);
  try {
    const args = hot ? ['dev', '--target', config.canonical] : ['web'];
    const child = spawn(path.join(config.canonical, 'projects/product/buildr'), [...args, '--no-open', '--port', String(daily.port)], {
      cwd: config.canonical, env: {...env, BUILDR_APP_DATA_DIR: daily.data}, detached: true, stdio: ['ignore', file, file],
    });
    child.on('error', error => dialog.showErrorBox('启动开发服务失败', error.message));
    child.unref();
    return child;
  } finally {
    fs.closeSync(file);
  }
}

function permitted(value: string) {
  const url = URL.parse(value);
  return url?.protocol === 'http:' && url.origin === origin;
}

function openExternal(value: string) {
  const url = URL.parse(value);
  if (url && ['https:', 'http:'].includes(url.protocol)) void shell.openExternal(url.href);
}

function createWindow() {
  const win = new BrowserWindow({
    ...titleBarOptions(),
    width: 1440, height: 920, minWidth: 860, minHeight: 580, show: false,
    backgroundColor: '#f7f8fa', title: app.name,
    webPreferences: {nodeIntegration: false, contextIsolation: true, sandbox: true,
      preload: path.join(__dirname, 'file-preload.cjs'),
      partition: 'persist:daily'},
  });
  const page = win.webContents;
  bindBrowserFiles(win, permitted);
  page.on('will-prevent-unload', () => { quitting = false; });
  page.setWindowOpenHandler(({url}) => {
    openExternal(url);
    return {action: 'deny'};
  });
  page.on('will-navigate', (event, url) => {
    if (!permitted(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });
  page.on('will-redirect', (event, url) => {
    if (!permitted(url)) event.preventDefault();
  });
  win.on('page-title-updated', event => event.preventDefault());
  page.on('render-process-gone', () => {
    if (!quitting && win === main) void connect();
  });
  win.on('close', event => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  return win;
}

async function connect(background = false, replacePid?: number) {
  if (connecting || quitting) return;
  connecting = true;
  try {
    const deadline = Date.now() + 90000;
    let child: ReturnType<typeof startService> | undefined;
    let retries = 0;
    if (replacePid) child = startService(true);
    while (!quitting) {
      let observed: Awaited<ReturnType<typeof verify>> | undefined;
      try {
        observed = await verify(daily);
      } catch (error) {
        if (quitting) return;
        const code = (error as NodeJS.ErrnoException).code;
        if (!child && !background && code === 'ENOENT' && !running()) child = startService(false);
        else if (!child && !running()) {
          await delay(retryDelay(error, retries++, deadline));
          continue;
        }
      }
      if (observed && observed.pid !== replacePid) {
        if (quitting) return;
        origin = observed.origin;
        if (background && await leaveRisk(main, false)) return;
        const url = (!activePid && session.resume?.url) || main.webContents.getURL();
        try {
          await loadPage(main.webContents, permitted(url) ? url : origin, () => quitting);
        } catch (error) {
          if (quitting) return;
          await delay(retryDelay(error, retries++, deadline));
          continue;
        }
        if (quitting) return;
        const restoringHidden = !activePid && session.resume?.visible === false;
        activePid = observed.pid;
        session.connected();
        main.setTitle(app.name + (running() ? ' · 热更新' : ''));
        if (!background && !restoringHidden) main.show();
        return;
      }
      if (Date.now() >= deadline || (child && (!child.pid || child.exitCode !== null || child.signalCode))) {
        throw new Error('未确认新服务就绪，请检查开发日志。');
      }
      await delay(300);
    }
  } catch (error) {
    if (quitting) return;
    const reason = error instanceof Error ? error.message : String(error);
    try {
      fs.appendFileSync(log, `${new Date().toISOString()} ${reason} ${daily.source}\n`, {mode: 0o600});
    } catch (logError) {
      console.error(logError);
    }
    const decision = await dialog.showMessageBox(main, {
      type: 'warning', message: '无法连接 Buildr Dev',
      detail: '未能打开本地开发页面。请重试连接，或查看日志了解原因。', buttons: ['重试连接', '查看日志', '取消'], cancelId: 2,
    });
    if (decision.response === 0) setImmediate(() => void connect());
    if (decision.response === 1) shell.showItemInFolder(log);
  } finally {
    connecting = false;
  }
}

async function enableLive() {
  if (connecting || compiling) return;
  if (running()) return connect();
  const result = await dialog.showMessageBox(main, {
    message: '为当前 Buildr Dev 启用热更新？',
    detail: '将在原端口重启共享 Web 服务，已打开的页面需要刷新。请先保存输入。账号、配置和数据保持不变。监听目录：' + daily.source + ' 和 buildr-web。',
    buttons: ['取消', '保存完毕，启用热更新'], defaultId: 0, cancelId: 0,
  });
  if (result.response !== 1 || running()) return;
  const current = await verify(daily).catch(() => null);
  if (!current?.idle || current.pid !== activePid) {
    await dialog.showMessageBox(main, {message: '服务已变化、任务执行中或状态未知。请稍后再试。'});
    return;
  }
  await connect(false, current.pid);
}

function monitorLive() {
  const receipt = path.join(daily.data, 'instance.json');
  const check = async () => {
    if (quitting || connecting || !activePid) return;
    const observed = await verify(daily).catch(() => null);
    if (observed && observed.pid !== activePid) void connect(true);
  };
  for (const file of [receipt, statusFile]) {
    fs.watchFile(file, {interval: 600, persistent: false}, check);
    app.once('will-quit', () => fs.unwatchFile(file, check));
  }
}

function activate() {
  if (!main || main.isDestroyed()) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}

function restartBlocked(reason: keyof typeof reasons) {
  if (!quitting && !main.isDestroyed()) void dialog.showMessageBox(main, {
    type: 'warning', message: 'Buildr Dev 暂未重启', detail: reasons[reason] + ' 处理后再按 ⌘⇧R。',
  });
}

function rebuild() {
  if (quitting) return;
  if (compiling || connecting) return restartBlocked(compiling ? 'compiling' : 'connecting');
  compiling = true;
  execFile(config.node, [path.join(config.root, 'build.ts'), '--compile'], {cwd: config.root, env}, async error => {
    const risk = error || quitting ? null : connecting ? 'connecting' : await leaveRisk(main);
    compiling = false;
    if (quitting || main.isDestroyed()) return;
    if (error) return dialog.showErrorBox('编译失败，保留当前窗口', error.message);
    if (connecting || risk) return restartBlocked(risk ?? 'connecting');
    quitAndReopen([], () => { quitting = false; restartBlocked('editor'); });
  });
}

async function reloadView() {
  if (connecting || quitting) return;
  if (activePid && origin && permitted(main.webContents.getURL())) {
    const observed = await verify(daily).catch(() => null);
    if (observed && observed.pid === activePid && observed.origin === origin) {
      main.webContents.reload();
      return;
    }
  }
  await connect();
}

function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {role: 'appMenu'}, {role: 'editMenu'},
    {label: '显示', submenu: [
      {label: '刷新页面', accelerator: 'CmdOrCtrl+R', click: () => void reloadView()},
      {role: 'resetZoom'}, {role: 'zoomIn'}, {role: 'zoomOut'}, {role: 'togglefullscreen'},
    ]},
    {label: '开发', submenu: [
      {label: '启用前后端热更新', click: () => void enableLive()},
      {label: '在 Finder 显示主检出', click: () => shell.showItemInFolder(daily.source)},
      {type: 'separator'},
      {label: '快速编译并重启外壳', accelerator: 'CmdOrCtrl+Shift+R', click: rebuild},
      {label: '在 Finder 显示桌面源码', click: () => shell.showItemInFolder(config.root)},
      {label: '查看服务日志', click: () => shell.showItemInFolder(log)},
      {role: 'toggleDevTools'},
    ]},
    {role: 'windowMenu'},
  ]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('before-quit', () => {quitting = true;});
  app.on('second-instance', activate);
  app.on('activate', activate);
  void app.whenReady().then(() => {
    main = createWindow();
    session = shellSession(config.root, daily.data, main, () => connecting || compiling || quitting || !permitted(main.webContents.getURL()));
    installMenu();
    monitorLive();
    const loading = '<meta charset="utf-8"><style>body{font:15px system-ui;display:grid;place-items:center;background:#f7f8fa;color:#525969}b{font-size:24px;color:#172231}div{text-align:center}p{margin:12px}</style><div><b>Buildr Dev</b><p>正在连接本地开发服务…</p><small>正在使用 Buildr Dev 的数据与配置</small></div>';
    void main.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(loading)).catch(() => {});
    if (session.resume?.visible !== false) main.show();
    void connect();
  });
}

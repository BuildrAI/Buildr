import { pickSessions } from './resume-picker.ts';
import { quitDesktop, offerSessions } from './quit-session.ts';
import {bindBrowserFiles} from './file-handoff.ts';
import { performUpdate } from './desktop-updater.ts';
import { prepareUpdate } from './update.ts';
import { app, BrowserWindow, dialog, Menu, nativeTheme, shell, protocol } from 'electron';
import { execFile, spawn, fork } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { verify } from './runtime.ts';
import { backendNetworkEnvironment, desktopPaths, titleBarOptions, windowsEnvironment } from './platform.ts';
import { localPage, localResponse, pageRoot, type Backend } from './local-page.ts';
import {
  STARTUP_LOG_URL,
  STARTUP_SLOW_MS,
  formatStartupLog,
  isStartupUrl,
  slowHintScript,
  stageUpdateScript,
  startupBackground,
  startupPageUrl,
  type StartupStage,
} from './startup-page.ts';
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'buildr',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);
let updating = false;
let checking = false;
let checked = false;
let offered = false;
let stopping = false;
async function checkForUpdates(silent = false) {
  if (updating || checking || quitting) return;
  checking = true;
  try {
    const restart = await performUpdate(
      win,
      path.join(data, 'instance.json'),
      async () => {
        if (!loaded || !backend || connecting || quitting || updating) throw Error('请等待后台就绪');
        updating = true;
        stopBrowser();
        win.setEnabled(false);
        await prepareUpdate(target, backend);
      },
      silent,
      logUpdate,
    );
    if (restart) {
      quitting = true;
      app.quit();
    }
  } finally {
    checking = false;
    if (!stopping) updating = false;
    if (!quitting && !stopping && !win.isDestroyed()) win.setEnabled(true);
  }
}

async function exitForUpdate() {
  if (checking || updating || connecting || quitting || !backend || !loaded) {
    dialog.showErrorBox('请勿替换应用', '尚未确认后台状态。请等待连接完成或保存工作后重启电脑。');
    return;
  }
  if (
    dialog.showMessageBoxSync(win, {
      message: '退出并准备更新？',
      detail: '请先保存输入并结束任务。将关闭浏览器访问并尝试退出空闲后台。',
      buttons: ['取消', '继续'],
      cancelId: 0,
    }) !== 1
  )
    return;
  updating = true;
  stopBrowser();
  try {
    await prepareUpdate(target, backend);
    dialog.showMessageBoxSync(win, {
      message: '后台已退出',
      detail: windows
        ? '等 Buildr 退出后，运行新版 Setup 安装器。'
        : '点击确定，等 Buildr 退出后再拖入新版替换。',
    });
    quitting = true;
    app.quit();
  } catch {
    dialog.showErrorBox(
      '请勿替换应用',
      '后台忙碌、连接变化或尚未确认退出。请刷新检查任务状态；必要时保存工作并重启电脑后再替换。',
    );
  } finally {
    updating = false;
  }
}
let backend: Backend | undefined;
declare const DESKTOP_ID: string;
const windows = process.platform === 'win32';
const { home, data, node } = desktopPaths(process.resourcesPath, os.homedir(), process.env);
if (windows) app.setAppUserModelId('ai.buildr.desktop.candidate');
const source = path.join(process.resourcesPath, 'product');
const target = { source, data, desktopId: DESKTOP_ID };
const downloadPreference = path.join(home, 'download-source');
function preferredSource() {
  try {
    return fs.readFileSync(downloadPreference, 'utf8').trim();
  } catch {
    return 'auto';
  }
}
const log = path.join(home, 'desktop.log');
const introducedMarker = path.join(home, 'introduced');
function logStartup(event: string, elapsedMs: number, detail?: string) {
  try {
    fs.appendFileSync(log, formatStartupLog(event, elapsedMs, detail), { mode: 0o600 });
  } catch {
    /* Logging must never block startup. */
  }
}
function logUpdate(event: string, detail?: string) {
  try {
    fs.appendFileSync(
      log,
      `${new Date().toISOString()} [update] ${event}${detail ? ' ' + detail : ''}\n`,
      { mode: 0o600 },
    );
  } catch {
    /* Logging must never block updates. */
  }
}
app.setPath('userData', home);
let win: BrowserWindow,
  connecting = false,
  quitting = false,
  loaded = false;
let browser: ReturnType<typeof fork> | undefined;
function stopBrowser() {
  const child = browser;
  browser = undefined;
  if (child?.connected) child.disconnect();
}
function openBrowser() {
  if (updating || !loaded || !backend) return;
  if (!browser) {
    const child = fork(path.join(__dirname, 'browser.cjs'), [], {
      execPath: node,
      execArgv: [],
      env: windows ? windowsEnvironment(process.env) : { HOME: home, PATH: '/usr/bin:/bin' },
    });
    browser = child;
    child.on('message', (url) => {
      if (
        browser === child &&
        typeof url === 'string' &&
        /^http:\/\/127\.0\.0\.1:\d+\/open\/[a-f0-9-]{36}$/.test(url)
      )
        void shell.openExternal(url);
    });
    const lost = () => {
      if (browser === child) {
        browser = undefined;
        dialog.showErrorBox('浏览器访问已停止', '请重新从窗口菜单打开');
      }
    };
    child.on('exit', lost);
    child.on('error', lost);
  }
  browser.send({ backend, open: true });
}
app.on('will-quit', stopBrowser);
function start() {
  const env = backendNetworkEnvironment(process.env);
  for (const key of ['HOME', 'USER', 'TMPDIR', 'LANG', 'PATH', 'LOGNAME', 'SHELL'])
    env[key] = process.env[key];
  if (windows) Object.assign(env, windowsEnvironment(process.env));
  env.BUILDR_APP_DATA_DIR = data;
  env.BUILDR_SHARED_NODE_ROOT = path.join(data, 'runtime');
  env.BUILDR_DESKTOP_DOWNLOAD_FILE = downloadPreference;
  env.BUILDR_DESKTOP_RESOURCES = process.resourcesPath;
  env.BUILDR_DESKTOP_CLI_FILE = path.join(home, 'selected-cli.json');
  env.PATH = [process.resourcesPath, env.PATH || (windows ? '' : '/usr/bin:/bin:/usr/sbin:/sbin')]
    .filter(Boolean)
    .join(path.delimiter);
  env.BUILDR_PRODUCT_DATA_DIR = path.join(data, 'product-state');
  const fd = fs.openSync(log, 'a', 0o600);
  try {
    const child = spawn(node, [path.join(source, 'bin/buildr.mjs'), 'web', '--no-open', '--port', '0'], {
      env,
      cwd: home,
      windowsHide: true,
      detached: true,
      stdio: ['ignore', fd, fd],
    });
    child.on('error', (e) => fs.appendFileSync(log, e.message + '\n'));
    child.unref();
    return child;
  } finally {
    fs.closeSync(fd);
  }
}
let lastRecovery = 0;
function recover() {
  if (updating || connecting || quitting || !loaded) return;
  loaded = false;
  stopBrowser();
  if (Date.now() - lastRecovery < 60000) {
    dialog.showMessageBoxSync(win, {
      message: '连接反复中断',
      detail: '自动恢复已暂停。请从窗口菜单查看日志或刷新重试。',
    });
    return;
  }
  lastRecovery = Date.now();
  void connect();
}
async function connect() {
  if (updating || connecting || quitting) return;
  connecting = true;
  const startedAt = Date.now();
  let stage: StartupStage = windows ? 'checking' : 'verifying';
  const onStartup = () => !win.isDestroyed() && isStartupUrl(win.webContents.getURL());
  const setStage = (next: StartupStage) => {
    stage = next;
    if (onStartup()) void win.webContents.executeJavaScript(stageUpdateScript(next)).catch(() => {});
  };
  const setSlow = (visible: boolean) => {
    if (onStartup()) void win.webContents.executeJavaScript(slowHintScript(visible)).catch(() => {});
  };
  setSlow(false);
  const slowTimer = setTimeout(() => {
    if (connecting && !quitting) {
      logStartup('slow', Date.now() - startedAt, `stage=${stage}`);
      setSlow(true);
    }
  }, STARTUP_SLOW_MS);
  slowTimer.unref();
  try {
    if (!windows) {
      setStage('verifying');
      const verifyAt = Date.now();
      await promisify(execFile)('/usr/bin/codesign', [
        '--verify',
        '--deep',
        '--strict',
        path.resolve(process.resourcesPath, '../..'),
      ]);
      logStartup('codesign-verified', Date.now() - verifyAt);
    }
    setStage('checking');
    const checkAt = Date.now();
    let child: ReturnType<typeof start> | undefined;
    try {
      await verify(target);
      logStartup('backend-check', Date.now() - checkAt, 'hit');
    } catch (e) {
      if (
        fs.existsSync(path.join(data, 'instance.json')) &&
        (e as { cause?: NodeJS.ErrnoException }).cause?.code !== 'ECONNREFUSED'
      )
        throw e;
      logStartup('backend-check', Date.now() - checkAt, 'miss');
      setStage('starting');
      child = start();
      logStartup('backend-spawned', Date.now() - startedAt);
      setStage('waiting');
    }
    const until = Date.now() + 60000;
    while (!quitting) {
      const state = await verify(target).catch((e) => {
        if (Date.now() > until || child?.exitCode) throw Error('后台未就绪：' + e.message);
        return null;
      });
      if (!state) {
        await delay(400);
        continue;
      }
      logStartup('backend-ready', Date.now() - startedAt);
      setStage('loading');
      const previous = win.webContents.getURL();
      backend = state.backend;
      await win.loadURL(localPage(previous) ? previous : pageRoot + '/');
      loaded = true;
      if (!fs.existsSync(introducedMarker)) {
        try {
          fs.writeFileSync(introducedMarker, '1', { mode: 0o600 });
        } catch {
          /* Marker failure must not break the loaded workbench. */
        }
      }
      logStartup('page-loaded', Date.now() - startedAt);
      if (!offered && backend) {
        offered = true;
        const warn = (message: string) => dialog.showMessageBoxSync(win, { type: 'warning', message });
        await offerSessions(data, backend, (rows, notices) => pickSessions(win, rows, notices), warn)
          .catch(() => warn('无法处理上次退出记录，请核对原对话。'));
      }
      if (windows && !checked) {
        // Remove only the known downloaded file, never a whole user-controlled directory.
        setTimeout(() => {
          for (const dir of fs.readdirSync(home, { withFileTypes: true })) {
            if (!dir.isDirectory() || !/^\.buildr-update-[A-Za-z0-9]{6}$/.test(dir.name)) continue;
            const folder = path.join(home, dir.name);
            try {
              if (fs.realpathSync(folder) !== folder || updating || checking) continue;
              fs.unlinkSync(path.join(folder, 'Setup.exe'));
              fs.rmdirSync(folder);
            } catch {
              /* Installer may still be running. */
            }
          }
        }, 5000).unref();
      }
      if (!checked && fs.existsSync(path.join(process.resourcesPath, 'update-public.pem'))) {
        checked = true;
        setTimeout(() => void checkForUpdates(true), 10000).unref();
      }
      break;
    }
  } catch (e) {
    loaded = false;
    if (!quitting) {
      const message = e instanceof Error ? e.message : '连接中断';
      logStartup('failed', Date.now() - startedAt, `stage=${stage} ${message}`);
      const choice = dialog.showMessageBoxSync(win, {
        message: '无法连接 Buildr',
        detail: message,
        buttons: ['重试', '显示日志', '稍后'],
        cancelId: 2,
      });
      if (choice === 0) setTimeout(connect, 100);
      if (choice === 1) shell.showItemInFolder(log);
    }
  } finally {
    clearTimeout(slowTimer);
    connecting = false;
  }
}
function activate() {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', activate);
  app.on('activate', activate);
  function confirmQuit(closeWindow = false) {
    if (updating || stopping || quitting) return;
    activate();
    const choice = dialog.showMessageBoxSync(win, {
      message: '退出 Buildr？',
      detail: '退出将保存任务会话，停止运行中的任务和后台，并取消排队发送。下次打开时，可勾选要继续的任务。未保存的输入可能丢失。',
      buttons: closeWindow ? ['取消', '退出', '最小化并继续运行'] : ['取消', '退出'],
      defaultId: 0, cancelId: 0,
    });
    if (choice === 2 && closeWindow) return win.minimize();
    if (choice !== 1) return;
    if (connecting) {
      dialog.showMessageBoxSync(win, {message:'正在连接后台或核对会话，请稍后再退出。'});
      return;
    }
    if (!backend) {
      if (fs.existsSync(path.join(data, 'instance.json'))) {
        dialog.showMessageBoxSync(win, {message:'后台身份无法确认，未停止后台。请从窗口菜单重试连接。'});
        return;
      }
      quitting = true;
      app.quit();
      return;
    }
    stopping = true;
    updating = true;
    stopBrowser();
    win.setEnabled(false);
    void quitDesktop(target, backend).then(() => {
      quitting = true;
      app.quit();
    }).catch(() => {
      stopping = updating = false;
      win.setEnabled(true);
      dialog.showMessageBoxSync(win, {message:'未能确认后台已退出',
        detail:'部分任务可能已经停止。请刷新并核对会话和后台状态，再决定是否退出。'});
    });
  }
  app.on('before-quit', (event) => {
    if (!win || quitting) return;
    event.preventDefault();
    confirmQuit();
  });
  void app.whenReady().then(() => {
    if (
      process.resourcesPath.startsWith('/Volumes/Buildr Installer') ||
      process.resourcesPath.includes('/AppTranslocation/')
    ) {
      dialog.showErrorBox('请先安装 Buildr', '请将 Buildr 拖入“应用程序”，然后从那里打开。');
      app.quit();
      return;
    }
    if (fs.existsSync(data) && fs.realpathSync(data) !== data) {
      dialog.showErrorBox('数据目录异常', '不能使用重定向的候选数据目录');
      app.quit();
      return;
    }
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    win = new BrowserWindow({
      ...titleBarOptions(),
      ...(windows ? { icon: path.join(source, 'resources/installation/launcher/Buildr.ico') } : {}),
      width: 1440,
      height: 920,
      backgroundColor: startupBackground(nativeTheme.shouldUseDarkColors),
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, 'file-preload.cjs'),
        partition: 'persist:candidate',
      },
    });
    const page = win.webContents;
    bindBrowserFiles(win, url => Boolean(backend) && localPage(url));
    page.session.protocol.handle('buildr', (req) => localResponse(source, backend, req));
    page.session.setPermissionRequestHandler((_w, _p, done) => done(false));
    page.setWindowOpenHandler(({ url }) => {
      if (!loaded && !backend && url === STARTUP_LOG_URL && isStartupUrl(page.getURL())) {
        shell.showItemInFolder(log);
        return { action: 'deny' };
      }
      if (URL.parse(url)?.protocol === 'https:') void shell.openExternal(url);
      return { action: 'deny' };
    });
    const guard = (e: Electron.Event, url: string) => {
      if (!backend || !localPage(url)) e.preventDefault();
    };
    page.on('will-navigate', guard);
    page.on('will-redirect', guard);
    win.on('close', (e) => {
      if (!quitting) {
        e.preventDefault();
        if (windows) setImmediate(() => confirmQuit(true));
        else win.hide();
      }
    });
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          ...(windows ? { label: 'Buildr' } : { role: 'appMenu' as const }),
          submenu: [
            { role: 'about' },
            { label: '检查更新…', click: () => void checkForUpdates() },
            ...(windows
              ? []
              : [
                  { type: 'separator' as const },
                  { role: 'hide' as const },
                  { role: 'hideOthers' as const },
                  { role: 'unhide' as const },
                ]),
            { type: 'separator' },
            { label: '退出并准备更新…', click: () => void exitForUpdate() },
            { role: 'quit' },
          ],
        },
        { role: 'editMenu' },
        {
          label: '智能体',
          submenu: [
            {
              label: '下载源（下次安装生效）',
              submenu: [
                ['auto', '自动选择'],
                ['mirror', '国内镜像优先 · npmmirror'],
                ['official', '仅 npm 官方源'],
              ].map(([mode, label]) => ({
                type: 'radio' as const,
                label,
                checked: preferredSource() === mode,
                click: () => {
                  try {
                    const temp = downloadPreference + '.' + process.pid;
                    fs.writeFileSync(temp, mode, { mode: 0o600, flag: 'wx' });
                    fs.renameSync(temp, downloadPreference);
                  } catch {
                    dialog.showErrorBox('未保存下载源', '请检查应用数据目录的写入权限。');
                  }
                },
              })),
            },
            { type: 'separator' },
            {
              label: '指定本机命令行程序…',
              click: async () => {
                const choice = await dialog.showOpenDialog(win, {
                  properties: ['openFile'],
                  title: '选择可信的智能体 CLI（不导入账号）',
                });
                if (choice.canceled || !choice.filePaths[0]) return;
                try {
                  const file = choice.filePaths[0];
                  const actual = fs.realpathSync(file);
                  if (!fs.statSync(actual).isFile() || actual.includes('.app/Contents/'))
                    throw Error('请选择独立的命令行程序');
                  const selected = path.join(home, 'selected-cli.json');
                  const temp = selected + '.' + process.pid;
                  fs.writeFileSync(temp, JSON.stringify({ file, actual }), { mode: 0o600, flag: 'wx' });
                  fs.renameSync(temp, selected);
                  dialog.showMessageBoxSync(win, {
                    message: '已指定候选程序',
                    detail: '请在设置 → 智能体中点击接入，选择对应的本机程序。文件名须为该智能体的命令名。',
                  });
                } catch {
                  dialog.showErrorBox('无法指定程序', '请选择可访问的独立命令行程序。');
                }
              },
            },
          ],
        },
        {
          label: '窗口',
          submenu: [
            { role: 'close' },
            { label: '在浏览器打开', click: openBrowser },
            { label: '停止浏览器访问', click: stopBrowser },
            { label: '刷新或重试', accelerator: 'CmdOrCtrl+R', click: () => void connect() },
            { label: '显示日志', click: () => shell.showItemInFolder(log) },
          ],
        },
      ]),
    );
    const firstRun = !fs.existsSync(introducedMarker);
    void win
      .loadURL(
        startupPageUrl({
          firstRun,
          initialStage: windows ? 'checking' : 'verifying',
        }),
      )
      .then(() => void connect());
    page.on('will-prevent-unload', event => { if (quitting) event.preventDefault(); });
    page.on('render-process-gone', recover);
    setInterval(() => {
      if (!updating && loaded && !connecting && !quitting)
        void verify(target)
          .then((state) => {
            if (!updating && loaded && !connecting && !quitting && backend?.token !== state.backend?.token) {
              backend = state.backend;
              browser?.send({ backend, open: false });
            }
          })
          .catch(recover);
    }, 5000).unref();
  });
}

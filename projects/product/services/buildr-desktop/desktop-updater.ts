import { updateDetail } from './release-notes.ts';
import { updatePolicy, UpdateLimit } from './update-policy.ts';
import { installedWindowsRoot, launchSetup } from './windows-update.ts';
import { app, BrowserWindow, dialog, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { check, download } from './feed.ts';
import { macArch, verifyMacBundle } from './macos.ts';
const exec = promisify(execFile);
let running = false;
export async function performUpdate(
  win: BrowserWindow,
  record: string,
  shutdown: () => Promise<void>,
  silent: boolean,
  log?: (event: string, detail?: string) => void,
) {
  if (running) return;
  running = true;
  const trigger = silent ? 'silent' : 'manual';
  const trace = (event: string, detail?: string) => {
    try {
      log?.(event, detail?.replace(/[\r\n]+/g, ' ').slice(0, 240));
    } catch {
      /* Logging must never block updates. */
    }
  };
  let stage = '',
    handedOff = false,
    installing = false;
  try {
    const current = app.getVersion();
    const windows = process.platform === 'win32';
    const arch = windows ? 'windows-x64' : macArch();
    trace('check-start', `trigger=${trigger} current=${current} arch=${arch}`);
    const root = windows
      ? installedWindowsRoot(process.resourcesPath)
      : path.resolve(process.resourcesPath, '../..');
    if (!fs.existsSync(path.join(process.resourcesPath, 'update-public.pem')))
      throw Error('本机构建未配置更新公钥，请使用发行版');
    const key = fs.readFileSync(path.join(process.resourcesPath, 'update-public.pem'), 'utf8');
    const policy = updatePolicy(
      path.join(app.getPath('userData'), `desktop-releases-${arch}-v1.json`),
      (url, opts) => net.fetch(url as string, { ...opts, credentials: 'omit', cache: 'no-store' }),
    );
    const { request } = policy;
    const update = await check(current, key, request, arch, policy, (source, candidate) => {
      trace('check-source', `trigger=${trigger} source=${source} candidate=${candidate}`);
    });
    if (!update) {
      trace('check-result', `trigger=${trigger} outcome=up-to-date`);
      if (!silent) {
        trace('dialog-shown', `kind=up-to-date trigger=${trigger} parentDestroyed=${win.isDestroyed()}`);
        await dialog.showMessageBox(win, { message: `Buildr ${current} 暂无适用于本机的更新` });
      }
      return;
    }
    trace('dialog-shown', `kind=available trigger=${trigger} version=${update.version}`);
    if (
      (
        await dialog.showMessageBox(win, {
          message: `更新 Buildr ${current} → ${update.version}？`,
          detail: updateDetail(update.notes, update.size),
          buttons: ['稍后', '立即更新'],
          cancelId: 0,
          defaultId: 1,
        })
      ).response !== 1
    ) {
      trace('check-result', `trigger=${trigger} outcome=cancelled version=${update.version}`);
      return;
    }
    installing = true;
    if (!windows && (path.basename(root) !== 'Buildr.app' || fs.realpathSync(root) !== root))
      throw Error('请先将 Buildr.app 安装至可写的应用程序目录');
    const original = fs.statSync(root, { bigint: true }).ino.toString();
    stage = fs.mkdtempSync(
      path.join(windows ? app.getPath('userData') : path.dirname(root), '.buildr-update-'),
    );
    const zip = path.join(stage, windows ? 'Setup.exe' : 'update.zip'),
      next = path.join(stage, 'Buildr.app');
    let percent = -1;
    await download(
      update,
      zip,
      (f) => {
        if (Math.floor(f * 100) !== percent) {
          percent = Math.floor(f * 100);
          win.setProgressBar(f);
          win.setTitle(`正在下载 Buildr ${update.version} · ${percent}%`);
        }
      },
      request,
      arch,
    );
    win.setTitle('正在验证更新…');
    if (arch === 'windows-x64') {
      await shutdown();
      await launchSetup(zip, update.sha256, record);
      handedOff = true;
      return true;
    }
    await exec('/usr/bin/ditto', ['-x', '-k', zip, stage]);
    fs.unlinkSync(zip);
    if (fs.realpathSync(next) !== next) throw Error('更新路径不匹配');
    const replacement = fs.statSync(next, { bigint: true }).ino.toString();
    const plist = path.join(next, 'Contents/Info.plist');
    for (const [field, value] of [
      ['CFBundleIdentifier', 'ai.buildr.desktop.candidate'],
      ['CFBundleShortVersionString', update.version],
      ['CFBundleExecutable', 'Buildr'],
    ]) {
      const { stdout } = await exec('/usr/bin/plutil', ['-extract', field, 'raw', plist]);
      if (stdout.trim() !== value) throw Error('更新应用身份或版本不匹配');
    }
    if (fs.readFileSync(path.join(next, 'Contents/Resources/update-public.pem'), 'utf8') !== key)
      throw Error('更新密钥不匹配');
    for (const bundle of [root, next])
      await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
    verifyMacBundle(next, arch, true);
    await shutdown();
    const helper = spawn(
      path.join(process.resourcesPath, 'install-update'),
      [String(process.pid), root, stage, record, original, replacement],
      { detached: true, stdio: 'ignore', cwd: '/', env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' } },
    );
    await once(helper, 'spawn');
    helper.unref();
    handedOff = true;
    trace('check-result', `trigger=${trigger} outcome=handed-off version=${update.version}`);
  } catch (error) {
    const limited = error instanceof UpdateLimit;
    const reason = error instanceof Error ? error.message : '请检查网络';
    trace('check-result', `trigger=${trigger} outcome=${limited ? 'rate-limited' : 'error'} installing=${installing} reason=${reason}`);
    if (!silent || installing) {
      const detail = limited
        ? reason
        : `${reason}\n当前应用未替换。请检查任务或刷新后再试。`;
      trace('dialog-shown', `kind=${limited ? 'limit' : 'error'} trigger=${trigger} installing=${installing} parentDestroyed=${win.isDestroyed()}`);
      if (win.isDestroyed()) dialog.showErrorBox('未完成更新', detail);
      else
        await dialog.showMessageBox(win, {
          type: 'warning',
          message: '未完成更新',
          detail,
          buttons: ['好'],
          defaultId: 0,
          cancelId: 0,
        });
    }
  } finally {
    running = false;
    if (stage && !handedOff) fs.rmSync(stage, { force: true, recursive: true });
    if (!win.isDestroyed()) {
      win.setProgressBar(-1);
      win.setTitle('Buildr');
    }
  }
  return handedOff;
}

import {app, BrowserWindow} from 'electron';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {read, write, requestMatches, type Shell, type Request} from './handoff.ts';

import {inspectPage, reasons} from './restart-guard.ts';

declare const BUILDR_SHELL_ID: string;

export async function leaveRisk(win: BrowserWindow, restart = true): Promise<keyof typeof reasons | null> {
  const windows = restart ? BrowserWindow.getAllWindows() : [win];
  if (!windows.includes(win)) return 'changed';
  const urls = windows.map(w => w.webContents.getURL());
  try {
    const risks = await Promise.all(windows.map(async w => {
      if (w.webContents.isLoadingMainFrame()) return 'loading';
      const risk = await w.webContents.executeJavaScript(`(${inspectPage})(${restart})`);
      if (risk === null) return null;
      return typeof risk === 'string' && Object.hasOwn(reasons, risk) ? risk as keyof typeof reasons : 'unavailable';
    }));
    if (windows.some((w, i) => w.isDestroyed() || w.webContents.isLoadingMainFrame() || w.webContents.getURL() !== urls[i]) ||
        (restart && BrowserWindow.getAllWindows().some(w => !windows.includes(w)))) return 'changed';
    return risks.find(Boolean) ?? null;
  } catch {
    return 'unavailable';
  }
}

// Electron may cancel app.quit() during beforeunload. Never leave a relaunch armed after a veto.
export function quitAndReopen(args: string[], cancelled: () => void) {
  const relaunch = () => app.relaunch({execPath: process.execPath, args});
  const pages = BrowserWindow.getAllWindows().map(w => w.webContents);
  const veto = () => {
    for (const page of pages) page.off('will-prevent-unload', veto);
    app.off('will-quit', relaunch);
    cancelled();
  };
  for (const page of pages) page.once('will-prevent-unload', veto);
  app.once('will-quit', relaunch);
  app.quit();
}

type Resume = {id: string; url: string; visible: boolean; expires: number};
export function shellSession(root: string, data: string, win: BrowserWindow, busy: () => boolean) {
  const dir = path.join(root, '.dev');
  const file = path.join(dir, 'restart.json');
  const receipt = path.join(dir, 'running.json');
  const restore = path.join(app.getPath('userData'), 'resume.json');
  const saved = read<Resume>(restore);
  const resume =
    saved && saved.expires > Date.now() && process.argv.includes(`--buildr-resume=${saved.id}`)
      ? saved
      : undefined;
  const shell: Shell = {
    pid: process.pid,
    generation: randomUUID(),
    buildId: BUILDR_SHELL_ID,
    executable: process.execPath,
    electron: process.versions.electron,
    data,
    ready: false,
    request: resume?.id,
  };
  const managed = fs.existsSync(path.join(process.resourcesPath, 'launcher-identity.json'));
  const report = () => {
    if (managed)
      try {
        write(receipt, shell);
      } catch (error) {
        console.error(error);
      }
  };
  async function check() {
    const request = read<Request>(file);
    const installed = () => read<{buildId: string}>(path.join(dir, 'inputs.json'))?.buildId ?? '';
    if (!request || request.id === shell.request || !requestMatches(request, shell, installed())) return;
    shell.request = request.id;
    delete shell.deferred;
    // A concurrent service swap may still be reconnecting the original page.
    while (!win.isDestroyed() && (!shell.ready || busy()) && Date.now() < request.expires - 1000) await delay(200);
    if (win.isDestroyed()) return;
    const url = win.webContents.getURL();
    const risk = !shell.ready || busy() ? 'not-ready' : await leaveRisk(win);
    if (
      risk ||
      win.isDestroyed() ||
      busy() ||
      win.webContents.getURL() !== url ||
      !requestMatches(request, shell, installed()) ||
      read<Request>(file)?.id !== request.id
    ) {
      shell.deferred = risk ?? 'handoff-changed';
      report();
      return;
    }
    write(restore, {id: request.id, url, visible: win.isVisible(), expires: Date.now() + 60000});
    quitAndReopen([`--buildr-resume=${request.id}`], () => {
      shell.deferred = 'unload-veto';
      report();
    });
  }
  if (managed) {
    report();
    fs.watchFile(file, {interval: 250, persistent: false}, () => void check().catch(console.error));
    app.once('will-quit', () => fs.unwatchFile(file));
  }
  return {
    resume,
    connected() {
      shell.ready = true;
      report();
      if (resume && read<Resume>(restore)?.id === resume.id) {
        try {
          fs.unlinkSync(restore);
        } catch (error) {
          console.error(error);
        }
      }
    },
  };
}

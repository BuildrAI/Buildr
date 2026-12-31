import {app, BrowserWindow} from 'electron';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {read, write, requestMatches, type Shell, type Request} from './handoff.ts';

declare const BUILDR_SHELL_ID: string;

// Respect the renderer's existing draft guards, including drafts in other workspaces.
export async function canLeave(win: BrowserWindow) {
  if (win.isDestroyed() || win.webContents.isLoadingMainFrame() || BrowserWindow.getAllWindows().length !== 1)
    return false;
  return win.webContents
    .executeJavaScript(
      `(() => {
    if (document.readyState !== 'complete' || !window.dispatchEvent(new Event('beforeunload', {cancelable:true}))) return false;
    return ![...document.querySelectorAll('textarea,input,[contenteditable=true]')].some(el => {
      if (el.isContentEditable) return el.matches(':focus-within') || !!el.textContent.trim();
      if (el.matches('input[type=hidden],input[type=checkbox],input[type=radio],input[type=button],input[type=submit],input[type=range]')) return false;
      if (el.type === 'search' && !el.matches(':focus')) return false;
      return !el.readOnly && !!el.value;
    });
  })()`,
    )
    .then(
      (value) => value === true,
      () => false,
    );
}

// Electron may cancel app.quit() during beforeunload. Never leave a relaunch armed after a veto.
export function quitAndReopen(win: BrowserWindow, args: string[], cancelled: () => void) {
  const relaunch = () => app.relaunch({execPath: process.execPath, args});
  win.webContents.once('will-prevent-unload', () => {
    app.off('will-quit', relaunch);
    cancelled();
  });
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
    if (
      !shell.ready ||
      busy() ||
      !(await canLeave(win)) ||
      busy() ||
      win.webContents.getURL() !== url ||
      !requestMatches(request, shell, installed()) ||
      read<Request>(file)?.id !== request.id
    ) {
      shell.deferred = 'busy-or-unsaved';
      report();
      return;
    }
    write(restore, {id: request.id, url, visible: win.isVisible(), expires: Date.now() + 60000});
    quitAndReopen(win, [`--buildr-resume=${request.id}`], () => {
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

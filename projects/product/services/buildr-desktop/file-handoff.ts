import {app, dialog, type BrowserWindow} from 'electron';
import {browserFile, checkedAddress, launchBrowser} from './browser-file.ts';

export function bindBrowserFiles(win: BrowserWindow, permitted: (url:string) => boolean) {
  const page = win.webContents;
  let pending = false;
  page.ipc.handle('buildr:open-browser-file', async (event, value: unknown) => {
    const frame = event.senderFrame;
    const trusted = () => !page.isDestroyed() && frame && frame === page.mainFrame && permitted(frame.url);
    const target = browserFile(value);
    if (pending || !trusted() || !target) return 'failed';
    pending = true;
    try {
      const hint = target.hash && process.platform === 'darwin' ? '\n浏览器可能忽略页内定位，请按需复制完整链接到地址栏。' : '';
      const {response} = await dialog.showMessageBox(win, {
        type:'question', message:'用默认浏览器打开本机文件？',
        detail:`本地网页可能运行脚本。请仅打开可信文件。${hint}\n\n${target.file}${target.hash}`,
        buttons:['取消', '打开'], defaultId:0, cancelId:0,
      });
      if (response !== 1 || !trusted()) return 'cancelled';
      const address = await checkedAddress(target);
      const browser = await app.getApplicationInfoForProtocol('https://example.org');
      if (!trusted()) return 'cancelled';
      await launchBrowser(browser.path, address);
      return 'opened';
    } catch { return 'failed'; }
    finally { pending = false; }
  });
}

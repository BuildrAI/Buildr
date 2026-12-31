import {setTimeout as delay} from 'node:timers/promises';
import type {WebContents} from 'electron';

function networkCode(error: unknown) {
  if (!(error instanceof Error)) return undefined;
  const {errno, code, cause} = error as NodeJS.ErrnoException;
  if (code === 'ERR_ABORTED') return -3;
  if (error.name === 'TimeoutError') return -7;
  if (cause instanceof Error) return networkCode(cause);
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT') return -102;
  return errno ?? Number(error.message.match(/\((-[0-9]+)\) loading /)?.[1]);
}

export function retryDelay(error: unknown, retries: number, deadline: number) {
  const wait = 300 * (retries + 1);
  if (retries >= 4 || Date.now() + wait >= deadline) throw error;
  const code = networkCode(error);
  if (code === undefined || ![-3, -7, -21, -100, -101, -102, -103, -118, -324].includes(code)) throw error;
  return wait;
}

// A superseding navigation can finish before loadURL's rejection reaches us.
export async function loadPage(page: WebContents, url: string, stopped: () => boolean) {
  let loaded = false;
  const finish = () => { loaded = URL.parse(page.getURL())?.origin === new URL(url).origin; };
  page.on('did-finish-load', finish);
  try {
    await page.loadURL(url);
  } catch (error) {
    if (networkCode(error) !== -3) throw error;
    for (let i = 0; i < 100 && !stopped() && !loaded; i++) {
      if (i > 0 && !page.isLoadingMainFrame()) break;
      await delay(50);
    }
    if (!loaded) throw error;
  } finally {
    page.off('did-finish-load', finish);
  }
}

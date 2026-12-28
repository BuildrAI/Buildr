import {execFile, spawn} from 'node:child_process';
import {lstat, realpath} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const supported = /\.(?:html?|png|jpe?g|gif|webp|avif|bmp|ico)$/i;
export function browserFile(value: unknown) {
  if (typeof value !== 'string' || !/^file:\/\/(?:localhost)?\/(?!\/)/i.test(value) ||
      /[\\?\x00-\x1f\x7f]|%2f|%5c/i.test(value)) return null;
  try {
    const url = new URL(value);
    const file = fileURLToPath(url);
    if (url.host || !supported.test(file) || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069?]/.test(decodeURIComponent(value))) return null;
    if (process.platform === 'win32' && (!/^[a-z]:\\/i.test(file) || file.slice(2).includes(':') ||
        file.split('\\').some(part => /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|[. ]$/i.test(part)))) return null;
    return {file, hash: url.hash};
  } catch { return null; }
}

export async function checkedAddress({file, hash}: NonNullable<ReturnType<typeof browserFile>>) {
  if (!(await lstat(file)).isFile()) throw Error('Not a regular file');
  const canonical = await realpath(file);
  const url = pathToFileURL(canonical);
  if (!browserFile(url.href) || path.basename(canonical) !== path.basename(file)) throw Error('Invalid target');
  url.hash = hash;
  return url.href;
}

// Use the HTTPS handler, not the file association (which may be an editor or launcher).
export async function launchBrowser(application: string, address: string) {
  if (!path.isAbsolute(application)) throw Error('No default browser');
  if (process.platform === 'darwin') {
    await promisify(execFile)('/usr/bin/open', ['-a', application, '-u', address]);
  } else if (process.platform === 'win32' && /\.exe$/i.test(application)) {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(application, [address], {detached:true, stdio:'ignore'});
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  } else throw Error('Unsupported browser');
}

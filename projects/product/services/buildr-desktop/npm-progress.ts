import { subscribe } from 'node:diagnostics_channel';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { writeSync } from 'node:fs';

export function rangeSize(status: number, range: string | null) {
  const value = status === 206 && range?.match(/^bytes 0-0\/(\d+)$/i);
  const size = Number(value && value[1]);
  return Number.isSafeInteger(size) && size > 0 ? size : 0;
}

// The packaged npm uses Node HTTP streams. Observe only streams already consumed by npm.
export function observeDownloads() {
  subscribe('http.client.request.start', (message) => {
    const { request } = message as { request: ClientRequest };
    if (
      request.method !== 'GET' ||
      request.protocol !== 'https:' ||
      request.host !== 'registry.npmjs.org' ||
      !/^\/[a-zA-Z0-9@._%/-]+\/-\/[a-zA-Z0-9._-]+\.tgz$/.test(request.path)
    )
      return;
    const file = request.path.split('/').at(-1)!;
    request.once('response', (res: IncomingMessage) => {
      if (res.statusCode !== 200 || !res.readableFlowing || res.headers['content-encoding']) return;
      let total = Number(res.headers['content-length']) || 0,
        received = 0,
        last = 0;
      const controller = new AbortController();
      const report = () => {
        try {
          writeSync(3, JSON.stringify({ file, received, total }) + '\n');
        } catch {
          /* Optional progress channel. */
        }
      };
      res.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (Date.now() - last > 1000) {
          last = Date.now();
          report();
        }
      });
      res.once('end', report);
      res.once('close', () => controller.abort());
      if (!total)
        void fetch('https://registry.npmjs.org' + request.path, {
          headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' },
          redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
          .then(async (response) => {
            total = rangeSize(response.status, response.headers.get('content-range'));
            await response.body?.cancel();
          })
          .catch(() => {});
    });
  });
}

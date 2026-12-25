import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { localResponse, pageRoot, type Backend } from './local-page.ts';

export async function serveBrowser(source: string, current: () => Backend | undefined) {
  let origin = '',
    invite = '';
  const cookie = `buildr-${randomUUID()}=${randomUUID()}`;
  const server = http.createServer((req, res) => {
    async function handle() {
      const deny = () => res.writeHead(403).end();
      if (
        !origin ||
        req.headers.host !== new URL(origin).host ||
        !req.url?.startsWith('/') ||
        req.url.startsWith('//')
      )
        return deny();
      if (invite && req.method === 'GET' && req.url === invite) {
        invite = '';
        res
          .writeHead(303, {
            'set-cookie': cookie + '; HttpOnly; SameSite=Strict; Path=/',
            location: '/',
            'referrer-policy': 'no-referrer',
            'cache-control': 'no-store',
          })
          .end();
        return;
      }
      const safe = ['GET', 'HEAD'].includes(req.method || '');
      if (
        !req.headers.cookie?.split(/; */).includes(cookie) ||
        req.headers['sec-fetch-site'] === 'cross-site' ||
        ((!safe || req.headers.origin) && req.headers.origin !== origin)
      )
        return deny();
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers))
        if (typeof value === 'string' && key !== 'cookie') headers.set(key, value);
      headers.set('origin', pageRoot);
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const init: RequestInit & { duplex: 'half' } = {
        headers,
        method: req.method,
        body: safe ? null : (Readable.toWeb(req) as ReadableStream<Uint8Array>),
        duplex: 'half',
        signal: abort.signal,
      };
      const reply = await localResponse(source, current(), new Request(pageRoot + req.url, init));
      reply.headers.forEach((value, key) => {
        if (!['set-cookie', 'connection', 'transfer-encoding', 'content-encoding', 'content-length'].includes(key))
          res.setHeader(key, value);
      });
      res.writeHead(reply.status);
      if (reply.body) await pipeline(Readable.fromWeb(reply.body as any), res);
      else res.end();
    }
    void handle().catch(() => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('browser unavailable');
  origin = `http://127.0.0.1:${address.port}`;
  return {
    invite() {
      invite = '/open/' + randomUUID();
      return origin + invite;
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

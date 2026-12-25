import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

export const pageRoot = 'buildr://desktop';
export function localPage(value: string) {
  const url = URL.parse(value);
  return url?.protocol === 'buildr:' && url.host === 'desktop' && !url.username && !url.password;
}
const mime: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
export type Backend = { origin: string; token: string };
export async function localResponse(source: string, backend: Backend | undefined, request: Request) {
  const deny = () => new Response(null, { status: 403 });
  if (!backend || !localPage(request.url)) return deny();
  const url = new URL(request.url);
  const { pathname } = url;
  const origin = request.headers.get('origin');
  if ((origin && origin !== pageRoot) || request.headers.get('sec-fetch-site') === 'cross-site') return deny();
  if (pathname.startsWith('/api/')) {
    const headers = new Headers();
    for (const name of [
      'accept',
      'content-type',
      'last-event-id',
      'x-buildr-session',
      'x-buildr-conversation-transfer',
      'x-buildr-attachment-revision',
      'x-buildr-conversation-revision',
      'x-buildr-draft-revision',
      'x-buildr-frame',
      'x-buildr-image-name',
      'x-buildr-video',
      'range',
      'if-none-match',
    ]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (!['GET', 'HEAD'].includes(request.method) && headers.get('x-buildr-session') !== backend.token)
      return deny();
    headers.set('origin', backend.origin);
    if (pathname === '/api/v1/conversation-image') headers.set('cookie', 'buildr-image=' + backend.token);
    if (pathname === '/api/v1/conversation-file/html') headers.set('cookie', 'buildr-file=' + backend.token);
    const init: RequestInit & { duplex: 'half' } = {
      method: request.method,
      headers,
      body: request.body,
      duplex: 'half',
      signal: request.signal,
      redirect: 'error',
    };
    return fetch(backend.origin + pathname + url.search, init);
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return deny();
  const frame = pathname.startsWith('/harness/');
  const root = path.join(
    source,
    frame ? 'node_modules/@buildr-ai/buildr-harness/build/harness-web-dist' : 'web-dist',
  );
  const name = frame ? pathname.slice(9) : pathname.slice(1);
  const entry =
    !name ||
    name === 'index.html' ||
    (!frame && (name === 'development-workbench' || name.startsWith('workspaces/')));
  const file = entry ? 'index.html' : name;
  const type = mime[path.extname(file)];
  if (!type || (!entry && file !== 'mermaid-renderer.html' && !/^(assets\/)?[\w.-]+$/.test(file))) return deny();
  try {
    const absolute = path.join(root, file);
    if ((await realpath(absolute)) !== absolute) return deny();
    const bytes = await readFile(absolute);
    const headers = new Headers({
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    if (type === 'text/html')
      headers.set(
        'content-security-policy',
        entry
          ? `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http://127.0.0.1:* http://localhost:*; media-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors ${frame ? "'self'" : "'none'"}`
          : "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'",
      );
    if (!entry) return new Response(new Uint8Array(bytes), { headers });
    const html = bytes.toString('utf8');
    return new Response(
      frame
        ? html.replace(
            '</head>',
            `<meta name="buildr-session" content="${backend.token}"><meta name="buildr-web-profile" content="development-harness"></head>`,
          )
        : html
            .replace('__BUILDR_SESSION_TOKEN__', backend.token)
            .replace('__BUILDR_PREVIEW_IDENTITY__', '')
            .replace('__BUILDR_WEB_PROFILE__', 'desktop'),
      { headers },
    );
  } catch {
    return new Response(null, { status: 404 });
  }
}

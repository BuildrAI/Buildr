import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { pruneDevelopmentSnapshots } from './dev-snapshot.ts';
import { assertRequestHost } from '../../src/web/http/session.ts';

export async function apiGenerations(
  config: {
    productIdentity: unknown;
    webProfile: unknown;
    sessionToken: string;
  },
  serviceRoot = path.resolve(import.meta.dirname, '../..'),
  initial = process.env.BUILDR_DEV_SNAPSHOT_ID!,
) {
  const live = new Map<number, string>();
  let closed = false;
  async function prepare(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('invalid snapshot');
    const root = path.join(serviceRoot, 'build/dev-live', id);
    const gate = randomUUID();
    const child = fork(path.join(serviceRoot, 'tools/development/api-child.ts'), [], {
      execArgv: ['--import', path.join(root, 'loader.mjs')],
      env: {
        ...process.env,
        BUILDR_DEV_LIVE: '0',
        BUILDR_DEV_SNAPSHOT_ID: id,
        BUILDR_DEV_SNAPSHOT: path.join(root, 'snapshot.json'),
      },
    });
    const stop = () => {
      if (child.connected) child.disconnect();
    };
    try {
      const deadline = AbortSignal.timeout(30000);
      const ready = once(child, 'message', { signal: deadline });
      child.send({ ...config, gate });
      const [info] = await Promise.race([
        ready,
        once(child, 'exit', { signal: deadline }).then(() => {
          throw Error('candidate exited');
        }),
      ]);
      if (closed || info.id !== id || !/^http:\/\/127\.0\.0\.1:\d+$/.test(info.url))
        throw Error('invalid candidate');
      const target = { child, stop, gate, url: String(info.url), id, pending: 0 };
      live.set(child.pid!, id);
      child.once('exit', () => {
        live.delete(child.pid!);
        if (!closed && target === active) process.send?.({ kind: 'api-exit', id, uncertain: target.pending > 0 });
      });
      return target;
    } catch (e) {
      stop();
      throw e;
    }
  }
  let active = await prepare(initial);
  let switching = false, draining = false;
  async function replace(id: string) {
    if (switching || closed) throw Error('busy');
    switching = true;
    try {
      const next = await prepare(id);
      const old = active;
      draining = true;
      const until = Date.now() + 5000;
      while (old.pending && Date.now() < until && !closed) await delay(20);
      if (old.pending || closed || !next.child.connected) {
        next.stop();
        throw Error('not drained');
      }
      active = next;
      old.stop();
      // Keep the host loader, all draining generations and the last good snapshot.
      try {
        pruneDevelopmentSnapshots(serviceRoot, new Set([initial, old.id, ...live.values()]));
      } catch {
        /* cache maintenance is not activation */
      }
    } finally {
      draining = false;
      switching = false;
    }
  }
  const control = (msg: any) => {
    if (msg?.kind !== 'replace-api') return;
    void replace(msg.id).then(
      () => process.send?.({ kind: 'api-result', id: msg.id, ok: true }),
      () => process.send?.({ kind: 'api-result', id: msg.id, ok: false }),
    );
  };
  process.on('message', control);
  return {
    close() {
      closed = true;
      process.off('message', control);
      active.stop();
    },
    replace,
    get pid() { return active.child.pid; },
    get id() {
      return active.id;
    },
    get available() {
      return active.child.connected && !closed;
    },
    forward(req: http.IncomingMessage, res: http.ServerResponse, origin: string) {
      assertRequestHost(req, origin);
      const target = active;
      if (draining || !target.child.connected || closed) {
        res.writeHead(503).end();
        return;
      }
      const headers = { ...req.headers, host: new URL(target.url).host, 'x-buildr-gate': target.gate };
      if (req.headers.origin) {
        if (req.headers.origin !== origin) {
          res.writeHead(403).end();
          return;
        }
        Object.assign(headers, { origin: target.url });
      }
      target.pending++;
      let counted = true;
      const done = () => {
        if (counted) {
          target.pending--;
          counted = false;
        }
      };
      const upstream = http.request(
        target.url,
        { path: req.url, method: req.method, headers, agent: false },
        (reply) => {
          const stream = reply.headers['content-type']?.startsWith('text/event-stream');
          if (stream) {
            done();
            if (res.destroyed) {
              reply.destroy();
              return;
            }
            res.once('close', () => reply.destroy());
          }
          reply.on('end', done);
          reply.on('error', () => res.destroy());
          if (res.destroyed) {
            reply.resume();
            return;
          }
          res.writeHead(reply.statusCode!, { ...reply.headers, 'x-buildr-api-generation': target.id });
          reply.pipe(res);
          res.once('close', () => {
            if (!stream) reply.resume();
          });
        },
      );
      // A transport failure is not proof that an accepted write has finished.
      upstream.on('error', () => {
        if (req.method === 'GET' || req.method === 'HEAD') done();
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.once('aborted', () => upstream.destroy());
      req.pipe(upstream);
    },
  };
}

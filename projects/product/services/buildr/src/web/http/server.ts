import crypto from 'node:crypto';
import http from 'node:http';
import process from 'node:process';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import { spawnBuildrWebRestartSuccessor } from '../application/restart-web-handoff.ts';
import { createWebRestartControl } from '../application/restart-control.ts';
import { createBoundedBuildrWebReadExecutor } from './read-executor.ts';
import { createBoundedBuildrWebWriteExecutor } from './write-executor.ts';
import { apiError } from './responses.ts';
import { createLocalWorkspaceRequestRouter } from './router.ts';

export function createLocalWorkspaceServer(runtime: any, {
  onReady = null,
  targetRoot = null,
  port = 0,
  instanceSecret = null,
  launcherIdentity = null,
  productIdentity = null,
  webProfile = null,
  previewIdentity = null,
  agentRuntimeStatus = null,
  onShutdown = null,
  beforeShutdown = null,
  spawnSuccessor = null,
  restartTimeoutMs = 30_000,
  readExecutor = null,
  writeExecutor = null,
  httpContributions = runtime.__bootstrapContributions?.('http') || [],
  ensureRegisteredTarget = runtime.ensureRegisteredTarget,
  resolveRegisteredWorkspace = runtime.resolveRegisteredWorkspace,
  staticRoot = null,
  apiChild = null,
}: any = {}) {
  if (typeof ensureRegisteredTarget !== 'function') throw new TypeError('Buildr Web Host requires the Workspace registration port.');
  if (typeof resolveRegisteredWorkspace !== 'function') throw new TypeError('Buildr Web Host requires the Workspace resolution port.');
  const taskIdSources = [...new Set(httpContributions.map((contribution: any) => contribution.taskIdSource).filter(Boolean))];
  if (taskIdSources.length !== 1) {
    const error: Error & Record<string, any> = new Error(`Buildr Web requires exactly one Task identity contribution; received ${taskIdSources.length}.`);
    error.code = 'bootstrap_http_task_identity_invalid';
    throw error;
  }

  const initialWorkspaceId = ensureRegisteredTarget(targetRoot);
  const launchSuccessor = typeof spawnSuccessor === 'function' ? spawnSuccessor : spawnBuildrWebRestartSuccessor;
  const ownsReadExecutor = !readExecutor;
  const taskReadExecutor = readExecutor || createBoundedBuildrWebReadExecutor({ warm: 1 });
  const ownsWriteExecutor = !writeExecutor;
  const taskWriteExecutor = writeExecutor || createBoundedBuildrWebWriteExecutor();
  const sessionToken = apiChild?.sessionToken ?? crypto.randomBytes(32).toString('hex');
  const healthSecret = instanceSecret || crypto.randomBytes(32).toString('hex');
  let origin: any = null;
  let closing = false;
  const restartControl = createWebRestartControl(() => closing, { timeoutMs: restartTimeoutMs });
  let routeRequest: any = null;
  let shutdownPromise: Promise<void> | null = null;
  let resourceShutdown: Promise<void> | null = null;
  let generations:any;
  let developmentWebs: any = null;

  function closeResources(): Promise<void> {
    restartControl.dispose();
    resourceShutdown ||= Promise.resolve().then(async () => {
      generations?.close();
      await developmentWebs?.close();
      await beforeShutdown?.();
    });
    return resourceShutdown;
  }

  function shutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    closing = true;
    shutdownPromise = (async () => {
      let cleanupError: unknown;
      try {
        await closeResources();
      } catch (error) {
        cleanupError = error;
      }
      // Keep returning stopping while owned resources drain. Once released,
      // continuous HTTP streams must not outlive the successor's handoff budget.
      await new Promise<void>(resolve => {
        const deadline = setTimeout(() => server.closeAllConnections(), 1000);
        deadline.unref();
        server.close(() => { clearTimeout(deadline); resolve(); });
        server.closeIdleConnections();
      });
      if (ownsReadExecutor) await taskReadExecutor.close();
      if (ownsWriteExecutor) await taskWriteExecutor.close();
      await onShutdown?.(cleanupError);
      if (cleanupError) throw cleanupError;
    })();
    return shutdownPromise;
  }

  function submitTaskRead(request: any, response: any, operation: any, root: any, taskId: any, input: any = {}, sharedSignal?: AbortSignal) {
    if (sharedSignal) return taskReadExecutor.run(operation, { targetRoot: root, taskId, ...input, signal: sharedSignal });
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.once('aborted', abort);
    response.once('close', abort);
    return taskReadExecutor.run(operation, { targetRoot: root, taskId, ...input, signal: controller.signal }).finally(() => {
      request.removeListener('aborted', abort);
      response.removeListener('close', abort);
    });
  }

  // Dispatched writes run to completion in the Worker; a client disconnect must
  // not interrupt a Git mutation, so no request abort is attached here.
  function submitTaskWrite(operation: any, root: any, input: any = {}) {
    return taskWriteExecutor.run(operation, { targetRoot: root, ...input });
  }

  const server = http.createServer((request: any, response: any) => {
    Promise.resolve().then(() => {
      const pathname=new URL(request.url,'http://localhost').pathname;
      // Only the resident host starts the V2 queues and owns their wakeups and
      // activity listeners. API generations must not accept work into a dormant copy.
      const residentBot = pathname === '/api/v1/plans' || pathname === '/api/v1/agent-bot-v2/instances' || pathname.startsWith('/api/v1/agent-bot-v2/instances/');
      const business=!residentBot&&pathname.startsWith('/api/')&&!['/api/v1/health','/api/v1/development/status','/api/v1/app/quit','/api/v1/app/quit-instance','/api/v1/app/restart','/api/v1/app/restart-status'].includes(pathname);
      if(apiChild&&(!business||request.headers['x-buildr-gate']!==apiChild.gate)){response.writeHead(403).end();return;}
      if(generations&&business&&!closing)return generations.forward(request,response,origin);
      return routeRequest(request,response);
    }).catch((error: any) => apiError(response, error, request));
  });
  routeRequest = createLocalWorkspaceRequestRouter({
    resolveRegisteredWorkspace,
    taskIdPattern: taskIdSources[0],
    sessionToken,
    healthSecret,
    launcherIdentity,
    productIdentity,
    webProfile,
    previewIdentity,
    agentRuntimeStatus,
    httpContributions,
    origin: () => {
      if (origin) return origin;
      const address = server.address();
      if (address && typeof address !== 'string') {
        origin = `http://127.0.0.1:${address.port}`;
      }
      return origin;
    },
    isClosing: () => closing,
    shutdown: () => {
      closing = true;
      setImmediate(() => { void shutdown().catch(error => { console.error('Buildr Web resource shutdown failed:', error); process.exitCode = 1; }); });
    },
    restartRequested: restartControl.inProgress,
    restartStatus: restartControl.status,
    permitsRestartShutdown: restartControl.permitsShutdown,
    restart: () => {
      // A restart keeps health 'ready': the successor must be able to confirm
      // this instance through its authenticated health proof until quit-instance.
      // Only the restart action itself is gated here.
      const attemptToken = restartControl.begin();
      setImmediate(() => {
        try {
          launchSuccessor({
            url: origin,
            secret: healthSecret,
            pid: process.pid,
            launcherIdentity,
            productIdentity,
            webProfile,
          }, { attemptToken, onFailure: (error: { code: string; message: string }) => restartControl.fail(attemptToken, error) });
        } catch (error) {
          console.error('Buildr Web restart successor did not start:', error);
          const details = error as { code?: string; message?: string };
          restartControl.fail(attemptToken, { code: details?.code || 'web_restart_process_failed', message: details?.message || String(error) });
        }
      });
    },
    submitTaskRead,
    submitTaskWrite,
    staticRoot,
    developmentWebs: () => developmentWebs,
    apiGeneration: () => generations,
  });
  let hostWasListening = false;
  server.once('listening', () => { hostWasListening = true; });
  server.once('close', () => {
    if (ownsReadExecutor) void taskReadExecutor.close();
    if (ownsWriteExecutor) void taskWriteExecutor.close();
    if (hostWasListening) void closeResources().catch(error => console.error('Buildr Web resource shutdown failed:', error));
  });

  const ready: Promise<any> = (async () => {
    try {
      if (process.env.BUILDR_DEV_LIVE === '1' && !previewIdentity
        && productIdentity?.channel === 'development' && webProfile?.profile === 'development') {
        const serviceRoot = path.resolve(import.meta.dirname, '../../..');
        const {createDevelopmentWebs} = await import(pathToFileURL(path.join(serviceRoot, 'tools/development/dev-web.ts')).href);
        if(process.send&&process.env.BUILDR_DEV_SNAPSHOT_ID){
          const {apiGenerations}=await import(pathToFileURL(path.join(serviceRoot,'tools/development/api-generations.ts')).href);
          generations=await apiGenerations({productIdentity,webProfile,sessionToken});
        }
        developmentWebs = await createDevelopmentWebs({server, sessionToken, origin: () => origin, serviceRoot});
      }
      await onReady?.();
    } catch (error) {
      await closeResources().catch(cleanupError => console.error('Buildr Web resource shutdown failed:', cleanupError));
      throw error;
    }
    if (closing) throw new Error('Buildr Web stopped during startup.');

    // A bound port can receive HTTP requests immediately. Complete asynchronous
    // initialization first, then publish the loopback origin in the listen callback.
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Buildr Web server did not bind a TCP address.'));
          return;
        }
        origin = `http://127.0.0.1:${address.port}`;
        resolve({ server, url: origin, initialWorkspaceId, sessionToken, instanceSecret: healthSecret });
      });
    });
  })();
  return { server, ready, shutdown };
}

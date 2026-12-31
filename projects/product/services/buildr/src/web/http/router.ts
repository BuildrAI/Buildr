import {harnessWebRoot, previewLocalFile, readLocalHtmlFile, writeIsolatedLocalHtml} from '@buildr-ai/buildr-harness';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { pickWorkspaceDirectory } from '../infrastructure/directory-picker.ts';
import { binaryResponse, jsonResponse, textResponse, uiPrototypeHtmlResponse, diagramHtmlResponse, eventStreamResponse } from './responses.ts';
import { assertRequestHost, assertReadRequest, assertWriteRequest, assertMutationRequest, assertImageRequest, imageSessionCookie, assertConversationFileRequest, conversationFileCookie, readBinaryBody, readAllowedJsonBody, readJsonBody } from './session.ts';
import { injectedIndexHtml, PUBLIC_ICON_PATHS, serveDistAsset } from './static-files.ts';
import {
  BUILDR_WEB_HTTP_OPERATIONS,
  BUILDR_WEB_HTTP_SCHEMAS,
  buildrWebOperation,
  validateBuildrWebHttp,
} from './buildr-web-http-contracts.ts';

const WORKSPACE_ID = '[0-9a-fA-F-]{36}';
const CONVERSATION_IMAGE_LIMIT = 20 * 1024 * 1024;
const conversationImageTypes = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.avif', 'image/avif'], ['.bmp', 'image/bmp'], ['.ico', 'image/x-icon']]);

function workspaceApiMatch(pathname: any) {
  return pathname.match(new RegExp(`^/api/v1/workspaces/(${WORKSPACE_ID})(/.*)?$`));
}

function contributionRespond(response: any) {
  return Object.freeze({
    binary: (content: any, contentType: any, options?: { disposition: 'inline' | 'attachment'; filename: string }) => binaryResponse(response, 200, content, contentType, options),
    diagramHtml: (content: any) => diagramHtmlResponse(response, content),
    uiPrototypeHtml: (content: any) => uiPrototypeHtmlResponse(response, content),
    stream: (subscription: { events: AsyncIterable<unknown>; close(): void }, validate: (event: unknown) => unknown) => eventStreamResponse(response, subscription, validate),
  });
}

export function createLocalWorkspaceRequestRouter({
  resolveRegisteredWorkspace,
  taskIdPattern,
  sessionToken,
  healthSecret,
  launcherIdentity,
  productIdentity,
  webProfile,
  previewIdentity,
  agentRuntimeStatus,
  httpContributions,
  origin,
  isClosing,
  shutdown,
  restart,
  restartRequested,
  restartStatus,
  permitsRestartShutdown,
  submitTaskRead,
  submitTaskWrite,
  staticRoot,
  developmentWebs = () => null,
  apiGeneration = () => null,
}: any) {
  const validateRequest = (id: any, value: any) => validateBuildrWebHttp(buildrWebOperation(id).requestSchemaId, value, id);
  const workspaceAppRoute = new RegExp(`^/workspaces/${WORKSPACE_ID}(?:/codex|/code(?:/(?:explorer|source-control))?|/overview|/workspace-overview|/connections|/connection-skills|/settings|/knowledge/(?:project|service)/[A-Za-z0-9][A-Za-z0-9._-]*|/skills(?:/[A-Za-z0-9%][A-Za-z0-9%._-]*)?|/repositories(?:/[A-Za-z0-9][A-Za-z0-9._-]*)?|/articles(?:/[A-Za-z0-9][A-Za-z0-9._-]*(?:/${taskIdPattern})?(?:/edit)?)?|/tasks(?:/${taskIdPattern}(?:/prototypes|/document|/changes/[A-Za-z0-9][A-Za-z0-9._-]*/${taskIdPattern})?)?|/projects(?:/[A-Za-z0-9][A-Za-z0-9._-]*(?:/edit)?)?|/services(?:/[A-Za-z0-9][A-Za-z0-9._-]*(?:/[A-Za-z0-9][A-Za-z0-9._-]*(?:/edit)?)?)?)?/?$`);

  return async function routeLocalWorkspaceRequest(request: any, response: any) {
    const began = performance.now();
    const writeHead = response.writeHead;
    response.writeHead = function (...args: any[]) {
      response.setHeader('server-timing', `app;dur=${(performance.now() - began).toFixed(1)}`);
      return writeHead.apply(this, args);
    };
    const trustedOrigin = origin();
    if (!trustedOrigin) {
      jsonResponse(response, 503, { error: { code: 'app_starting', message: 'Buildr Web 正在启动，请稍后重试。' } });
      return;
    }
    assertRequestHost(request, trustedOrigin);
    const requestUrl = new URL(request.url || '/', trustedOrigin);
    const pathname = requestUrl.pathname;
    if (isClosing() && pathname !== '/api/v1/health') {
      jsonResponse(response, 503, { error: { code: 'app_shutting_down', message: 'Buildr 正在退出。' } });
      return;
    }
    if(webProfile?.profile==='desktop'&&!pathname.startsWith('/api/')){
      jsonResponse(response,404,{error:{code:'desktop_api_only'}});return;
    }
    if(request.method==='GET'&&pathname.startsWith('/harness/')){
      const cookie=String(request.headers.cookie||'').split(';').map((value:string)=>value.trim()).find((value:string)=>value.startsWith('buildr-frame='));
      if(cookie?.slice('buildr-frame='.length)!==sessionToken)throw Object.assign(new Error('Harness 页面会话已失效。'),{code:'session_forbidden',status:403});
      assertReadRequest({...request,headers:{...request.headers,'x-buildr-session':sessionToken}},trustedOrigin,sessionToken);
      const development = developmentWebs();
      if (development) {
        response.setHeader('set-cookie', [imageSessionCookie(sessionToken), conversationFileCookie(sessionToken)]);
        await development.harness.handle(request, response, {document: pathname === '/harness/' || pathname === '/harness/index.html' || pathname === '/harness/mermaid-renderer.html',
          entry: pathname.endsWith('/mermaid-renderer.html') ? 'mermaid-renderer.html' : 'index.html', frame: true});
        return;
      }
      if(pathname==='/harness/'||pathname==='/harness/index.html'){
        const html=(await readFile(path.join(harnessWebRoot(),'index.html'),'utf8')).replace('</head>',`<meta name="buildr-session" content="${sessionToken}"><meta name="buildr-web-profile" content="development-harness"></head>`);
        response.setHeader('set-cookie',[imageSessionCookie(sessionToken), conversationFileCookie(sessionToken)]);
        response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",'x-frame-options':'SAMEORIGIN'});response.end(html);return;
      }
      if(await serveDistAsset(response,pathname.slice('/harness'.length),harnessWebRoot(),request))return;
      jsonResponse(response,404,{error:{code:'harness_asset_missing',message:'Harness 网页资源不存在。'}});return;
    }
    if (request.method === 'GET' && (pathname === '/' || pathname === '/development-workbench' || workspaceAppRoute.test(pathname))) {
      response.setHeader('set-cookie', [imageSessionCookie(sessionToken), conversationFileCookie(sessionToken), `buildr-frame=${sessionToken}; Path=/harness/; HttpOnly; SameSite=Strict`]);
      if (developmentWebs()) { await developmentWebs().web.handle(request, response, {document: true}); return; }
      textResponse(response, 200, injectedIndexHtml(sessionToken, previewIdentity, webProfile, staticRoot), 'text/html; charset=utf-8');
      return;
    }
    if ((request.method === 'GET' || (request.method === 'HEAD' && PUBLIC_ICON_PATHS.has(pathname))) && !pathname.startsWith('/api/') && developmentWebs()) {
      const mermaid = pathname === '/mermaid-renderer.html';
      await developmentWebs().web.handle(request, response, {document: mermaid, entry: mermaid ? 'mermaid-renderer.html' : 'index.html', frame: mermaid}); return;
    }
    if ((request.method === 'GET' || (request.method === 'HEAD' && PUBLIC_ICON_PATHS.has(pathname))) && !pathname.startsWith('/api/') && await serveDistAsset(response, pathname, staticRoot, request)) return;
    if (request.method === 'GET' && pathname === '/api/v1/development/status' && developmentWebs()) {
      assertReadRequest(request, trustedOrigin, sessionToken);
      let update: unknown = null;
      if (process.env.BUILDR_DEV_STATUS_FILE) {
        try { update = JSON.parse(await readFile(process.env.BUILDR_DEV_STATUS_FILE, 'utf8')); } catch { /* observation may race the next atomic status publish */ }
      }
      const observed = update as any;
      if (observed?.phase === 'ready' && (observed.hostPid !== process.pid || !apiGeneration()?.available || observed.current !== apiGeneration()?.id))
        observed.phase = 'unconfirmed';
      jsonResponse(response, 200, {mode: 'live', pid: process.pid, hostSnapshot: apiGeneration()?.id ?? process.env.BUILDR_DEV_SNAPSHOT_ID ?? null, update}); return;
    }
    if (request.method === 'GET' && pathname === '/api/v1/health') {
      if (request.headers['x-buildr-instance'] !== healthSecret) {
        jsonResponse(response, 403, { error: { code: 'instance_forbidden', message: 'Buildr instance secret 无效。' } });
        return;
      }
      validateRequest('local-app.health', {});
      jsonResponse(response, 200, {
        schemaVersion: 'buildr.local-app-health/v1',
        ...(webProfile?.profile==='desktop'&&request.headers['x-buildr-desktop']==='session'?{desktopSession:sessionToken}:{}),
        status: isClosing() ? 'stopping' : apiGeneration()?.available===false ? 'unavailable' : 'ready',
        pid: process.pid,
        ...(apiGeneration() ? { apiSnapshot: apiGeneration().id, apiPid: apiGeneration().pid } : {}),
        launcherIdentity,
        productIdentity,
        webProfile,
        previewIdentity,
        agentRuntime: agentRuntimeStatus ? await agentRuntimeStatus() : null,
        restartInProgress: Boolean(restartRequested?.()),
      });
      return;
    }
    if (request.method === 'GET' && pathname === '/api/v1/conversation-image') {
      assertImageRequest(request, trustedOrigin, sessionToken);
      const filePath = requestUrl.searchParams.get('path') ?? '';
      const imageType = conversationImageTypes.get(path.extname(filePath).toLowerCase());
      if (!filePath || filePath.length > 4096 || /[\u0000-\u001f\u007f]/u.test(filePath) || !path.isAbsolute(filePath) || /^[/\\]{2}/u.test(filePath)) {
        jsonResponse(response, 400, { error: { code: 'conversation_image_path_invalid', message: '图片路径无效。' } });
        return;
      }
      if (!imageType) {
        jsonResponse(response, 415, { error: { code: 'conversation_image_type_unsupported', message: '仅支持常见位图图片。' } });
        return;
      }
      try {
        const info = await stat(filePath);
        if (!info.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOENT' });
        if (info.size > CONVERSATION_IMAGE_LIMIT) {
          jsonResponse(response, 413, { error: { code: 'conversation_image_too_large', message: '图片超过 20 MB 限制。' } });
          return;
        }
        binaryResponse(response, 200, await readFile(filePath), imageType);
      } catch (error: any) {
        if (error?.code === 'EACCES') jsonResponse(response, 403, { error: { code: 'conversation_image_forbidden', message: '图片不可读取。' } });
        else if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') jsonResponse(response, 404, { error: { code: 'conversation_image_missing', message: '图片不存在。' } });
        else jsonResponse(response, 500, { error: { code: 'conversation_image_unavailable', message: '图片读取失败。' } });
      }
      return;
    }
    if (request.method === 'POST' && pathname === '/api/v1/conversation-file') {
      assertWriteRequest(request, trustedOrigin, sessionToken);
      const rawInput = await readJsonBody(request, 16384);
      const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput as { path?: unknown; cwd?: unknown } : null;
      if (!input || Object.keys(input).some(key => !['path', 'cwd'].includes(key)) || typeof input.path !== 'string' || (input.cwd !== undefined && typeof input.cwd !== 'string')) {
        jsonResponse(response, 400, { error: { code: 'conversation_file_invalid', message: '文件请求无效。' } });
        return;
      }
      const preview = await previewLocalFile({ path: input.path, cwd: input.cwd });
      jsonResponse(response, 200, preview.kind === 'html' ? { ...preview, htmlUrl: `/api/v1/conversation-file/html?path=${encodeURIComponent(preview.path)}` } : preview);
      return;
    }
    if (request.method === 'GET' && pathname === '/api/v1/conversation-file/html') {
      assertConversationFileRequest(request, trustedOrigin, sessionToken);
      const filePath = requestUrl.searchParams.get('path') ?? '';
      const { html } = await readLocalHtmlFile({ path: filePath });
      writeIsolatedLocalHtml(response, html);
      return;
    }
    for (const contribution of httpContributions) {
      if (typeof contribution.handleTopLevel !== 'function') continue;
      const contributedResponse = await contribution.handleTopLevel({
        request,
        pathname,
        searchParams: requestUrl.searchParams,
        trustedOrigin,
        webProfile,
        authorizeRead: () => assertReadRequest(request, trustedOrigin, sessionToken),
        authorizeWrite: () => assertWriteRequest(request, trustedOrigin, sessionToken),
        readJsonBody: (maxBytes?: number) => readJsonBody(request, maxBytes),
        authorizeMutation: () => assertMutationRequest(request, trustedOrigin, sessionToken),
        readBinaryBody: (maxBytes: number) => readBinaryBody(request, maxBytes),
        pickWorkspaceDirectory,
        submitApplicationRead: (operation:string,root:string,id:string) => submitTaskRead(request,response,operation,root,id),
        previewIdentity,
        respond: contributionRespond(response),
      });
      if (contributedResponse === true) return;
      if (contributedResponse) return jsonResponse(response, contributedResponse.status, contributedResponse.body);
    }
    if (request.method === 'POST' && pathname === '/api/v1/app/quit') {
      assertWriteRequest(request, trustedOrigin, sessionToken);
      validateRequest('local-app.quit', await readJsonBody(request));
      jsonResponse(response, 202, { status: 'stopping' });
      shutdown();
      return;
    }
    if (request.method === 'GET' && pathname === '/api/v1/app/restart-status') {
      assertReadRequest(request, trustedOrigin, sessionToken);
      validateRequest('local-app.restart-status', {});
      jsonResponse(response, 200, restartStatus?.() || { status: 'idle' });
      return;
    }
    if (request.method === 'POST' && pathname === '/api/v1/app/restart') {
      assertWriteRequest(request, trustedOrigin, sessionToken);
      validateRequest('local-app.restart', await readJsonBody(request));
      // Reading a slow body yields to authenticated shutdown requests. Recheck
      // immediately before accepting a restart so a closing host cannot spawn.
      if (isClosing()) {
        jsonResponse(response, 503, { error: { code: 'app_shutting_down', message: 'Buildr 正在退出。' } });
        return;
      }
      if (previewIdentity) {
        const error: Error & Record<string, any> = new Error('开发预览实例不支持重启，请使用 preview stop 后重新启动。');
        error.code = 'restart_preview_unsupported';
        error.status = 409;
        throw error;
      }
      if (restartRequested?.()) {
        const error: Error & Record<string, any> = new Error('Buildr Web 重启已在进行。');
        error.code = 'restart_in_progress';
        error.status = 409;
        throw error;
      }
      jsonResponse(response, 202, { status: 'restarting' });
      restart?.();
      return;
    }
    if (request.method === 'POST' && pathname === '/api/v1/app/quit-instance') {
      if (request.headers['x-buildr-instance'] !== healthSecret) {
        jsonResponse(response, 403, { error: { code: 'instance_forbidden', message: 'Buildr instance secret 无效。' } });
        return;
      }
      validateRequest('local-app.quit-instance', {});
      if (permitsRestartShutdown && !permitsRestartShutdown(request.headers['x-buildr-restart-attempt'])) {
        jsonResponse(response, 409, { error: { code: 'restart_in_progress', message: 'Buildr Web 重启交接正在进行，请等待后重新核对实例。' } });
        return;
      }
      jsonResponse(response, 202, { status: 'stopping' });
      shutdown();
      return;
    }
    const apiMatch = workspaceApiMatch(pathname);
    if (apiMatch) {
      if (requestUrl.searchParams.has('target') || requestUrl.searchParams.has('path') || requestUrl.searchParams.has('root')) {
        const error: Error & Record<string, any> = new Error('Workspace API 只接受已登记 workspaceId，不接受 filesystem path。');
        error.code = 'target_forbidden';
        error.status = 400;
        throw error;
      }
      const workspaceId = apiMatch[1];
      const suffix = apiMatch[2] || '';
      if (/^\/connections(?:\/|$)/.test(suffix)) {
        jsonResponse(response, 410, { error: { code: 'connection_retired', message: '旧连接接口已退役，请使用 connection-skills 及 mysql-query。' } });
        return;
      }
      const { rootPath: root } = resolveRegisteredWorkspace(workspaceId, { touch: request.method === 'GET' });
      for (const contribution of httpContributions) {
        if (typeof contribution.handle !== 'function') continue;
        const contributedResponse = await contribution.handle({
          request,
          suffix,
          searchParams: requestUrl.searchParams,
          root,
          workspaceId,
          webProfile,
          authorizeRead: () => assertReadRequest(request, trustedOrigin, sessionToken),
          authorizeMutation: () => assertMutationRequest(request, trustedOrigin, sessionToken),
          authorizeWrite: () => assertWriteRequest(request, trustedOrigin, sessionToken),
          readBody: (allowed: any, label: any, maxBytes?: number) => readAllowedJsonBody(request, allowed, label, maxBytes),
          readJsonBody: (maxBytes?: number) => readJsonBody(request, maxBytes),
          readBinaryBody: (maxBytes: number) => readBinaryBody(request, maxBytes),
          async untilDisconnected<T>(run: (signal: AbortSignal) => Promise<T>) {
            const controller = new AbortController();
            const abort = () => controller.abort();
            request.once('aborted', abort);
            response.once('close', abort);
            if (request.aborted || response.destroyed) abort();
            try { return await run(controller.signal); }
            finally {
              request.removeListener('aborted', abort);
              response.removeListener('close', abort);
            }
          },
          submitTaskRead: (operation: any, taskId: any, input: any = {}, signal?: AbortSignal) => submitTaskRead(request, response, operation, root, taskId, input, signal),
          submitTaskWrite: (operation: any, input: any = {}) => submitTaskWrite(operation, root, input),
          respond: contributionRespond(response),
        });
        if (contributedResponse === true) return;
        if (contributedResponse) return jsonResponse(response, contributedResponse.status, contributedResponse.body);
      }
    }
    jsonResponse(response, 404, { error: { code: 'not_found', message: '请求的 Buildr Web 资源不存在。' } });
  };
}

export { BUILDR_WEB_HTTP_OPERATIONS, BUILDR_WEB_HTTP_SCHEMAS };

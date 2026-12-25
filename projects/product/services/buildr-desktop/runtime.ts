import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type Target = { source: string; data: string; port?: number; desktopId?: string };

export function address(value: string, port?: number) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    (port && Number(url.port) !== port)
  )
    throw new Error('实例地址不匹配');
  return url.origin;
}

export async function verify(target: Target, request = fetch) {
  const instance = JSON.parse(await readFile(path.join(target.data, 'instance.json'), 'utf8'));
  const origin = address(instance.url, target.port);
  if (
    !Number.isSafeInteger(instance.pid) ||
    instance.pid <= 0 ||
    !instance.secret ||
    instance.productIdentity?.sourceRoot !== target.source ||
    instance.webProfile?.dataRoot !== target.data
  ) {
    throw new Error('服务记录属于其他检出或配置');
  }
  const channel = target.desktopId ? 'desktop' : 'development';
  if (
    target.desktopId &&
    (instance.productIdentity.installationIdentity !== target.desktopId ||
      instance.productIdentity.channel !== channel ||
      instance.webProfile.profile !== channel)
  )
    throw Error('桌面实例来源不匹配');
  const result = await request(origin + '/api/v1/health', {
    headers: {
      'x-buildr-instance': instance.secret,
      ...(target.desktopId ? { 'x-buildr-desktop': 'session' } : {}),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(1500),
  });
  if (!result.ok) throw new Error('无法确认服务');
  const health = await result.json();
  if (
    health.schemaVersion !== 'buildr.local-app-health/v1' ||
    health.status !== 'ready' ||
    health.pid !== instance.pid ||
    health.restartInProgress ||
    (target.desktopId && health.productIdentity?.installationIdentity !== target.desktopId) ||
    health.webProfile?.profile !== channel ||
    health.webProfile?.dataRoot !== target.data ||
    health.productIdentity?.channel !== channel ||
    health.productIdentity.runtime?.role !== channel ||
    health.productIdentity.sourceRoot !== target.source
  ) {
    throw new Error('服务身份或状态不匹配');
  }
  if (target.desktopId && !/^[a-f0-9]{64}$/.test(health.desktopSession || ''))
    throw Error('后台不支持桌面本地页面，请先安全退出旧后台');
  return {
    ...(target.desktopId
      ? {
          quitForUpdate: async () => {
            const result = await request(origin + '/api/v1/app/quit-instance', {
              method: 'POST',
              headers: { 'x-buildr-instance': instance.secret },
              redirect: 'error',
              signal: AbortSignal.timeout(3000),
            });
            if (result.status !== 202) throw Error('后台拒绝退出');
          },
          backend: { origin, token: health.desktopSession as string },
        }
      : {}),
    origin,
    pid: instance.pid as number,
    idle: health.agentRuntime?.busy === false && health.agentRuntime.accepting === true,
  };
}

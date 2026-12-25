import {readFile} from 'node:fs/promises';
import path from 'node:path';

export type Target = {source: string; data: string; port?: number};

export function address(value: string, port?: number) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (port && Number(url.port) !== port)) throw new Error('开发实例地址不匹配');
  return url.origin;
}

export async function verify(target: Target, request = fetch) {
  const instance = JSON.parse(await readFile(path.join(target.data, 'instance.json'), 'utf8'));
  const origin = address(instance.url, target.port);
  if (!Number.isSafeInteger(instance.pid) || instance.pid <= 0 || !instance.secret ||
      instance.productIdentity?.sourceRoot !== target.source || instance.webProfile?.dataRoot !== target.data) {
    throw new Error('服务记录属于其他检出或配置');
  }
  const result = await request(origin + '/api/v1/health', {
    headers: {'x-buildr-instance': instance.secret}, redirect: 'error', signal: AbortSignal.timeout(1500),
  });
  if (!result.ok) throw new Error('无法确认开发服务');
  const health = await result.json();
  if (health.schemaVersion !== 'buildr.local-app-health/v1' || health.status !== 'ready' ||
      health.pid !== instance.pid || health.restartInProgress || health.webProfile?.profile !== 'development' ||
      health.webProfile?.dataRoot !== target.data || health.productIdentity?.channel !== 'development' ||
      health.productIdentity.runtime?.role !== 'development' || health.productIdentity.sourceRoot !== target.source) {
    throw new Error('开发服务身份或状态不匹配');
  }
  return {origin, pid: instance.pid as number, idle: health.agentRuntime?.busy === false && health.agentRuntime.accepting === true};
}

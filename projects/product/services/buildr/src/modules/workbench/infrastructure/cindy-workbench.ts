import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defaultWebDataRoot } from '../../installation/contracts/web-profile.ts';

type CindyError = Error & { code: string; status: number };
type WorkbenchWebProfile = { profile: string; dataRoot: string };
const unavailable = () => Object.assign(new Error('未连接本机 Cindy 工作台实例。'), { code: 'cindy_workbench_unavailable', status: 409 });

function readPrivateObject(filename: string): Record<string, unknown> {
  let fd: number | undefined;
  try {
    fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4096 || (info.mode & 0o077) !== 0
      || (process.getuid && info.uid !== process.getuid())) throw unavailable();
    const value: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
    return value as Record<string, unknown>;
  } catch { throw unavailable(); }
  finally { if (fd !== undefined) closeSync(fd); }
}

function descriptorPath(webProfile?: WorkbenchWebProfile) {
  const override = process.env.BUILDR_CINDY_WORKBENCH_BINDING;
  if (override !== undefined) {
    if (!path.isAbsolute(override)) throw unavailable();
    return override;
  }
  if (webProfile?.profile !== 'development' || webProfile.dataRoot !== defaultWebDataRoot('development')) throw unavailable();
  const { version, descriptor } = readPrivateObject(path.join(webProfile.dataRoot, 'cindy-workbench-pairing.json'));
  if (version !== 1 || typeof descriptor !== 'string' || !path.isAbsolute(descriptor)) throw unavailable();
  return descriptor;
}

export const taskDraftUnsupported = 'cindy_workbench_task_draft_unsupported';

function descriptor(webProfile?: WorkbenchWebProfile) {
  const { version, port, token, taskDraft } = readPrivateObject(descriptorPath(webProfile));
  if (version !== 1 || typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535
    || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw unavailable();
  return { port, token, taskDraft: taskDraft === true };
}

const failureMessages: Record<string, string> = {
  WORKBENCH_REGISTRAR_CHANGED: '任务已有可核实的登记伙伴，请重新点击「加到对话」。',
  TARGET_UNAVAILABLE: '该 Cindy 会话或伙伴不再可用。',
  REMOTE_UNAVAILABLE: '无法核对目标设备上的会话。',
  PERMISSION_DENIED: 'Cindy 未授权此操作，或当前账号已切换。',
  MCP_APP_DRAFT_UNAVAILABLE: 'Cindy 草稿暂不可写。',
  MCP_APP_ACTION_TIMEOUT: 'Cindy 未确认草稿结果。请先核对输入框。',
  MCP_APP_ACTION_CANCELLED: 'Cindy 未确认草稿结果。请先核对输入框。',
};

export async function cindyWorkbenchAction(action: 'buddies' | 'open' | 'draft' | 'sessions' | 'task-draft', input?: object, webProfile?: WorkbenchWebProfile): Promise<unknown> {
  const { port, token, taskDraft } = descriptor(webProfile);
  if (action === 'task-draft' && !taskDraft) {
    throw Object.assign(new Error('配对的 Cindy Dev 尚未支持任务登记人，请更新后重试。'), {
      code: taskDraftUnsupported, status: 409,
    }) satisfies CindyError;
  }
  let response: Response;
  let result: unknown;
  try {
    response = await fetch(`http://127.0.0.1:${port}/buildr-workbench/v1/${action}`, {
      method: input ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, ...(input ? { 'content-type': 'application/json' } : {}) },
      ...(input ? { body: JSON.stringify(input) } : {}),
      redirect: 'error', signal: AbortSignal.timeout(9000),
    });
    result = await response.json();
  } catch { throw unavailable(); }
  if (!response.ok) {
    const code = (result as { error?: string } | null)?.error;
    const message = code && Object.hasOwn(failureMessages, code) ? failureMessages[code] : 'Cindy 尚未就绪。';
    throw Object.assign(new Error(message), { code: 'cindy_workbench_action_failed', status: 409 }) satisfies CindyError;
  }
  return result;
}

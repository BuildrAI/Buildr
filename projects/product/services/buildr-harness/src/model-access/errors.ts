import { errorDiagnostic } from '../domain/error-diagnostic.ts';
import { ModelAccessError } from './contracts.ts';

/** Unexpected exceptions stay private; typed model failures retain their safe diagnosis. */
export function modelFailure(error: unknown): { code: string; message: string } {
  if (error instanceof ModelAccessError) return { code: error.code, message: errorDiagnostic(error.message) ?? '模型请求未完成。' };
  const code = error instanceof Error && /^model_[a-z0-9_]{1,100}$/.test(error.message) ? error.message : 'model_upstream_failed';
  return { code, message: `模型响应流未完成（${code}）。` };
}

export function upstreamFailure(value: unknown, status = 502): ModelAccessError {
  const error = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
  const code = typeof error.code === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(error.code) ? error.code : 'model_upstream_failed';
  const message = errorDiagnostic(error.message);
  if (/quota[_ .-]*(?:exhausted|exceeded|depleted)|insufficient[_ .-]*(?:quota|credits?|balance)|(?:usage|daily)[_ .-]*limit|credits?[^\n]{0,40}(?:exhausted|depleted|insufficient)|额度[^\n]{0,20}(?:用尽|耗尽|不足)|余额不足/i.test(`${code} ${message ?? ''}`)) {
    return new ModelAccessError('model_quota_exhausted', `供应商额度已用尽，请更换可用供应商或模型后继续。${message ? ` ${message}` : ''}`, 429);
  }
  return new ModelAccessError(code, message ? `${code}: ${message}` : `模型请求响应失败（HTTP ${status}，${code}）。`, status);
}

/** Only pass known classifications across the local gateway, never provider bodies. */
export function generationFailure(status: number, code: string | null): ModelAccessError {
  if (code === 'model_quota_exhausted') return new ModelAccessError(code, '模型额度不足，请检查额度或更换模型。', 429);
  if (status === 401 || status === 403) return new ModelAccessError('model_access_denied', '模型认证失败或访问被拒绝，请检查登录和权限。', status);
  if (status === 429) return new ModelAccessError('model_rate_limited', '模型请求受限，请稍后再试。', status);
  if ([502, 503, 504, 500].includes(status)) return new ModelAccessError('model_service_unavailable', `模型服务暂时不可用（HTTP ${status}）。`, status);
  return new ModelAccessError('model_generation_failed', `模型请求未成功（HTTP ${status}）。`, status);
}

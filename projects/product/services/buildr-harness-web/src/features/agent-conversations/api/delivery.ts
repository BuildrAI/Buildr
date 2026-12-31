import { checkActive, pause, transient, uncertain, writeFailure } from '../../../network.ts';
import type { SessionAdapter } from '../../../api/index.ts';

/** The only mutation is the first call. A missing receipt may race an in-flight write. */
export async function confirmDelivery<T>(
  submit: () => Promise<T>,
  lookup: (signal: AbortSignal) => Promise<T | undefined>,
): Promise<T> {
  try {
    return await submit();
  } catch (error) {
    if (!transient(error)) throw error;
    writeFailure(error);
    const signal = AbortSignal.timeout(35000);
    for (const delay of [0, 500, 1500, 3000]) {
      try {
        checkActive();
        if (delay) await pause(delay, signal);
        const receipt = await lookup(signal);
        if (receipt !== undefined) return receipt;
      } catch (failure) {
        // A lookup rejection is never a rejection of the original submission.
        if (signal.aborted || !transient(failure)) break;
      }
    }
    throw Object.assign(new Error(uncertain), { code: 'delivery_unknown' });
  }
}

export async function uploadOnce<T>(send: (signal: AbortSignal) => Promise<Response>, session: SessionAdapter) {
  checkActive();
  const signal = AbortSignal.timeout(120000);
  let response = await send(signal);
  if (response.status === 403 && session.refreshSession) {
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    if (body?.error?.code === 'session_forbidden' && (await session.refreshSession(signal))) {
      checkActive();
      response = await send(signal);
    }
  }
  if (response.ok) return (await response.json()) as T;
  const body = await response.json().catch(() => null);
  throw Object.assign(new Error(body?.error?.message || '附件上传失败。'), {
    status: response.status,
    code: body?.error?.code,
    details: body?.error?.details,
  });
}

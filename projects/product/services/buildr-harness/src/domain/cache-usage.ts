export type SessionCache = { input: number; cached: number };

export function sessionCache(input: unknown, cached: unknown): SessionCache | null {
  if (typeof input !== 'number' || typeof cached !== 'number' || !Number.isSafeInteger(input) ||
      !Number.isSafeInteger(cached) || input <= 0 || cached < 0 || cached > input) return null;
  return { input, cached };
}

export function codexSessionCache(usage: any) {
  return sessionCache(usage?.total?.inputTokens, usage?.total?.cachedInputTokens);
}

export function dshSessionCache(projection: any) {
  if (projection?.kind !== 'sequenced') return null;
  const { uncachedInputTokens, cacheReadTokens, cacheWriteTokens } = projection.values?.tokenUsage ?? {};
  if (![uncachedInputTokens, cacheReadTokens, cacheWriteTokens].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return sessionCache(uncachedInputTokens + cacheReadTokens + cacheWriteTokens, cacheReadTokens);
}

export type SessionWindow = { usedTokens: number; windowTokens: number };

export function codexSessionWindow(usage: any): SessionWindow | undefined {
  const usedTokens = usage?.last?.totalTokens;
  const windowTokens = usage?.modelContextWindow;
  if (Number.isSafeInteger(usedTokens) && usedTokens >= 0 && Number.isSafeInteger(windowTokens) && windowTokens > 0)
    return { usedTokens, windowTokens };
}

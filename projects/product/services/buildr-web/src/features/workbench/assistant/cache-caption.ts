type Sample = { hitRate?: number | null; reportedInput?: number; cached?: number; cacheMissing?: number };
export type CacheRates = { answer?: Sample; decision?: Sample; check?: Sample };

function percent(...samples: (Sample | undefined)[]) {
  let input = 0,
    cached = 0,
    partial = false;
  for (const s of samples) {
    if (!s) continue;
    const n = s.reportedInput,
      c = s.cached;
    if (
      n !== undefined &&
      c !== undefined &&
      Number.isSafeInteger(n) &&
      n > 0 &&
      Number.isSafeInteger(c) &&
      c >= 0 &&
      c <= n
    ) {
      input += n;
      cached += c;
    } else if (n || c) partial = true;
    if (s.cacheMissing) partial = true;
  }
  // Older hosts may only report the rate for the primary role.
  const rate = input ? cached / input : samples[0]?.reportedInput === undefined ? samples[0]?.hitRate : null;
  return typeof rate === 'number' && rate >= 0 && rate <= 1
    ? `${Math.round(rate * 100)}%${partial ? '（部分）' : ''}`
    : '--';
}

export function cacheCaption(rates?: CacheRates) {
  return `答复 ${percent(rates?.answer)}　决策 ${percent(rates?.decision, rates?.check)}`;
}

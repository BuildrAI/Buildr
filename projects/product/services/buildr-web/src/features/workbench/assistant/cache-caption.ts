type Sample = { calls?: number; hitRate?: number | null; reportedInput?: number; cached?: number; cacheMissing?: number };
export type CacheRates = { answer?: Sample; decision?: Sample; check?: Sample };

function summarize(...samples: (Sample | undefined)[]) {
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
  const percent = typeof rate === 'number' && rate >= 0 && rate <= 1 ? Math.round(rate * 100) : null;
  const hasCalls = partial || samples.some(s => s?.calls && s.calls > 0);
  return {
    ...(percent === null && { missing: hasCalls ? '未报告用量' : samples.some(s => s?.calls === 0) ? '暂无调用' : '暂无数据' }),
    percent,
    label: percent === null ? '--' : `${percent}%${partial ? '（部分）' : ''}`,
    tokens: input ? `${cached.toLocaleString('zh-CN')} / ${input.toLocaleString('zh-CN')}` : undefined,
  };
}

export function cacheRows(rates?: CacheRates) {
  return [
    { role: '答复', ...summarize(rates?.answer) },
    { role: '决策', ...summarize(rates?.decision, rates?.check) },
  ];
}

export function cacheCaption(rates?: CacheRates) {
  return cacheRows(rates).map(row => `${row.role} ${row.label}`).join('　');
}

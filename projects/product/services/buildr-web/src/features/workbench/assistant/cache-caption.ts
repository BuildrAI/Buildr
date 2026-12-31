type Totals = { input: number; cached: number } | null;
export type CacheTotals = { answer: Totals; decision: Totals; context?: { usedTokens: number; windowTokens: number } };

function formatRate(percent: number) {
  if (percent > 0 && percent < 0.1) return '<0.1%';
  if (percent > 99.9 && percent < 100) return '>99.9%';
  return `${Math.round(percent * 10) / 10}%`;
}

function summarize(totals: Totals | undefined, pending: boolean) {
  const unavailable = (label: string) => ({ label, percent: null, tokens: undefined });
  if (totals === undefined) return unavailable(pending ? '读取中' : '读取失败');
  if (totals === null) return unavailable('暂无原生用量');
  const { input: reportedInput, cached } = totals;
  if (!Number.isSafeInteger(reportedInput) || reportedInput <= 0 || !Number.isSafeInteger(cached) || cached < 0 || cached > reportedInput)
    return unavailable('数据异常');
  const percent = cached / reportedInput * 100;
  return {
    percent,
    label: formatRate(percent),
    tokens: `缓存输入 / 已报告输入 Token：${cached.toLocaleString('zh-CN')} / ${reportedInput.toLocaleString('zh-CN')}`,
  };
}

export function cacheRows(totals?: CacheTotals | null) {
  return [
    { role: '答复', ...summarize(totals?.answer, totals === undefined) },
    { role: '决策', ...summarize(totals?.decision, totals === undefined) },
  ];
}

export function windowPercent(context: CacheTotals['context']) {
  if (!context) return;
  const { usedTokens, windowTokens } = context;
  if (!Number.isSafeInteger(usedTokens) || usedTokens < 0 || !Number.isSafeInteger(windowTokens) || windowTokens <= 0) return;
  return Math.min(100, Math.floor(usedTokens / windowTokens * 100));
}

type Totals = { calls: number; reportedInput: number; cached: number; cacheMissing: number };
export type CacheTotals = { answer: Totals; decision: Totals };

function formatRate(percent: number) {
  if (percent > 0 && percent < 0.1) return '<0.1%';
  if (percent > 99.9 && percent < 100) return '>99.9%';
  return `${Math.round(percent * 10) / 10}%`;
}

function summarize(totals: Totals | undefined, pending: boolean) {
  const unavailable = (label: string) => ({ label, percent: null, tokens: undefined });
  if (!totals) return unavailable(pending ? '读取中' : '读取失败');
  const { calls, reportedInput, cached, cacheMissing } = totals;
  if (![calls, reportedInput, cached, cacheMissing].every(n => Number.isSafeInteger(n) && n >= 0) ||
      cached > reportedInput || cacheMissing > calls || (calls === cacheMissing) !== (reportedInput === 0))
    return unavailable('数据异常');
  if (!calls) return unavailable('暂无调用');
  if (!reportedInput) return unavailable('未报告用量');
  const percent = cached / reportedInput * 100;
  return {
    percent,
    label: formatRate(percent) + (cacheMissing ? '（部分）' : ''),
    tokens: `缓存输入 / 已报告输入 Token：${cached.toLocaleString('zh-CN')} / ${reportedInput.toLocaleString('zh-CN')}`,
  };
}

export function cacheRows(totals?: CacheTotals | null) {
  return [
    { role: '答复', ...summarize(totals?.answer, totals === undefined) },
    { role: '决策', ...summarize(totals?.decision, totals === undefined) },
  ];
}

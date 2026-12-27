type Sample = { hitRate?: number | null };
export type CacheRates = { answer?: Sample; decision?: Sample };

function percent(rate?: number | null) {
  return typeof rate === 'number' && rate >= 0 && rate <= 1 ? `${Math.round(rate * 100)}%` : '--';
}

export function cacheCaption(rates?: CacheRates) {
  return `答复 ${percent(rates?.answer?.hitRate)}　决策 ${percent(rates?.decision?.hitRate)}`;
}

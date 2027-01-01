export function readOrder(value: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(ids) && ids.every(id => typeof id === 'string') ? ids : [];
  } catch { return []; }
}

export function orderedBots(ids: string[], order: string[]): string[] {
  const remaining = new Set(ids);
  return [...order.filter(id => remaining.delete(id)), ...remaining];
}

export function moveBot(ids: string[], source: string, target: string): string[] {
  const from = ids.indexOf(source);
  const to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return ids;
  const next = ids.slice();
  next.splice(from, 1);
  next.splice(to, 0, source);
  return next;
}

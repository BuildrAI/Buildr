// A directory snapshot may lead the rendered feed or arrive after it.
export type Progress = { seen: number; latest: number; since?: number };
export function advance(previous: Progress | undefined, alert: number, read: number | undefined, now: number): Progress {
  const latest = Math.max(previous?.latest ?? 0, alert);
  const seen = Math.max(previous?.seen ?? read ?? alert, read ?? 0);
  return { seen, latest, since: latest > seen ? previous?.since ?? now : undefined };
}

import type { openTeamRunStore } from '../persistence/team-run-store.ts';

type Store = Pick<ReturnType<typeof openTeamRunStore>, 'observeExpired' | 'claimNext' | 'renew' | 'finish'>;
type Scope = Parameters<Store['claimNext']>[0];
type Run = NonNullable<ReturnType<Store['claimNext']>>['run'];
type Outcome = Parameters<Store['finish']>[1];

export async function executeNextTeamRun(
  store: Store,
  scope: Scope,
  execute: (run: Run, signal: AbortSignal) => Promise<Outcome>,
) {
  store.observeExpired();
  const claim = store.claimNext(scope);
  if (!claim) return { status: 'idle' as const };

  const abort = new AbortController();
  let heartbeatFailure: unknown;
  const heartbeat = setInterval(() => {
    try {
      if (!store.renew(claim.lease)) abort.abort(new Error('团队执行租约已经失效。'));
    } catch (error) {
      heartbeatFailure = error;
      abort.abort(error);
    }
    if (abort.signal.aborted) clearInterval(heartbeat);
  }, Math.max(1, Math.floor(claim.leaseMs / 3)));
  heartbeat.unref();

  try {
    // Only an observed terminal outcome can be recorded. If the adapter throws,
    // the coordinator lets the lease expire and the owner decides how to recover.
    const outcome = await execute(claim.run, abort.signal);
    if (heartbeatFailure) throw heartbeatFailure;
    const finished = abort.signal.aborted ? undefined : store.finish(claim.lease, outcome);
    return finished
      ? { status: 'recorded' as const, run: finished }
      : { status: 'unconfirmed' as const, runId: claim.run.runId };
  } finally {
    clearInterval(heartbeat);
  }
}

import { randomUUID } from 'node:crypto';

// Only completed history blocks are eligible. Never retain the final turn,
// which can contain an attachment, a current decision or a user correction.
export class GenerationWindow {
  private readonly entries = new Map<string, { prefix: string; ticket: string; until: number }>();
  retire(instance:string) {
    for (const key of this.entries.keys()) if (JSON.parse(key).at(-1) === instance) this.entries.delete(key);
  }
  key(owner: string, input: Record<string, unknown>) {
    const { agentId, accountId, expectedIdentity, modelId, reasoningEffort, serviceTier, promptCacheKey } = input;
    if (agentId !== 'buildr-assistant' || typeof promptCacheKey !== 'string' || !/^[a-f0-9]{32}$/.test(promptCacheKey))
      return;
    return JSON.stringify([
      owner,
      agentId,
      accountId,
      expectedIdentity,
      modelId,
      reasoningEffort,
      serviceTier,
      promptCacheKey,
      (input.restricted as {instance?:string}|undefined)?.instance,
    ]);
  }
  private get(key: string) {
    const entry = this.entries.get(key);
    if (entry && entry.until > Date.now()) return entry;
    this.entries.delete(key);
  }
  prepare(key: string, prompt: string) {
    const prior = this.get(key);
    if (!prior || !prompt.startsWith(prior.prefix)) return { prompt, reused: 0 };
    return { prompt: prompt.slice(prior.prefix.length), ticket: prior.ticket, reused: Buffer.byteLength(prior.prefix) };
  }
  restore(key: string, ticket: unknown, suffix: string) {
    const prior = this.get(key);
    return prior && prior.ticket === ticket ? prior.prefix + suffix : undefined;
  }
  remember(key: string, prompt: string, ticket: string = randomUUID()) {
    const cut = prompt.lastIndexOf('\n\n');
    this.entries.delete(key);
    if (cut <= 0 || cut > 96000) return;
    if (this.entries.size >= 16) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key, { prefix: prompt.slice(0, cut + 2), ticket, until: Date.now() + 300000 });
    return ticket;
  }
}

// Only the host registers providers. Review output can select a key, never a query or a path.
export type ReviewSignal = { key: string; label: string; ready: boolean };
export function reviewSignals() {
  const providers = new Map<string, {label:string; read:(scope:string, instance?:string)=>boolean | undefined}>();
  const listeners = new Set<(key:string)=>void>();
  return {
    register(key:string, label:string, read:(scope:string, instance?:string)=>boolean | undefined) {
      if (providers.has(key)) throw Error('恢复事件已注册');
      providers.set(key,{label,read});
      return () => {
        for (const listener of listeners) {
          try { listener(key); } catch { /* A committed change must not fail because of an observer. */ }
        }
      };
    },
    snapshot(scope:string, instance?:string): ReviewSignal[] {
      const items: ReviewSignal[] = [];
      for (const [key, provider] of providers) {
        try {
          const ready = provider.read(scope,instance);
          if (typeof ready === 'boolean') items.push({key,label:provider.label,ready});
        } catch { /* Unknown is neither available nor a baseline. */ }
      }
      return items;
    },
    subscribe(listener:(key:string)=>void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

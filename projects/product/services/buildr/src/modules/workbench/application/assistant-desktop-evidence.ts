import { readFileSync, watchFile, unwatchFile } from 'node:fs';
import path from 'node:path';

// Only the host selects the receipt. No model-supplied paths or process actions.
// This is a wake-up signal, never proof of acceptance or of a successful test.
export function desktopEvidence(data: string) {
  try {
    const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
    const source = read(path.join(data, 'development-source.json'));
    if (source.schemaVersion !== 'buildr.development-source/v1' || source.channel !== 'development' ||
        !path.isAbsolute(source.sourceRoot) || path.basename(source.sourceRoot) !== 'buildr') return;
    if (!path.isAbsolute(source.workspaceRoot)) return;
    const dir = path.resolve(source.sourceRoot, '../buildr-desktop/.dev');
    const file = path.join(dir, 'running.json');
    return {
      workspace: source.workspaceRoot,
      read() {
        try {
          const running = read(file);
          const installed = read(path.join(dir, 'inputs.json')).buildId;
          if (running.data !== data || !Number.isSafeInteger(running.pid) || running.pid <= 0 ||
              typeof running.generation !== 'string' || !running.generation ||
              typeof installed !== 'string' || !installed || typeof running.buildId !== 'string') return;
          process.kill(running.pid, 0);
          return { generation: running.generation, current: running.ready === true && running.buildId === installed,
            deferred: !!running.deferred };
        } catch { return; }
      },
      subscribe(notify: () => void) {
        watchFile(file, { persistent: false, interval: 2000 }, notify);
        return () => unwatchFile(file, notify);
      },
    };
  } catch { return; }
}

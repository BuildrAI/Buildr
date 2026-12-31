import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Keep only inputs contributing bytes to emitted JS. The desktop packager
// matches the output digest against the extracted npm payload, not this tree.
export function desktopInputs() {
  const web = path.resolve(import.meta.dirname, '..');
  const modules = new Map();
  const build = {};
  const sha = (code) => createHash('sha256').update(code).digest('hex');
  return {
    name: 'desktop-inputs',
    apply: 'build',
    enforce: 'pre',
    configResolved(config) {
      // Build provenance is separate from modules contributing runtime bytes.
      for (const file of config.configFileDependencies) {
        const name = path.relative(web, file);
        if (name !== 'vite.config.ts' && !/^tools\/[\w-]+\.mjs$/.test(name)) continue;
        build[name] = sha(readFileSync(file));
        if (name.endsWith('.mjs')) {
          const types = file.slice(0, -4) + '.d.mts';
          if (existsSync(types)) build[path.relative(web, types)] = sha(readFileSync(types));
        }
      }
    },
    transform(code, id) {
      if (id.startsWith(web + '/src/')) modules.set(id, sha(code));
    },
    writeBundle(_, bundle) {
      const chunks = Object.values(bundle).flatMap((chunk) =>
        chunk.type !== 'chunk'
          ? []
          : [
              {
                name: chunk.fileName,
                sha256: sha(chunk.code),
                modules: Object.fromEntries(
                  Object.entries(chunk.modules)
                    .filter(([id, m]) => modules.has(id) && m.renderedLength > 0)
                    .map(([id]) => [path.relative(web, id), modules.get(id)]),
                ),
              },
            ],
      );
      const dir = path.resolve(web, '../buildr/build');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'desktop-web-inputs.json'), JSON.stringify({ build, chunks }));
    },
  };
}

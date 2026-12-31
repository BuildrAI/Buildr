import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Keep only inputs contributing bytes to emitted JS. The desktop packager
// matches the output digest against the extracted npm payload, not this tree.
export function desktopInputs() {
  const web = path.resolve(import.meta.dirname, '..');
  const modules = new Map();
  const sha = (code) => createHash('sha256').update(code).digest('hex');
  return {
    name: 'desktop-inputs',
    apply: 'build',
    enforce: 'pre',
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
      writeFileSync(path.join(dir, 'desktop-web-inputs.json'), JSON.stringify(chunks));
    },
  };
}

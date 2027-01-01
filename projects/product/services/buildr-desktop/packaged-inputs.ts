import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// The original Resources directory no longer exists once the app is staged.
// Read the same app that ditto and hdiutil will package.
export function stageMacVolume(bundle: string, volume: string, service: string, shell: Set<string>) {
  const app = path.join(volume, 'Buildr.app');
  fs.renameSync(bundle, app);
  return { app, inputs: packagedInputs(path.join(app, 'Contents/Resources/product'), service, shell) };
}

// Private build provenance, not a source inventory published to the user.
export function packagedInputs(product: string, service: string, shell: Set<string>) {
  const inputs: Record<string, string> = {};
  const hash = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const add = (name: string, file: string) => {
    inputs[`projects/product/services/${name}`] = hash(file);
  };
  for (const folder of ['src', 'resources', 'bin']) {
    const root = path.join(product, folder);
    for (const file of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const actual = path.join(file.parentPath, file.name);
      add(`buildr/${path.relative(product, actual)}`, actual);
    }
  }
  for (const file of shell) {
    const relative = path.relative(import.meta.dirname, path.resolve(file));
    if (!relative.startsWith('../') && !relative.includes('node_modules/')) add(`buildr-desktop/${relative}`, file);
  }
  const inventory = path.join(service, 'build/desktop-web-inputs.json');
  if (fs.existsSync(inventory)) {
    const record = JSON.parse(fs.readFileSync(inventory, 'utf8'));
    const chunks = Array.isArray(record) ? record : record.chunks;
    let verified = 0;
    for (const { name, sha256, modules } of chunks) {
      if (!/^assets\/[\w.-]+\.js$/.test(name)) continue;
      const actual = path.join(product, 'web-dist', name);
      if (!fs.existsSync(actual) || hash(actual) !== sha256) continue;
      verified++;
      for (const [file, digest] of Object.entries<string>(modules))
        if (file.startsWith('src/') && !file.includes('..'))
          inputs[`projects/product/services/buildr-web/${file}`] = digest;
    }
    // A partial or stale output inventory cannot prove which tools built the application.
    if (verified && verified === chunks.length) {
      const build = record.build ?? {};
      for (const [file, digest] of Object.entries<string>(build)) {
        if (file !== 'vite.config.ts' && !/^tools\/[\w-]+\.(?:mjs|d\.mts)$/.test(file)) continue;
        if (file.endsWith('.d.mts') && !Object.hasOwn(build, file.slice(0, -6) + '.mjs')) continue;
        inputs[`projects/product/services/buildr-web/${file}`] = digest;
      }
    }
  }
  return Object.fromEntries(Object.entries(inputs).sort(([a], [b]) => a.localeCompare(b, 'en')));
}

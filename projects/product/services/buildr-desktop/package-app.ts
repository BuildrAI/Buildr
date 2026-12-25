import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync as run } from 'node:child_process';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const root = import.meta.dirname;
const service = path.resolve(root, '../buildr');
const output = path.resolve(root, '.dev');
const dest = path.join(output, 'Buildr.app');
if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.versions.node !== '24.21.0')
  throw Error('需要 Apple Silicon macOS 和 Node 24.21.0');
if (fs.existsSync(dest)) throw Error('请先移走旧的候选应用');
fs.mkdirSync(output, { recursive: true });
const stage = fs.mkdtempSync(path.join(output, 'candidate-'));
try {
  const bundle = path.join(stage, 'Buildr.app');
  const assets = path.join(bundle, 'Contents/Resources');
  const app = path.join(assets, 'app');
  const info = path.join(bundle, 'Contents/Info.plist');
  const product = path.join(assets, 'product');
  const id = 'ai.buildr.desktop.candidate';
  const modulePath = path.join(service, 'src/modules/installation/infrastructure/installation-origin.ts');
  const { createInstallationOrigin, BUILDR_PROTOCOL_IDENTITY } = await import(modulePath);
  run('ditto', [path.resolve(createRequire(import.meta.url)('electron'), '../../..'), bundle]);
  const archive = run('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', stage], {
    cwd: service,
    encoding: 'utf8',
  }).trim();
  const file = path.join(stage, archive);
  run('tar', ['-xf', file, '-C', stage]);
  fs.renameSync(path.join(stage, 'package'), product);
  for (const item of [
    'web-dist/index.html',
    'node_modules/@buildr-ai/buildr-harness/package.json',
    'bin/buildr.mjs',
  ])
    fs.accessSync(path.join(product, item));
  const metadata = JSON.parse(fs.readFileSync(path.join(product, 'package.json'), 'utf8'));
  const receipt = createInstallationOrigin({
    channel: 'desktop',
    runtimeRole: 'desktop',
    package: metadata.name,
    version: metadata.version,
    protocolIdentity: BUILDR_PROTOCOL_IDENTITY,
    installUnit: id,
    applicationPayloadDigest: 'sha256-' + createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  });
  fs.writeFileSync(path.join(product, 'installation-origin.json'), JSON.stringify(receipt));
  const node = path.join(assets, 'node');
  fs.copyFileSync(process.execPath, node);
  const npmRoot = path.join(root, 'node_modules/npm');
  const npmDest = path.join(assets, 'node_modules/npm');
  const npmVersion = '11.19.0';
  if (JSON.parse(fs.readFileSync(path.join(npmRoot, 'package.json'), 'utf8')).version !== npmVersion)
    throw Error(`构建需要 Node 配套的 npm ${npmVersion}`);
  fs.cpSync(npmRoot, npmDest, {
    recursive: true,
    filter(file) {
      if (path.basename(file) === '.bin') return false;
      if (fs.lstatSync(file).isSymbolicLink() || ['.npmrc', '.env', '.git'].includes(path.basename(file)))
        throw Error(`npm 目录包含非分发文件：${path.relative(npmRoot, file)}`);
      return true;
    },
  });
  buildSync({
    entryPoints: [path.join(root, 'npm-progress.ts')],
    outfile: path.join(assets, 'npm-progress.cjs'),
    platform: 'node',
    bundle: true,
    footer: { js: 'module.exports.observeDownloads();' },
  });
  buildSync({
    entryPoints: [path.join(root, 'npm-mirror.ts')],
    outfile: path.join(assets, 'npm-mirror.cjs'),
    platform: 'node',
    bundle: true,
    footer: {
      js: 'module.exports.install().catch(()=>{console.error("Buildr npm installer failed"); process.exitCode=1;});',
    },
  });
  const npmCli = path.join(npmDest, 'bin/npm-cli.js');
  if (
    run(node, [npmCli, '--version'], { cwd: stage, env: { HOME: stage, PATH: '' }, encoding: 'utf8' }).trim() !==
    npmVersion
  )
    throw Error('包内 npm 验证失败');
  fs.copyFileSync(
    path.join(product, 'resources/installation/launcher/Buildr.icns'),
    path.join(assets, 'electron.icns'),
  );
  for (const [key, value] of Object.entries({
    CFBundleName: 'Buildr',
    CFBundleDisplayName: 'Buildr',
    CFBundleIdentifier: id,
    CFBundleExecutable: 'Buildr',
    CFBundleShortVersionString: metadata.version,
  }))
    run('plutil', ['-replace', key, '-string', value, info]);
  run('plutil', ['-remove', 'ElectronAsarIntegrity', info]);
  fs.renameSync(path.join(bundle, 'Contents/MacOS/Electron'), path.join(bundle, 'Contents/MacOS/Buildr'));
  fs.unlinkSync(path.join(assets, 'default_app.asar'));
  fs.mkdirSync(app);
  fs.writeFileSync(
    path.join(app, 'package.json'),
    JSON.stringify({
      name: 'buildr-candidate',
      productName: 'Buildr',
      main: 'index.cjs',
      version: metadata.version,
    }),
  );
  buildSync({
    entryPoints: [path.join(root, 'standalone.ts')],
    outfile: path.join(app, 'index.cjs'),
    platform: 'node',
    bundle: true,
    external: ['electron'],
    define: { DESKTOP_ID: JSON.stringify(receipt.ownershipIdentity) },
  });
  buildSync({
    entryPoints: [path.join(root, 'browser-child.ts')],
    outfile: path.join(app, 'browser.cjs'),
    platform: 'node',
    bundle: true,
  });
  run('codesign', ['--force', '--deep', '--sign', '-', bundle]);
  run('codesign', ['--verify', '--deep', '--strict', bundle]);
  fs.renameSync(bundle, dest);
  console.log(dest);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}

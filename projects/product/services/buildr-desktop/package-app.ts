import { packagedInputs, stageMacVolume } from './packaged-inputs.ts';
import { prepareWindows, setupWindows } from './windows-package.ts';
import { distribution } from './distribution.ts';
import { verifyMacBundle } from './macos.ts';
import { macOptions, macRuntime, nodeVersion } from './macos-runtime.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPublicKey } from 'node:crypto';
import { execFileSync as run } from 'node:child_process';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const root = import.meta.dirname;
const service = path.resolve(root, '../buildr');
const output = path.resolve(root, '.dev');
const windows = process.argv.length === 3 && process.argv[2] === '--windows';
const { arch, dmg } = windows ? { arch: 'x64' as const, dmg: true } : macOptions(process.argv.slice(2));
const version = createRequire(import.meta.url)('./package.json').version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('桌面版本须为 x.y.z');
const files = distribution(version, windows ? 'windows-x64' : arch);
const publicPath = process.env.BUILDR_DESKTOP_PUBLIC_KEY;
if (dmg && !publicPath) throw Error('请先指定 BUILDR_DESKTOP_PUBLIC_KEY（Ed25519 公钥文件）');
const key = publicPath ? createPublicKey(fs.readFileSync(publicPath)) : null;
if (key && key.asymmetricKeyType !== 'ed25519') throw Error('需要 Ed25519 公钥');
const publicKey = key?.export({ type: 'spki', format: 'pem' });
const dest = path.join(output, dmg ? files.directory : files.app);
if (process.platform !== 'darwin' || process.versions.node !== nodeVersion)
  throw Error(`需要 macOS 和 Node ${nodeVersion}`);
if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw Error(`请先移走旧候选：${dest}`);
fs.mkdirSync(path.dirname(dest), { recursive: true });
const git = (...args: string[]) => run('git', args, { cwd: root, encoding: 'utf8' }).trim();
const commit =
  dmg && !git('status', '--porcelain', '--untracked-files=normal') ? git('rev-parse', 'HEAD') : null;
const stage = fs.mkdtempSync(path.join(output, 'candidate-'));
try {
  const bundle = path.join(stage, windows ? 'Buildr' : 'Buildr.app');
  const assets = path.join(bundle, windows ? 'resources' : 'Contents/Resources');
  const app = path.join(assets, 'app');
  const info = path.join(bundle, 'Contents/Info.plist');
  const product = path.join(assets, 'product');
  const id = 'ai.buildr.desktop.candidate';
  const modulePath = path.join(service, 'src/modules/installation/infrastructure/installation-origin.ts');
  const { createInstallationOrigin, BUILDR_PROTOCOL_IDENTITY } = await import(modulePath);
  const runtime = windows
    ? { dist: bundle, node: path.join(assets, 'node.exe') }
    : await macRuntime(stage, arch);
  if (windows) prepareWindows(stage, bundle, createRequire(import.meta.url)('electron/package.json').version);
  else run('ditto', [path.join(runtime.dist, 'Electron.app'), bundle]);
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
  if (!windows) fs.copyFileSync(runtime.node, node);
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
  const shell = new Set([import.meta.filename, path.join(root, 'packaged-inputs.ts'), path.join(root, 'file-preload.cjs')]);
  function bundleShell(options: Parameters<typeof buildSync>[0]) {
    const result = buildSync({ ...options, metafile: true });
    for (const output of Object.values(result.metafile!.outputs)) {
      for (const [file, input] of Object.entries(output.inputs)) if (input.bytesInOutput > 0) shell.add(file);
    }
  }
  bundleShell({
    entryPoints: [path.join(root, 'npm-progress.ts')],
    outfile: path.join(assets, 'npm-progress.cjs'),
    platform: 'node',
    bundle: true,
    footer: { js: 'module.exports.observeDownloads();' },
  });
  bundleShell({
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
    // Cross builds check the same npm JS with the matching host Node, not Rosetta.
    run(!windows && arch === process.arch ? node : process.execPath, [npmCli, '--version'], {
      cwd: stage,
      env: { HOME: stage, PATH: '' },
      encoding: 'utf8',
    }).trim() !== npmVersion
  )
    throw Error('包内 npm 验证失败');
  if (!windows) {
    fs.copyFileSync(
      path.join(product, 'resources/installation/launcher/Buildr.icns'),
      path.join(assets, 'electron.icns'),
    );
    for (const [key, value] of Object.entries({
      CFBundleName: 'Buildr',
      CFBundleDisplayName: 'Buildr',
      CFBundleIdentifier: id,
      CFBundleExecutable: 'Buildr',
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      LSMinimumSystemVersion: '13.5', // Node 24's macOS deployment target
    }))
      run('plutil', ['-replace', key, '-string', value, info]);
    run('plutil', ['-remove', 'ElectronAsarIntegrity', info]);
    fs.renameSync(path.join(bundle, 'Contents/MacOS/Electron'), path.join(bundle, 'Contents/MacOS/Buildr'));
  }
  fs.unlinkSync(path.join(assets, 'default_app.asar'));
  fs.mkdirSync(app);
  fs.writeFileSync(
    path.join(app, 'package.json'),
    JSON.stringify({
      name: 'buildr-candidate',
      productName: 'Buildr',
      main: 'index.cjs',
      version,
    }),
  );
  fs.copyFileSync(path.join(root, 'file-preload.cjs'), path.join(app, 'file-preload.cjs'));
  bundleShell({
    entryPoints: [path.join(root, 'standalone.ts')],
    outfile: path.join(app, 'index.cjs'),
    platform: 'node',
    bundle: true,
    external: ['electron'],
    define: { DESKTOP_ID: JSON.stringify(receipt.ownershipIdentity) },
  });
  bundleShell({
    entryPoints: [path.join(root, 'browser-child.ts')],
    outfile: path.join(app, 'browser.cjs'),
    platform: 'node',
    bundle: true,
  });
  const licenses = path.join(assets, 'Licenses');
  fs.mkdirSync(licenses);
  const { dist } = runtime;
  for (const [from, name] of [
    [windows ? path.join(stage, 'LICENSE') : path.resolve(runtime.node, '../../LICENSE'), 'Node.txt'],
    [path.join(dist, 'LICENSE'), 'Electron.txt'],
    [path.join(dist, 'LICENSES.chromium.html'), 'Chromium.html'],
    [path.join(npmRoot, 'LICENSE'), 'npm.txt'],
    [path.resolve(root, '../../../../LICENSE'), 'Buildr.txt'],
  ])
    fs.copyFileSync(from, path.join(licenses, name));
  for (const entry of fs.readdirSync(assets, { recursive: true, encoding: 'utf8' })) {
    if (
      /^(?:\.npmrc|\.git|\.env(?:\..+)?|instance\.json|desktop\.log|id_rsa|.*\.(?:p12|key))$/.test(
        path.basename(entry),
      )
    )
      throw Error('非分发文件：' + entry);
  }
  if (windows) {
    fs.writeFileSync(path.join(assets, 'update-public.pem'), publicKey!);
    const release = path.join(stage, 'release');
    fs.mkdirSync(release);
    const sha256 = setupWindows(bundle, path.join(release, files.dmg), version);
    fs.writeFileSync(path.join(release, files.sums), sha256 + '  ' + files.dmg + '\n');
    const clean =
      commit &&
      commit === git('rev-parse', 'HEAD') &&
      !git('status', '--porcelain', '--untracked-files=normal');
    fs.writeFileSync(
      path.join(release, 'source.json'),
      JSON.stringify({
        commit: clean ? commit : null,
        inputs: clean ? packagedInputs(product, service, shell) : undefined,
        platform: files.platform,
        applicationPayloadDigest: receipt.applicationPayloadDigest,
        publicKey,
        zipSha256: sha256,
        version,
        sha256,
      }),
    );
    fs.renameSync(release, dest);
  } else {
    if (publicKey) {
      fs.writeFileSync(path.join(assets, 'update-public.pem'), publicKey);
      const helper = path.join(assets, 'install-update');
      run('/usr/bin/clang', [
        '-fobjc-arc',
        '-arch',
        arch === 'x64' ? 'x86_64' : 'arm64',
        '-mmacosx-version-min=13.5',
        '-framework',
        'AppKit',
        path.join(root, 'install.m'),
        '-o',
        helper,
      ]);
      run('codesign', ['--force', '--sign', '-', helper]);
    }
    verifyMacBundle(bundle, arch, Boolean(publicKey));
    run('codesign', ['--force', '--deep', '--sign', '-', bundle]);
    run('codesign', ['--verify', '--deep', '--strict', bundle]);
    if (dmg) {
      const volume = path.join(stage, 'volume');
      const release = path.join(stage, 'release');
      fs.mkdirSync(volume);
      fs.mkdirSync(release);
      const staged = stageMacVolume(bundle, volume, service, shell);
      const zip = path.join(release, files.zip);
      run('/usr/bin/ditto', ['-c', '-k', '--keepParent', staged.app, zip]);
      const zipSha256 = run('shasum', ['-a', '256', zip], { encoding: 'utf8' }).split(' ')[0];
      fs.symlinkSync('/Applications', path.join(volume, 'Applications'));
      const name = files.dmg;
      const image = path.join(release, name);
      run('hdiutil', [
        'create',
        '-volname',
        'Buildr Installer',
        '-srcfolder',
        volume,
        '-fs',
        'HFS+',
        '-format',
        'UDZO',
        image,
      ]);
      run('hdiutil', ['verify', image]);
      const digest = run('shasum', ['-a', '256', name], { cwd: release, encoding: 'utf8' });
      fs.writeFileSync(path.join(release, files.sums), digest);
      const clean =
        commit &&
        commit === git('rev-parse', 'HEAD') &&
        !git('status', '--porcelain', '--untracked-files=normal');
      fs.writeFileSync(
        path.join(release, 'source.json'),
        JSON.stringify({
          commit: clean ? commit : null,
          inputs: clean ? staged.inputs : undefined,
          platform: files.platform,
          applicationPayloadDigest: receipt.applicationPayloadDigest,
          publicKey,
          zipSha256,
          version,
          sha256: digest.split(' ')[0],
        }),
      );
      fs.renameSync(release, dest);
    } else fs.renameSync(bundle, dest);
  }
  console.log(dest);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}

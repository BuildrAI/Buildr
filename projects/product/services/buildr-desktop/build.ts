import {createHash} from 'node:crypto';
import {buildSync} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const root = import.meta.dirname;
const requirePackage = createRequire(import.meta.url);
const name = requirePackage('./package.json').productName;
const output = path.join(root, '.dev');
const entry = path.join(output, 'desktop.cjs');
fs.mkdirSync(output, {recursive: true});
const result = buildSync({
  absWorkingDir: root, metafile: true, entryPoints: [path.join(root, 'main.ts')], bundle: true, platform: 'node',
  format: 'cjs', external: ['electron'], write: false, target: 'node24',
});
const electron = requirePackage('electron/package.json').version;
const scripts = ['file-preload.cjs', 'dev-edits.cjs'];
const preload = scripts.map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
const bundle = result.outputFiles[0].contents;
// Embed the identity: an old process must never report the newly replaced file as loaded.
const buildId = createHash('sha256').update(bundle).update(preload).update(fs.readFileSync(import.meta.filename))
  .update(JSON.stringify([root, process.execPath, electron, name])).digest('hex');
const inputs = [...Object.keys(result.metafile.inputs), ...scripts];
const temp = entry + '.' + process.pid;
fs.writeFileSync(temp + '.preload', preload);
fs.renameSync(temp + '.preload', path.join(output, 'file-preload.cjs'));
fs.writeFileSync(temp, `const BUILDR_SHELL_ID = "${buildId}";\n`);
fs.appendFileSync(temp, bundle);
fs.writeFileSync(temp + '.json', JSON.stringify({buildId, inputs}));
fs.renameSync(temp + '.json', path.join(output, 'inputs.json'));
fs.renameSync(temp, entry);
if (process.argv.includes('--compile')) process.exit(0);

if (process.platform !== 'darwin') throw new Error('Dev.app 目前只支持 macOS');
const install = process.argv[2] === '--stage';
const destination = path.join(install ? process.argv[3] : output, name + '.app');
const canonical = path.dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: root, encoding: 'utf8'}).trim());
const config = {root, node: process.execPath, canonical, electron};
const manifest = JSON.stringify(install ? {...config, buildId} : config);
const resources = 'Contents/Resources';
if (install && fs.existsSync(destination)) throw Error('安装暂存路径已被占用');
if (!fs.existsSync(destination)) {
  const stage = fs.mkdtempSync(path.join(path.dirname(destination), 'stage-'));
  const bundle = path.join(stage, name + '.app');
  try {
    execFileSync('ditto', [path.resolve(requirePackage('electron'), '../../..'), bundle]);
    const info = path.join(bundle, 'Contents/Info.plist');
    const assets = path.join(bundle, resources);
    for (const [key, value] of Object.entries({
      CFBundleName: name, CFBundleDisplayName: name, CFBundleExecutable: name,
      CFBundleIdentifier: 'ai.buildr.desktop.dev',
    })) execFileSync('plutil', ['-replace', key, '-string', value, info]);
    execFileSync('plutil', ['-remove', 'ElectronAsarIntegrity', info]);
    fs.renameSync(path.join(bundle, 'Contents/MacOS/Electron'), path.join(bundle, 'Contents/MacOS', name));
    fs.copyFileSync(path.resolve(root, '../buildr/resources/installation/launcher/Buildr.icns'), path.join(assets, 'electron.icns'));
    fs.unlinkSync(path.join(assets, 'default_app.asar'));
    const app = path.join(assets, 'app');
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({name: 'buildr-desktop-dev', productName: name, main: 'index.cjs', version: '0.0.1'}));
    fs.writeFileSync(path.join(app, 'dev.json'), manifest);
    fs.writeFileSync(path.join(app, 'index.cjs'), 'require(' + JSON.stringify(entry) + ')');
    if (install) {
      const identity = JSON.parse(fs.readFileSync(0, 'utf8'));
      if (identity.channel !== 'development' || identity.sourceRoot !== path.resolve(root, '../buildr') ||
          identity.developmentRuntime?.executable !== process.execPath) throw Error('开发来源不匹配');
      fs.writeFileSync(path.join(assets, 'launcher-identity.json'), JSON.stringify(identity));
    }
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle]);
    execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
    fs.renameSync(bundle, destination);
  } finally {
    fs.rmSync(stage, {recursive: true});
  }
} else if (fs.readFileSync(path.join(destination, resources, 'app/dev.json'), 'utf8') !== manifest) {
  throw new Error('开发路径或运行时已变更，请先移走旧的 .dev 应用再重新构建');
}
console.log(destination);
if (process.argv.includes('--open')) execFileSync('open', [destination]);

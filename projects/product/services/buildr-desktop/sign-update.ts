import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey, sign, createHash } from 'node:crypto';
import { manifest, authenticate } from './feed.ts';
import { distribution } from './distribution.ts';
import { macOptions } from './macos-runtime.ts';
const { arch, dmg } =
  process.argv.length === 3 && process.argv[2] === '--windows'
    ? { arch: 'windows-x64' as const, dmg: false }
    : macOptions(process.argv.slice(2));
if (dmg) throw Error('用法：node sign-update.ts [--arch=arm64|x64]');
const version = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'package.json'), 'utf8')).version;
const files = distribution(version, arch);
const dir = path.join(import.meta.dirname, '.dev', files.directory);
const receipt = JSON.parse(fs.readFileSync(path.join(dir, 'source.json'), 'utf8'));
if (receipt.platform !== files.platform && !(arch === 'arm64' && receipt.platform === undefined))
  throw Error('制包记录与目标架构不一致');
const file = path.join(dir, files.zip);
const hash = createHash('sha256');
for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
const item = manifest(version, hash.digest('hex'), fs.statSync(file).size, arch);
if (item.sha256 !== receipt.zipSha256 || version !== receipt.version) throw Error('更新文件与制包记录不一致');
const key = createPrivateKey(fs.readFileSync(0));
const signature = sign(null, Buffer.from(JSON.stringify(item)), key).toString('base64');
const text = JSON.stringify({ ...item, signature });
authenticate(text, version, receipt.publicKey, arch);
fs.writeFileSync(path.join(dir, files.manifest), text, { flag: 'wx' });

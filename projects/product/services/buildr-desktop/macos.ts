import fs from 'node:fs';
import path from 'node:path';

export type MacArch = 'arm64' | 'x64';

export function macArch(value: string = process.arch): MacArch {
  if (value === 'arm64' || value === 'x64') return value;
  throw Error(`不支持的 macOS 架构：${value}（需要 arm64 或 x64）`);
}

// Installed arm64 clients and the release checker use the original, unsuffixed names.
export const macTagPrefix = (arch: MacArch) => (arch === 'arm64' ? 'desktop-v' : 'desktop-x64-v');

export function macFiles(version: string, arch: MacArch) {
  const suffix = arch === 'arm64' ? '' : '-x64';
  const stem = `Buildr-${version}-${arch}`;
  return {
    platform: `darwin-${arch}`,
    tag: macTagPrefix(arch) + version,
    app: arch === 'arm64' ? 'Buildr.app' : 'x64/Buildr.app',
    directory: `desktop-${version}${suffix}`,
    dmg: `${stem}.dmg`,
    zip: `${stem}.zip`,
    manifest: `desktop-update${suffix}.json`,
    sums: `SHA256SUMS${suffix}`,
  };
}

// Both distributions contain thin 64-bit Mach-O binaries. Check the actual CPU type
// before shutdown, without requiring Xcode's lipo on an end user's Mac.
export function verifyMacBundle(bundle: string, arch: MacArch, withUpdater: boolean) {
  const contents = path.join(bundle, 'Contents');
  const files = [
    'MacOS/Buildr',
    'Resources/node',
    'Frameworks/Electron Framework.framework/Electron Framework',
    ...(withUpdater ? ['Resources/install-update'] : []),
  ];
  const frameworks = path.join(contents, 'Frameworks');
  for (const entry of fs.readdirSync(frameworks, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (
      path.basename(entry.parentPath) === 'MacOS' ||
      entry.name.endsWith('.dylib') ||
      fs.statSync(file).mode & 0o111
    )
      files.push(path.relative(contents, file));
  }
  const header = Buffer.alloc(8);
  const cpu = arch === 'x64' ? 0x01000007 : 0x0100000c;
  for (const file of files) {
    const fd = fs.openSync(path.join(contents, file), 'r');
    try {
      if (
        fs.readSync(fd, header) !== header.length ||
        header.readUInt32LE(0) !== 0xfeedfacf ||
        header.readUInt32LE(4) !== cpu
      )
        throw Error(`应用架构不匹配（需要 ${arch}）：${file}`);
    } finally {
      fs.closeSync(fd);
    }
  }
}

import { macFiles, type MacArch } from './macos.ts';
export type DesktopArch = MacArch | 'windows-x64';
export function distribution(version: string, arch: DesktopArch) {
  if (arch !== 'windows-x64') return macFiles(version, arch);
  const setup = `Buildr-${version}-windows-x64-Setup.exe`;
  return {
    platform: 'win32-x64',
    tag: `desktop-v${version}`,
    directory: `desktop-${version}-windows-x64`,
    app: 'Buildr.exe',
    dmg: setup,
    zip: setup,
    manifest: 'desktop-update-windows-x64.json',
    sums: 'SHA256SUMS-windows-x64',
  };
}

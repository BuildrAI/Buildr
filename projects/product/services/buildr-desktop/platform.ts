import path from 'node:path';

export function desktopPaths(
  resources: string,
  user: string,
  env: NodeJS.ProcessEnv,
  platform = process.platform,
) {
  const windows = platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  const base = windows
    ? env.LOCALAPPDATA || p.join(user, 'AppData', 'Local')
    : p.join(user, 'Library', 'Application Support');
  if (!p.isAbsolute(base)) throw Error('无法确定桌面数据目录');
  return {
    home: p.join(base, 'Buildr Desktop Candidate'),
    data: p.join(base, 'Buildr Candidate'),
    node: p.join(resources, windows ? 'node.exe' : 'node'),
  };
}

// Never forward the parent Electron environment or account credentials wholesale.
export function windowsEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const selected: NodeJS.ProcessEnv = {};
  for (const name of [
    'SystemRoot',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'USERNAME',
    'TEMP',
    'TMP',
    'HOMEDRIVE',
    'HOMEPATH',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
  ]) {
    if (env[name]) selected[name] = env[name];
  }
  selected.HOME = env.USERPROFILE;
  selected.PATH = env.PATH || env.Path || '';
  return selected;
}

/** macOS keeps native controls centered in the 44px product bar. */
export function titleBarOptions(platform = process.platform) {
  return platform === 'darwin'
    ? {titleBarStyle: 'hidden' as const, trafficLightPosition: {x: 14, y: 15}}
    : {};
}

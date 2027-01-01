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

/** Only the backend (not the browser helper) needs provider networking. */
export function backendNetworkEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const key of ['SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS']) {
    const file = env[key];
    // The child has a different working directory. Never resolve a relative trust file there.
    if (file && path.isAbsolute(file)) result[key] = file;
  }
  function proxy(value?: string) {
    if (!value) return;
    const url = URL.parse(value);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.pathname !== '/') return;
    // Invalid userinfo would throw before Node can start the backend.
    try { decodeURIComponent(url.username); decodeURIComponent(url.password); } catch { return; }
    return value;
  }
  const all = env.all_proxy || env.ALL_PROXY;
  const http = proxy(env.http_proxy || env.HTTP_PROXY || all);
  const https = proxy(env.https_proxy || env.HTTPS_PROXY || all);
  if (http) result.HTTP_PROXY = result.http_proxy = http;
  if (https) result.HTTPS_PROXY = result.https_proxy = https;
  if (all) result.ALL_PROXY = result.all_proxy = all;
  if (http || https || all || env.no_proxy || env.NO_PROXY) {
    result.NO_PROXY = result.no_proxy = [env.no_proxy || env.NO_PROXY, 'localhost', '127.0.0.1', '::1', '[::1]'].filter(Boolean).join(',');
  }
  // Node fetch does not use HTTP(S)_PROXY by default. Keep an explicit opt-out.
  if ((http || https) && env.NODE_USE_ENV_PROXY !== '0') result.NODE_USE_ENV_PROXY = '1';
  return result;
}

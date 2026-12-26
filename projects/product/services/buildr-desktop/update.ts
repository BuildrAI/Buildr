import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { verify, type Target } from './runtime.ts';
import { windowsEnvironment } from './platform.ts';
import type { Backend } from './local-page.ts';

export async function requestExit(target: Target, current: Backend, request = fetch) {
  const state = await verify(target, request);
  if (
    !state.backend ||
    state.backend.origin !== current.origin ||
    state.backend.token !== current.token ||
    !state.idle
  )
    throw Error('后台忙碌或连接已变化');
  await state.quitForUpdate!();
  return state.pid;
}
export async function prepareUpdate(target: Target, current: Backend) {
  const pid = await requestExit(target, current);
  const record = path.join(target.data, 'instance.json');
  for (let i = 0; i < 100; i++) {
    await delay(150);
    try {
      process.kill(pid, 0);
      continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
    if (fs.existsSync(record)) break;
    // The HTTP host only disconnects. Let Harness check all retained generations again.
    await promisify(execFile)(
      path.resolve(target.source, process.platform === 'win32' ? '../node.exe' : '../node'),
      [
        '--input-type=module',
        '-e',
        `import {stopAgentProcess} from '@buildr-ai/buildr-harness'; await stopAgentProcess({dataRoot:process.argv[1],profileId:'desktop',mode:'if-idle'})`,
        target.data,
      ],
      {
        cwd: target.source,
        windowsHide: true,
        env:
          process.platform === 'win32'
            ? windowsEnvironment(process.env)
            : { HOME: process.env.HOME, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        timeout: 45000,
      },
    );
    if (!fs.existsSync(record)) return;
    break;
  }
  throw Error('后台退出未确认');
}

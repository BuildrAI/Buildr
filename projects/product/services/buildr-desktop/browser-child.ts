import { serveBrowser } from './browser-host.ts';
import type { Backend } from './local-page.ts';
import path from 'node:path';
let backend: Backend | undefined;
process.once('disconnect', () => process.exit());
const host = serveBrowser(path.resolve(__dirname, '../product'), () => backend);
process.on('message', async (msg: { backend: Backend; open: boolean }) => {
  backend = msg.backend;
  if (msg.open) process.send?.((await host).invite());
});

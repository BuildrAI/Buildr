import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { apiGenerations } from '../../tools/development/api-generations.ts';

test(
  'API handoff drains ordinary requests, preserves the owner on failure and never replays writes',
  { timeout: 20000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-api-swap-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const a = 'a'.repeat(64),
      b = 'b'.repeat(64),
      broken = 'c'.repeat(64);
    for (const id of [a, b, broken]) {
      const folder = path.join(root, 'build/dev-live', id);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'loader.mjs'), id === broken ? 'process.exit(1)' : '');
    }
    const tools = path.join(root, 'tools/development');
    fs.mkdirSync(tools, { recursive: true });
    fs.writeFileSync(
      path.join(tools, 'api-child.ts'),
      `
 import http from 'node:http';import fs from 'node:fs';
 const id=process.env.BUILDR_DEV_SNAPSHOT_ID;
 process.once('message',({gate})=>{
 const server=http.createServer((req,res)=>{
 if(req.headers['x-buildr-gate']!==gate)return res.writeHead(403).end();
 if(req.method==='POST'){
 fs.appendFileSync(import.meta.dirname+'/log',id);res.write('start:');setTimeout(()=>res.end(id),500);
 }else res.end(id);
 });
 server.listen(0,'127.0.0.1',()=>process.send({id,url:'http://127.0.0.1:'+server.address().port}));
 process.once('disconnect',()=>server.close());});`,
    );
    const owner = await apiGenerations({ productIdentity: {}, webProfile: {}, sessionToken: 'fixture' }, root, a);
    const server = http.createServer((req, res) => owner.forward(req, res, origin));
    t.after(() => {
      server.close();
      owner.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const origin = 'http://127.0.0.1:' + address.port;
    const slow = await fetch(origin + '/api/test', { method: 'POST', headers: { origin } });
    await owner.replace(b);
    assert.equal(await slow.text(), 'start:' + a);
    assert.equal(await (await fetch(origin + '/api/test')).text(), b);
    await assert.rejects(owner.replace(broken));
    assert.equal(await (await fetch(origin + '/api/test')).text(), b);
    assert.equal(fs.readFileSync(tools + '/log', 'utf8'), a);
  },
);

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {browserFile, checkedAddress} from '../browser-file.ts';

test('only local browser file URLs pass before filesystem access', () => {
  for (const input of [undefined, {}, 'file://host/shared/a.html','file:////host/a.htm','file:/tmp/a.htm',
    'file:///tmp/a.exe#b.html','file:///tmp/a.svg','file:///tmp/a.html?x','https://example.org/a.html',
    'file:///tmp/a%00.html','file:///tmp/a%2f.html','file:///tmp/a%5C.html','file:///tmp/a%zz.html',
    'file:///tmp/a%0a.html','file:///tmp/%E2%80%AE.html','javascript:alert(1)']) {
    assert.equal(browserFile(input),null,String(input));
  }
});

test('desktop rejects images even if a caller bypasses the chat viewer',()=>{
  for(const ext of ['PNG','jpg','JPEG','gif','webp','avif','bmp','ico']){
    assert.equal(browserFile(`file:///C:/tmp/preview.${ext}#desktop.html`),null);
  }
});

test('browser handoff preserves encoded names and fragments, refuses missing files, links and directories',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'browser-file-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const name of ['临时 #1%.html','preview.HTM']){
    const file=path.join(root,name);
    const url=pathToFileURL(file);
    url.hash='section';
    const target=browserFile(url.href.replace('file:///','file://localhost/'))!;
    assert.equal(target.file,file);
    await assert.rejects(checkedAddress(target));
    await writeFile(file,'test');
    const opened=new URL(await checkedAddress(target));
    assert.equal(path.basename(fileURLToPath(opened)),name);
    assert.equal(opened.hash,'#section');
  }
  const dir=path.join(root,'directory.html');
  await mkdir(dir);
  await assert.rejects(checkedAddress(browserFile(pathToFileURL(dir).href)!));
  if(process.platform!=='win32'){
    const link=path.join(root,'link.html');
    await symlink(path.join(root,'preview.HTM'),link);
    await assert.rejects(checkedAddress(browserFile(pathToFileURL(link).href)!));
  }
});

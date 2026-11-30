import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateSync } from 'node:zlib';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { createCodeApplication } from '../../src/modules/code/application/code-application.ts';
import { createCodeHttpContribution } from '../../src/modules/code/interfaces/http/code-http.ts';
import { createCodeCliContributions } from '../../src/modules/code/interfaces/cli/code-cli.ts';
import { CODE_HTTP_SCHEMAS, CODE_HTTP_VALIDATORS } from '../../src/modules/code/interfaces/http/code-http-contracts.ts';
import { gitCheckoutReadId } from '../../src/infrastructure/git/checkout-read-identity.ts';
import { registerGitWorktreeProvider } from '../../src/modules/task/infrastructure/git-worktree-provider.ts';
import { CODE_LIMITS } from '../../src/modules/code/infrastructure/code-file-reader.ts';
import { readSourceControlTaskAssociations } from '../../src/modules/code/infrastructure/code-worktree-catalog.ts';

function configureFixtureGit(root: string, git: (...args: string[]) => unknown) {
  const redirected = ['GIT_CONFIG', 'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE'].some(key => Object.hasOwn(process.env, key));
  const directory = path.join(root, '.git'), file = path.join(directory, 'config');
  if (!redirected && fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() && fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    const contents = fs.readFileSync(file, 'utf8');
    const headers = contents.split(/\r?\n/).filter(line => line.trimStart().startsWith('['));
    if (headers.length && headers.every(line => {
      const section = /^\s*\[([A-Za-z][A-Za-z0-9-]*)\]\s*(?:[#;].*)?$/.exec(line);
      return section && ['core', 'extensions'].includes(section[1].toLowerCase());
    })) {
      // Only the ordinary config just created by this fixture's real Git init is appended.
      fs.appendFileSync(file, '\n[user]\n\tname = Fixture Person\n\temail = fixture@example.com\n[commit]\n\tgpgSign = false\n');
      return;
    }
  }
  git('config', 'user.name', 'Fixture Person');
  git('config', 'user.email', 'fixture@example.com');
  git('config', 'commit.gpgSign', 'false');
}

function fixture(t: test.TestContext, format = 'sha1', versionedCatalog = false) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-source-control-')), root = path.join(base, 'repository');
  fs.mkdirSync(root); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['--no-optional-locks', '-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--initial-branch=main', '--object-format=' + format); configureFixtureGit(root, git);
  const write = (relative: string, content: string) => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.writeFileSync(path.join(root, relative), content); };
  const commit = (message: string) => { git('add', '--', '.'); git('commit', '-m', message); return git('rev-parse', 'HEAD'); };
  const tasks = new Map([['task-one', { taskId: 'task-one', title: '当前明确任务' }]]);
  let evidence:{evidence:{repositories:Array<{sourceRepository:string;checkoutPath:string}>}}|null=null;
  const catalog = { repositories: [{ id: 'repo-one', code: 'repo', name: 'Fixture Repository', source: { type: 'workspace', path: root } }], services: [{ id: 's1', code: 'one', repositoryId: 'repo-one' }, { id: 's2', code: 'two', repositoryId: 'repo-one' }], projects: [{ id: 'p-id', code: 'p', serviceIds: ['s1', 's2'] }] };
  let catalogReads=0;
  const app = createCodeApplication({ assetCatalog: () => {catalogReads++;return catalog;}, assetCatalogVersion:versionedCatalog?()=>JSON.stringify(catalog):undefined, resolveSourceRoot: (_root, source) => source.path,
    readTaskScope: (_root, id) => { if (!tasks.has(id)) throw Error('missing task'); return { projects: ['p'], services: [] }; },
    readTask: (_root, id) => { const task = tasks.get(id); if (!task) throw Error('missing task'); return task; }, readGitWorktreeEvidence: () => evidence });
  const snapshot = () => ({ status: git('status', '--porcelain=v2', '-z'), head: (() => { try { return git('rev-parse', 'HEAD'); } catch { return ''; } })(), index: fs.existsSync(path.join(root, '.git/index')) ? crypto.createHash('sha256').update(fs.readFileSync(path.join(root, '.git/index'))).digest('hex') : '', refs: git('for-each-ref', '--format=%(refname) %(objectname)') });
  return { base, root, git, write, commit, app, catalog, snapshot,catalogReads:()=>catalogReads,setEvidence:(value:typeof evidence)=>{evidence=value;}, input: { repositoryId: 'repo-one' } };
}
const hasCode = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
function checkoutGit(checkout:string,...args:string[]){return execFileSync('git',['--no-optional-locks','-C',checkout,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
function checkoutSnapshot(checkout:string){return {status:checkoutGit(checkout,'status','--porcelain=v2','-z'),index:crypto.createHash('sha256').update(fs.readFileSync(checkoutGit(checkout,'rev-parse','--path-format=absolute','--git-path','index'))).digest('hex'),body:fs.readFileSync(path.join(checkout,'same.ts'),'utf8'),head:checkoutGit(checkout,'rev-parse','HEAD')};}

function pngPixel(red:number,green:number,blue:number) {
  const chunk = (type:string,data:Buffer) => {
    const body=Buffer.concat([Buffer.from(type),data]);let crc=0xffffffff;
    for(const byte of body){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    const length=Buffer.alloc(4),checksum=Buffer.alloc(4);length.writeUInt32BE(data.length);checksum.writeUInt32BE((crc^0xffffffff)>>>0);
    return Buffer.concat([length,body,checksum]);
  };
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,red,green,blue]))),chunk('IEND',Buffer.alloc(0))]);
}

test('image diffs preserve actual PNG bytes in index/worktree/untracked layers and pinned history',async t=>{
  const f=fixture(t),red=pngPixel(255,0,0),blue=pngPixel(0,0,255),green=pngPixel(0,255,0);
  const write=(file:string,bytes:Buffer)=>fs.writeFileSync(path.join(f.root,file),bytes);
  const bytes=(image:{content:string}|null|undefined)=>image&&Buffer.from(image.content.split(',')[1],'base64');
  write('image.png',red);const base=f.commit('red image');write('image.png',blue);f.git('add','--','image.png');write('image.png',green);write('new.png',green);
  const before=f.snapshot(),expectedRevision=f.app.sourceControl(f.root).repositories[0].observedRevision!;
  const staged=await f.app.diff(f.root,{...f.input,path:'image.png',area:'staged',expectedRevision}),unstaged=await f.app.diff(f.root,{...f.input,path:'image.png',area:'unstaged',expectedRevision}),untracked=await f.app.diff(f.root,{...f.input,path:'new.png',area:'untracked',expectedRevision});
  assert.deepEqual(bytes(staged.imagePreview?.before),red);assert.deepEqual(bytes(staged.imagePreview?.after),blue);assert.equal(staged.imagePreview?.before?.source.commitHash,base);assert.match(staged.imagePreview!.after!.revision,/^index:/);
  assert.deepEqual(bytes(unstaged.imagePreview?.before),blue);assert.deepEqual(bytes(unstaged.imagePreview?.after),green);assert.match(unstaged.imagePreview!.after!.revision,/^current:/);
  assert.equal(untracked.imagePreview?.before,null);assert.deepEqual(bytes(untracked.imagePreview?.after),green);
  for(const result of [staged,unstaged,untracked]){assert.equal(result.binary,true);assert.equal(result.patch,null);assert.equal(result.imagePreview?.after?.mediaType,'image/png');assert.equal(CODE_HTTP_VALIDATORS.validate(CODE_HTTP_SCHEMAS.diff.$id,result).valid,true);}
  assert.deepEqual(bytes(await f.app.sourceFile(f.root,{...f.input,path:'image.png',area:'staged',expectedRevision})),blue);assert.deepEqual(bytes(await f.app.sourceFile(f.root,{...f.input,path:'image.png',area:'unstaged',expectedRevision})),green);assert.deepEqual(f.snapshot(),before);
  f.git('commit','-m','blue image');const pinned=f.git('rev-parse','HEAD');write('image.png',green);f.commit('green image');
  const history=await f.app.diff(f.root,{...f.input,path:'image.png',area:'commit',commitHash:pinned});assert.equal(history.baseHash,base);assert.deepEqual(bytes(history.imagePreview?.before),red);assert.deepEqual(bytes(history.imagePreview?.after),blue);assert.equal(history.imagePreview?.after?.source.commitHash,pinned);
  const full=await f.app.sourceFile(f.root,{...f.input,path:'image.png',area:'commit',commitHash:pinned});assert.deepEqual(bytes(full),blue);assert.equal(full.source.commitHash,pinned);
  await assert.rejects(f.app.diff(f.root,{...f.input,path:'image.png',area:'unstaged',expectedRevision}),hasCode('code_source_changed'));
});

test('image additions, root commits, renames and deletions describe actual missing sides without Git writes',async t=>{
  const f=fixture(t),png=pngPixel(10,20,30);fs.writeFileSync(path.join(f.root,'old.png'),png);f.git('add','--','old.png');
  const added=await f.app.diff(f.root,{...f.input,path:'old.png',area:'staged'});assert.equal(added.imagePreview?.before,null);assert.equal(added.imagePreview?.after?.kind,'image');
  const root=f.commit('first image'),initial=await f.app.diff(f.root,{...f.input,path:'old.png',area:'commit',commitHash:root});assert.equal(initial.imagePreview?.before,null);
  f.git('mv','--','old.png','new.png');const rename=await f.app.diff(f.root,{...f.input,path:'new.png',area:'staged'});assert.equal(rename.file.previousPath,'old.png');assert.equal(rename.imagePreview?.before?.path,'old.png');assert.equal(rename.imagePreview?.after?.path,'new.png');assert.equal(rename.imagePreview?.before?.content,rename.imagePreview?.after?.content);
  const renamed=f.commit('rename image');fs.unlinkSync(path.join(f.root,'new.png'));let before=f.snapshot();
  const workingDelete=await f.app.diff(f.root,{...f.input,path:'new.png',area:'unstaged'});assert.equal(workingDelete.imagePreview?.after,null);assert.match(workingDelete.imagePreview!.before!.revision,/^index:/);assert.deepEqual(f.snapshot(),before);
  f.git('add','--','new.png');before=f.snapshot();const stagedDelete=await f.app.diff(f.root,{...f.input,path:'new.png',area:'staged'});assert.equal(stagedDelete.imagePreview?.after,null);assert.equal(stagedDelete.imagePreview?.before?.source.commitHash,renamed);assert.deepEqual(f.snapshot(),before);
  const removed=f.commit('delete image');before=f.snapshot();const history=await f.app.diff(f.root,{...f.input,path:'new.png',area:'commit',commitHash:removed});assert.equal(history.imagePreview?.after,null);assert.equal(history.imagePreview?.before?.source.commitHash,renamed);assert.notEqual(history.imagePreview?.before?.source.commitHash,removed);assert.deepEqual(f.snapshot(),before);
});

test('image preview limits remain 8 MiB per side and unsupported binary/text retain their existing behavior',async t=>{
  const f=fixture(t),png=pngPixel(1,2,3),limit=Buffer.alloc(CODE_LIMITS.imageBytes);png.copy(limit);fs.writeFileSync(path.join(f.root,'image.png'),limit);f.commit('large image');
  const tooLarge=Buffer.alloc(CODE_LIMITS.imageBytes+1);png.copy(tooLarge);fs.writeFileSync(path.join(f.root,'image.png'),tooLarge);
  let before=f.snapshot();const modified=await f.app.diff(f.root,{...f.input,path:'image.png',area:'unstaged'});assert.equal(modified.imagePreview?.before?.kind,'image');assert.equal(modified.imagePreview?.before?.sizeBytes,CODE_LIMITS.imageBytes);assert.equal(modified.imagePreview?.after?.kind,'unsupported');assert.equal(modified.imagePreview?.after?.content,'');assert.equal(modified.imagePreview?.after?.limitBytes,CODE_LIMITS.imageBytes);assert.match(modified.imagePreview!.after!.message,/图片超过完整读取上限/);assert.equal(modified.coverage.truncated,true);assert.deepEqual(f.snapshot(),before);
  fs.writeFileSync(path.join(f.root,'new.png'),tooLarge);const untracked=await f.app.diff(f.root,{...f.input,path:'new.png',area:'untracked'});assert.equal(untracked.imagePreview?.before,null);assert.equal(untracked.imagePreview?.after?.truncated,true);
  fs.writeFileSync(path.join(f.root,'other.bin'),Buffer.from([0,1,2]));f.write('normal.txt','text\n');before=f.snapshot();const binary=await f.app.diff(f.root,{...f.input,path:'other.bin',area:'untracked'}),text=await f.app.diff(f.root,{...f.input,path:'normal.txt',area:'untracked'});assert.equal(binary.binary,true);assert.equal(binary.imagePreview,undefined);assert.equal(text.binary,false);assert.equal(text.imagePreview,undefined);assert.match(text.patch!,/\+text/);assert.deepEqual(f.snapshot(),before);
});

test('image diffs reject external paths and changed observations instead of converting failures to missing sides',async t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.root,'image.png'),pngPixel(9,8,7));f.commit('base image');const external=path.join(f.base,'external.png');fs.writeFileSync(external,pngPixel(6,5,4));fs.unlinkSync(path.join(f.root,'image.png'));fs.symlinkSync(external,path.join(f.root,'image.png'));
  const before=f.snapshot();await assert.rejects(f.app.diff(f.root,{...f.input,path:'image.png',area:'unstaged'}),hasCode('code_path_forbidden'));assert.deepEqual(f.snapshot(),before);
  await assert.rejects(f.app.diff(f.root,{...f.input,path:'../external.png',area:'untracked'}),hasCode('code_path_forbidden'));
  fs.unlinkSync(path.join(f.root,'image.png'));fs.writeFileSync(path.join(f.root,'image.png'),pngPixel(4,5,6));const expectedRevision=f.app.sourceControl(f.root).repositories[0].observedRevision!;fs.unlinkSync(path.join(f.root,'image.png'));await assert.rejects(f.app.diff(f.root,{...f.input,path:'image.png',area:'unstaged',expectedRevision}),hasCode('code_source_changed'));
});

test('catalog keeps shared-instance identity, both index/worktree layers, nullable upstream and no Git writes', async t => {
  const f = fixture(t); f.write('a.ts', 'base\n'); f.commit('base'); f.write('a.ts', 'index\n'); f.git('add', '--', 'a.ts'); f.write('a.ts', 'working\n'); f.write('new.ts', 'new\n');
  const before = f.snapshot(), catalog = f.app.sourceControl(f.root);
  assert.equal(catalog.repositories.length, 1); const repository = catalog.repositories[0];
  assert.equal(repository.fileCount, 2); assert.equal(repository.branch, 'main'); assert.equal(repository.ahead, null); assert.equal(repository.behind, null); assert.equal(repository.upstream, null);
  assert.deepEqual(repository.changes.filter(file => file.path === 'a.ts').map(file => file.area).sort(), ['staged', 'unstaged']); assert.ok(repository.changes.every(file => file.preview === null));
  const expectedRevision = repository.observedRevision!;
  const staged = await f.app.diff(f.root, { ...f.input, area: 'staged', path: 'a.ts', expectedRevision });
  const unstaged = await f.app.diff(f.root, { ...f.input, area: 'unstaged', path: 'a.ts', expectedRevision });
  assert.match(staged.patch!, /-base\n\+index/); assert.match(unstaged.patch!, /-index\n\+working/);
  const indexFile = await f.app.sourceFile(f.root, { ...f.input, area: 'staged', path: 'a.ts', expectedRevision });
  const workFile = await f.app.sourceFile(f.root, { ...f.input, area: 'unstaged', path: 'a.ts', expectedRevision });
  assert.equal(indexFile.content, 'index\n'); assert.equal(workFile.content, 'working\n'); assert.match(indexFile.revision, /^index:/); assert.match(indexFile.source.version, /已暂存版本/); assert.equal(indexFile.observedRevision, indexFile.revision);
  assert.deepEqual(f.snapshot(), before);
  f.write('a.ts', 'new working\n'); await assert.rejects(f.app.diff(f.root, { ...f.input, area: 'unstaged', path: 'a.ts', expectedRevision }), hasCode('code_source_changed'));
  f.git('add', '--', 'a.ts'); await assert.rejects(f.app.sourceFile(f.root, { ...f.input, area: 'staged', path: 'a.ts', expectedRevision: indexFile.revision }), hasCode('code_file_changed'));
});

test('unborn repository and untracked file use actual new contents while unavailable instances remain local', async t => {
  const f = fixture(t); f.write('first.ts', 'initial\n'); f.git('add', '--', 'first.ts'); f.write('new.ts', 'fresh\n');
  f.catalog.repositories.push({ id: 'missing', code: 'missing', name: 'Missing', source: { type: 'workspace', path: path.join(f.base, 'missing') } });
  f.catalog.repositories.push({ id: 'invalid', code: 'invalid', name: 'Invalid', source: { type: 'workspace', path: '' } });
  const catalog = f.app.sourceControl(f.root); assert.equal(catalog.repositories.length, 3); assert.equal(catalog.repositories[0].head, null); assert.equal(catalog.repositories[0].fileCount, 2); assert.equal(catalog.repositories[1].fileCount, null); assert.equal(catalog.repositories[1].status, 'unavailable');
  assert.deepEqual(catalog.repositories[1].worktrees,[]);assert.equal(catalog.repositories[2].status,'unavailable');assert.deepEqual(catalog.repositories[2].worktrees,[], 'an invalid registered directory must not enumerate the process working directory');
  const unavailable=catalog.diagnostics.filter(item=>item.code==='code_repository_unavailable');
  assert.equal(unavailable.filter(item=>item.repositoryId==='missing').length,1,'one unavailable repository reports its reason exactly once');
  assert.equal(unavailable.filter(item=>item.repositoryId==='invalid').length,1);
  assert.match(unavailable.find(item=>item.repositoryId==='missing')!.message,/登记目录不存在/);
  assert.match((await f.app.diff(f.root, { ...f.input, area: 'staged', path: 'first.ts' })).patch!, /\+initial/);
  const untracked = await f.app.diff(f.root, { ...f.input, area: 'untracked', path: 'new.ts' }); assert.match(untracked.patch!, /\+fresh/); assert.equal(untracked.file.additions, 1);
  assert.deepEqual(f.app.history(f.root, f.input).commits, []);
  assert.deepEqual(f.app.history(f.root, { ...f.input, branch: 'main' }).commits, [], 'the current unborn branch is an empty history rather than a missing branch');
});

test('special filenames, renames, path/area rejection and external symlinks preserve index, refs and files', async t => {
  const f = fixture(t), special = '中文 空格\t换行\n--name.ts'; f.write(special, 'before\n'); const hash = f.commit('special filename');
  f.write(special, 'after\n'); const before = f.snapshot();
  const current = await f.app.diff(f.root, { ...f.input, area: 'unstaged', path: special }); assert.match(current.patch!, /\+after/); assert.equal(current.file.path, special);
  const history = f.app.commit(f.root, { ...f.input, commitHash: hash }); assert.equal(history.files[0].path, special);
  const historicFile = await f.app.sourceFile(f.root, { ...f.input, area: 'commit', path: special, commitHash: hash }); assert.equal(historicFile.content, 'before\n');
  for (const filePath of ['../secret', '/etc/passwd', '.git/config', 'dir/../a.ts']) await assert.rejects(f.app.sourceFile(f.root, { ...f.input, path: filePath }), hasCode('code_path_forbidden'));
  for (const area of ['unstaged', 'staged', 'untracked'] as const) await assert.rejects(f.app.sourceFile(f.root, { ...f.input, path: special, area, commitHash: hash }), hasCode('code_area_commit_conflict'));
  await assert.rejects(f.app.sourceFile(f.root, { repositoryId: 'foreign', path: special }), hasCode('code_repository_not_registered'));
  fs.writeFileSync(path.join(f.base, 'outside'), 'private'); fs.symlinkSync(path.join(f.base, 'outside'), path.join(f.root, 'link'));
  await assert.rejects(f.app.sourceFile(f.root, { ...f.input, path: 'link' }), hasCode('code_path_forbidden'));
  fs.unlinkSync(path.join(f.root, 'link')); assert.deepEqual(f.snapshot(), before); assert.equal(fs.readFileSync(path.join(f.base, 'outside'), 'utf8'), 'private');
  f.commit('before pure rename'); f.git('mv', '--', special, 'renamed.ts'); const renamed = f.app.sourceControl(f.root).repositories[0].changes.find(file => file.area === 'staged'); assert.equal(renamed?.previousPath, special);
});

test('branch history contains ancestors, parses actual task trailers, scopes search and rejects stale cursors', t => {
  const f = fixture(t); f.write('a.ts', 'one\n'); const root = f.commit('first\n\nBuildr-Task: task-one');
  f.write('a.ts', 'two\n'); const body = f.commit('second\n\nBody mentions Buildr-Task: task-one as example.');
  f.write('a.ts', 'three\n'); const missing = f.commit('third\n\nBuildr-Task: missing-task');
  f.write('a.ts', 'four\n'); const conflict = f.commit('fourth\n\nBuildr-Task: task-one\nBuildr-Task: other-task');
  const result = f.app.history(f.root, { ...f.input, branch: 'main' }); assert.equal(result.commits.length, 4); assert.ok(result.commits.some(commit => commit.hash === root));
  assert.equal(result.commits.find(commit => commit.hash === root)?.taskId, 'task-one'); assert.equal(result.commits.find(commit => commit.hash === root)?.taskTitle, '当前明确任务');
  for (const hash of [body, missing, conflict]) assert.equal(result.commits.find(commit => commit.hash === hash)?.taskId, null);
  assert.equal(f.app.history(f.root, { ...f.input, query: 'Fixture Person' }).commits.length, 4);
  const first = f.app.history(f.root, { ...f.input, limit: 1 }); assert.ok(first.coverage.nextCursor);
  const next = f.app.history(f.root, { ...f.input, limit: 1, cursor: first.coverage.nextCursor! }); assert.notEqual(next.commits[0].hash, first.commits[0].hash);
  f.write('a.ts', 'five\n'); f.commit('new tip'); assert.throws(() => f.app.history(f.root, { ...f.input, cursor: first.coverage.nextCursor! }), hasCode('code_history_cursor_changed'));
  assert.throws(() => f.app.history(f.root, { ...f.input, branch: '--all' }), hasCode('code_branch_missing'));
});

test('default history follows the selected checkout HEAD and excludes commits unique to other branches and tags', t => {
  const f = fixture(t); f.write('base.ts', 'base\n'); const base = f.commit('shared base');
  const linked = path.join(f.base, 'topic'); f.git('worktree', 'add', '-b', 'topic', linked);
  fs.writeFileSync(path.join(linked, 'topic.ts'), 'topic\n'); checkoutGit(linked, 'add', '.'); checkoutGit(linked, 'commit', '-m', 'topic only');
  const topic = checkoutGit(linked, 'rev-parse', 'HEAD'); f.git('tag', 'topic-tag', topic);
  f.write('main.ts', 'main\n'); const main = f.commit('main only');
  const catalog = f.app.sourceControl(f.root), worktree = catalog.repositories[0].worktrees.find(item => !item.isMain)!;
  const mainHistory = f.app.history(f.root, f.input).commits.map(item => item.hash);
  assert.ok(mainHistory.includes(main) && mainHistory.includes(base)); assert.ok(!mainHistory.includes(topic));
  const topicInput = { ...f.input, worktreeId: worktree.worktreeId };
  const topicHistory = f.app.history(f.root, topicInput).commits.map(item => item.hash);
  assert.ok(topicHistory.includes(topic) && topicHistory.includes(base)); assert.ok(!topicHistory.includes(main));
  assert.deepEqual(f.app.history(f.root, { ...topicInput, branch: 'HEAD' }).commits.map(item => item.hash), topicHistory);
  checkoutGit(linked, 'checkout', '--detach', base);
  assert.deepEqual(f.app.history(f.root, { ...topicInput, branch: 'HEAD' }).commits.map(item => item.hash), [base]);
  assert.ok(f.app.history(f.root, { ...topicInput, branch: 'main' }).commits.some(item => item.hash === main), 'explicit named branches remain supported');
});

test('current task links use repository and checkout evidence across repositories without guessing same names', t => {
  const f = fixture(t); f.write('base.ts', 'base\n'); f.commit('base');
  const second = path.join(f.base, 'second'); fs.mkdirSync(second); checkoutGit(second, 'init', '--initial-branch=main'); configureFixtureGit(second, (...args) => checkoutGit(second, ...args));
  fs.writeFileSync(path.join(second, 'base.ts'), 'base\n'); checkoutGit(second, 'add', '.'); checkoutGit(second, 'commit', '-m', 'base');
  const firstTopic = path.join(f.base, 'first-group', 'topic'), secondTopic = path.join(f.base, 'second-group', 'topic');
  f.git('worktree', 'add', '-b', 'task/topic', firstTopic); checkoutGit(second, 'worktree', 'add', '-b', 'task/topic', secondTopic);
  f.catalog.repositories.push({ id: 'repo-two', code: 'second', name: 'Second Repository', source: { type: 'workspace', path: second } });
  const directory = path.join(f.base, 'task-evidence'); fs.mkdirSync(directory);
  const evidence = new Map<string, { evidence: { repositories: Array<{ sourceRepository: string; checkoutPath: string; branch: string }> } }>();
  const register = (id: string, repositories: Array<{ sourceRepository: string; checkoutPath: string; branch: string }>) => { fs.writeFileSync(path.join(directory, id + '.json'), '{}'); evidence.set(id, { evidence: { repositories } }); };
  register('task-one', [{ sourceRepository: f.root, checkoutPath: firstTopic, branch: 'task/topic' }, { sourceRepository: second, checkoutPath: secondTopic, branch: 'task/topic' }]);
  register('retired-other', [{ sourceRepository: f.root, checkoutPath: path.join(f.base, 'retired'), branch: 'old' }]);
  const app = createCodeApplication({ assetCatalog: () => f.catalog, resolveSourceRoot: (_root, source) => source.path,
    readTaskScope: () => ({ projects: ['p'], services: [] }), readTask: (_root, id) => { if (id === 'missing-task') throw Error('missing task'); return { taskId: id, title: '任务 ' + id }; },
    gitWorktreeEvidencePath: (_root, id) => path.join(directory, id + '.json'), readGitWorktreeEvidence: (_root, id) => evidence.get(id) || null });
  const linked = () => app.sourceControl(f.root).repositories.flatMap(repository => repository.worktrees.filter(worktree => !worktree.isMain));
  assert.deepEqual(linked().map(worktree => [worktree.name, worktree.taskId, worktree.taskTitle]), [['topic', 'task-one', '任务 task-one'], ['topic', 'task-one', '任务 task-one']]);
  assert.deepEqual(app.sourceControl(f.root).diagnostics, [], 'retired evidence does not add unrelated failures to current Git status');
  register('second-task', [{ sourceRepository: f.root, checkoutPath: firstTopic, branch: 'task/topic' }]);
  const ambiguous = linked().find(worktree => worktree.location === fs.realpathSync(firstTopic))!;
  assert.equal(ambiguous.taskId, null); assert.match(ambiguous.taskDiagnostic!, /多个任务/);
  evidence.delete('second-task'); evidence.delete('task-one');
  register('foreign-task', [{ sourceRepository: second, checkoutPath: firstTopic, branch: 'task/topic' }]);
  assert.ok(linked().every(worktree => worktree.taskId === null), 'same directory name and branch do not establish task ownership');
  register('stale-task', [{ sourceRepository: f.root, checkoutPath: firstTopic, branch: 'old-branch' }]);
  assert.match(linked().find(worktree => worktree.location === fs.realpathSync(firstTopic))!.taskDiagnostic!, /分支与任务记录不同/);
  evidence.delete('stale-task');
  register('missing-task', [{ sourceRepository: f.root, checkoutPath: firstTopic, branch: 'task/topic' }]);
  const missing = linked().find(worktree => worktree.location === fs.realpathSync(firstTopic))!;
  assert.equal(missing.taskId, null); assert.match(missing.taskDiagnostic!, /任务记录当前不可读取/);
});

test('task association limits and unreadable evidence cannot assert a unique task while current Git directories remain available', t => {
  const f = fixture(t); f.write('base.ts', 'base\n'); f.commit('base');
  const linked = path.join(f.base, 'topic'); f.git('worktree', 'add', '-b', 'task/topic', linked);
  const current = f.app.sourceControl(f.root).repositories;
  const directory = path.join(f.base, 'task-evidence'); fs.mkdirSync(directory);
  for (const id of ['a-task', 'z-task']) fs.writeFileSync(path.join(directory, id + '.json'), '{}');
  const value = { evidence: { repositories: [{ sourceRepository: f.root, checkoutPath: linked, branch: 'task/topic' }] } };
  const before = Date.now(), deadline = before + 10000; let expired = false;
  const clock = t.mock.method(Date, 'now', () => expired ? deadline + 1 : before);
  const dependencies = { gitWorktreeEvidencePath: (_root: string, id: string) => path.join(directory, id + '.json'),
    readGitWorktreeEvidence: (_root: string, id: string) => { if (id === 'a-task') expired = true; return value; }, readTask: (_root: string, id: string) => ({ taskId: id, title: id }) };
  const timedOut = [...readSourceControlTaskAssociations(f.root, current, dependencies, undefined, deadline).values()][0];
  assert.equal(timedOut.taskId, null); assert.match(timedOut.taskDiagnostic!, /尚未完整读取/);
  clock.mock.restore();
  fs.unlinkSync(path.join(directory, 'z-task.json')); fs.writeFileSync(path.join(directory, 'invalid-retired.json'), '{}');
  const beforeGit = f.snapshot();
  const uncertain = [...readSourceControlTaskAssociations(f.root, current, { ...dependencies, readGitWorktreeEvidence: (_root, id) => { if (id === 'invalid-retired') throw Error('invalid retired evidence'); return value; } }).values()][0];
  assert.equal(uncertain.taskId, null); assert.equal(uncertain.taskTitle, null); assert.match(uncertain.taskDiagnostic!, /尚未完整读取/);
  assert.equal(current[0].worktrees.find(item => !item.isMain)?.available, true);
  assert.deepEqual(f.snapshot(), beforeGit);
  fs.unlinkSync(path.join(directory, 'invalid-retired.json'));
  const confirmed = [...readSourceControlTaskAssociations(f.root, current, { ...dependencies, readGitWorktreeEvidence: () => value }).values()][0];
  assert.equal(confirmed.taskId, 'a-task'); assert.equal(confirmed.taskDiagnostic, null);
  const entries = ['a-task.json', ...Array.from({ length: 999 }, (_, index) => `filler-${index}.json`), 'z-task.json']; let position = 0;
  const handle = { readSync: () => position < entries.length ? { name: entries[position++] } : null, closeSync: () => {} };
  t.mock.method(fs, 'opendirSync', () => handle as unknown as fs.Dir);
  const limited = [...readSourceControlTaskAssociations(f.root, current, { ...dependencies, readGitWorktreeEvidence: (_root, id) => id === 'a-task' || id === 'z-task' ? value : null }).values()][0];
  assert.equal(limited.taskId, null); assert.match(limited.taskDiagnostic!, /尚未完整读取/);
});

test('task association enrichment observes each repeated source once per refresh',t=>{
  const f=fixture(t);f.write('base.ts','base\n');f.commit('base');
  const linked=path.join(f.base,'topic');f.git('worktree','add','-b','task/topic',linked);
  const repositories=f.app.sourceControl(f.root).repositories;
  const evidence={evidence:{repositories:Array.from({length:20},()=>({sourceRepository:f.root,checkoutPath:linked,branch:'task/topic'}))}};
  const dependencies={readGitWorktreeEvidence:()=>evidence,readTask:()=>({taskId:'task-one',title:'当前明确任务'})};
  const original=childProcess.execFileSync;let sourceReads=0;
  const capture=t.mock.method(childProcess,'execFileSync',(file:any,args:any,options:any)=>{if(file==='git'&&args.includes('--git-common-dir'))sourceReads++;return original(file,args,options);});
  syncBuiltinESMExports();
  try{
    for(let refresh=1;refresh<=2;refresh++){
      const associations=[...readSourceControlTaskAssociations(f.root,repositories,dependencies,'task-one').values()];
      assert.equal(associations[0].taskId,'task-one');assert.equal(associations[0].taskDiagnostic,null);
      assert.equal(sourceReads,refresh,'repeat evidence shares this refresh observation, while the next refresh re-observes it');
    }
  }finally{capture.mock.restore();syncBuiltinESMExports();}
});

test('root and merge commits compare the actual empty tree and first parent in SHA-1 and SHA-256 repositories', async t => {
  for (const format of ['sha1', 'sha256']) {
    const f = fixture(t, format); f.write('base.ts', 'base\n'); const root = f.commit('root');
    const first = f.app.commit(f.root, { ...f.input, commitHash: root }); assert.equal(first.baseHash, null); assert.equal(first.files[0].status, 'added');
    assert.match((await f.app.diff(f.root, { ...f.input, commitHash: root, area: 'commit', path: 'base.ts' })).patch!, /\+base/);
    f.git('branch', 'side'); f.write('main.ts', 'main\n'); const parent = f.commit('main');
    f.git('checkout', 'side'); f.write('side.ts', 'side\n'); f.commit('side'); f.git('checkout', 'main'); f.git('merge', '--no-ff', 'side', '-m', 'merge'); const hash = f.git('rev-parse', 'HEAD');
    const merged = f.app.commit(f.root, { ...f.input, commitHash: hash }); assert.equal(merged.baseHash, parent); assert.equal(merged.commit.parents.length, 2); assert.deepEqual(merged.files.map(file => file.path), ['side.ts']);
    assert.match((await f.app.diff(f.root, { ...f.input, commitHash: hash, area: 'commit', path: 'side.ts' })).patch!, /\+side/);
    f.write('side.ts', 'current\n'); assert.equal((await f.app.sourceFile(f.root, { ...f.input, commitHash: hash, area: 'commit', path: 'side.ts' })).content, 'side\n');
  }
});

test('staged and historical paged full files preserve their actual object revisions', async t => {
  const f = fixture(t); const body = 'a'.repeat(CODE_LIMITS.textBytes + 2048); f.write('large.txt', body); const hash = f.commit('large'); f.write('large.txt', 'b'.repeat(body.length)); f.git('add', '--', 'large.txt');
  const before = f.snapshot(), index = await f.app.sourceFile(f.root, { ...f.input, path: 'large.txt', area: 'staged' });
  assert.equal(index.page?.index, 0); assert.equal(index.content, 'b'.repeat(CODE_LIMITS.pageBytes));
  const next = await f.app.sourceFile(f.root, { ...f.input, path: 'large.txt', area: 'staged', page: 1, expectedRevision: index.revision }); assert.equal(next.page?.index, 1); assert.equal(next.revision, index.revision);
  const historical = await f.app.sourceFile(f.root, { ...f.input, path: 'large.txt', area: 'commit', commitHash: hash }); assert.equal(historical.content, 'a'.repeat(CODE_LIMITS.pageBytes));
  const nextHistory = await f.app.sourceFile(f.root, { ...f.input, path: 'large.txt', area: 'commit', commitHash: hash, page: 1, expectedRevision: historical.revision }); assert.equal(nextHistory.revision, historical.revision);
  assert.deepEqual(f.snapshot(), before);
});

test('conflicted files keep their identity and current full content without pretending to have a two-way index diff',async t=>{
  const f=fixture(t);f.write('a.ts','base\n');f.commit('base');f.git('branch','side');f.write('a.ts','main\n');f.commit('main');f.git('checkout','side');f.write('a.ts','side\n');f.commit('side');f.git('checkout','main');assert.throws(()=>f.git('merge','side'));
  const before=f.snapshot(),catalog=f.app.sourceControl(f.root),file=catalog.repositories[0].changes.find(file=>file.path==='a.ts');assert.equal(file?.status,'conflicted');assert.equal(file?.area,'unstaged');
  const diff=await f.app.diff(f.root,{...f.input,path:'a.ts',area:'unstaged'});assert.equal(diff.patch,null);assert.equal(diff.file.status,'conflicted');assert.ok(diff.diagnostics.some(item=>item.code==='code_file_conflicted'));
  assert.match((await f.app.sourceFile(f.root,{...f.input,path:'a.ts',area:'unstaged'})).content,/<<<<<<< HEAD/);
  await assert.rejects(f.app.sourceFile(f.root,{...f.input,path:'a.ts',area:'staged'}),hasCode('code_index_file_missing'));assert.deepEqual(f.snapshot(),before);
});

test('HTTP contracts, bounded worker dispatch and CLI share all source-control application operations', async t => {
  const f = fixture(t); f.write('a.ts', 'base\n'); const hash = f.commit('base\n\nBuildr-Task: task-one'); f.write('a.ts', 'changed\n');
  const http = createCodeHttpContribution(f.app); const cases = [
    ['source-control', {}, 'sourceControl'], ['source-control-inventory', {}, 'sourceControlInventory'], ['history', { repositoryId: 'repo-one' }, 'history'], ['commit', { repositoryId: 'repo-one', commitHash: hash }, 'commit'],
    ['diff', { repositoryId: 'repo-one', filePath: 'a.ts', area: 'unstaged' }, 'diff'], ['source-file', { repositoryId: 'repo-one', filePath: 'a.ts', area: 'unstaged' }, 'sourceFile'],
  ] as const;
  for (const [operation, input, method] of cases) {
    const response: any = await http.handle({ request: { method: 'GET' }, root: f.root, suffix: '/code/' + operation, searchParams: new URLSearchParams(input) });
    assert.equal(response.status, 200); const checked = CODE_HTTP_VALIDATORS.validate(CODE_HTTP_SCHEMAS[method].$id, response.body); assert.equal(checked.valid, true, JSON.stringify(checked));
    let dispatched = '';
    await http.handle({ request: { method: 'GET' }, root: f.root, suffix: '/code/' + operation, searchParams: new URLSearchParams(input), submitTaskRead: async (name, _id, payload) => { dispatched = name; return f.app[method](f.root, JSON.parse(payload.input)); } });
    assert.equal(dispatched, operation === 'source-control-inventory' ? '' : 'code-' + operation, 'registration-only inventory stays local; Git reads keep the bounded worker path');
    const cli = createCodeCliContributions(f.app).find(contribution => contribution.match({ domain: 'code', action: operation })); assert.ok(cli);
    const cliFlags: Record<string,string> = {repositoryId:'--repository',filePath:'--path',commitHash:'--commit',area:'--area'};
    let printed = ''; const originalWrite=process.stdout.write.bind(process.stdout);const capture = t.mock.method(process.stdout, 'write', (chunk: any,...rest:any[]) => { if(typeof chunk==='string'){printed += chunk; return true;}return (originalWrite as (...args:any[])=>boolean)(chunk,...rest); });
    try { await cli.run(null, {argv:['node','buildr','code',operation,'--target',f.root,'--json',...Object.entries(input).flatMap(([key,value])=>[cliFlags[key],value])]}); }
    finally { capture.mock.restore(); }
    const cliBody = JSON.parse(printed); assert.equal(cliBody.observedRevision,response.body.observedRevision);
  }
  await assert.rejects(http.handle({ request: { method: 'GET' }, root: f.root, suffix: '/code/diff', searchParams: new URLSearchParams('repositoryId=repo-one&repositoryId=other&filePath=a.ts&area=unstaged') }), hasCode('code_query_invalid'));
});

test('all Git checkouts retain independent same-path index/worktree versions, sources, history and task preselection',async t=>{
  const f=fixture(t);f.write('same.ts','root-base\n');const first=f.commit('root');
  const a=path.join(f.base,'group-a','topic'),b=path.join(f.base,'group-b','topic');f.git('worktree','add','-b','topic-a',a);f.git('worktree','add','-b','topic-b',b);
  for(const [directory,label]of [[f.root,'main'],[a,'a'],[b,'b']]){
    if(directory!==f.root){fs.writeFileSync(path.join(directory,'same.ts'),label+'-base\n');checkoutGit(directory,'add','--','same.ts');checkoutGit(directory,'commit','-m',label+' base');}
    fs.writeFileSync(path.join(directory,'same.ts'),label+'-index\n');checkoutGit(directory,'add','--','same.ts');fs.writeFileSync(path.join(directory,'same.ts'),label+'-working\n');fs.writeFileSync(path.join(directory,'new.txt'),label+'-new\n');
  }
  const before=[f.root,a,b].map(checkoutSnapshot);f.setEvidence({evidence:{repositories:[{sourceRepository:f.root,checkoutPath:a}]}});
  const catalog=f.app.sourceControl(f.root,{taskId:'task-one'}),repository=catalog.repositories[0];assert.equal(repository.worktrees.length,3);assert.equal(repository.worktreeCount,3);assert.equal(repository.fileCount,6);assert.deepEqual(repository.worktreeCoverage,{limit:128,total:3,read:3,truncated:false});assert.equal(catalog.worktreeCoverage.total,3);
  const find=(directory:string)=>repository.worktrees.find(worktree=>worktree.location===fs.realpathSync(directory))!;
  assert.equal(find(f.root).isMain,true);assert.equal(find(f.root).isRegistered,true);assert.equal(find(a).name,find(b).name);assert.notEqual(find(a).worktreeId,find(b).worktreeId);assert.deepEqual(catalog.selectedWorktreeIds,[find(a).worktreeId]);assert.deepEqual(catalog.selectedWorktrees,[{repositoryId:'repo-one',worktreeId:find(a).worktreeId}]);
  for(const [directory,label]of [[f.root,'main'],[a,'a'],[b,'b']]){
    const checkout=find(directory),input={...f.input,worktreeId:checkout.worktreeId,path:'same.ts',expectedRevision:checkout.observedRevision!};assert.equal(checkout.fileCount,2);assert.equal(checkout.changes.filter(file=>file.path==='same.ts').length,2);assert.ok(checkout.changes.every(file=>file.worktreeId===checkout.worktreeId));
    assert.equal(checkout.worktreeId,gitCheckoutReadId(directory));assert.equal(checkout.source!.checkoutId,checkout.worktreeId);
    assert.equal(f.app.repositories(f.root).worktrees.find(member=>member.path===fs.realpathSync(directory))!.id,checkout.worktreeId);
    const staged=await f.app.sourceFile(f.root,{...input,area:'staged'}),working=await f.app.sourceFile(f.root,{...input,area:'unstaged'});assert.equal(staged.content,label+'-index\n');assert.equal(working.content,label+'-working\n');assert.equal(staged.source.worktreeId,checkout.worktreeId);
    assert.match((await f.app.diff(f.root,{...input,area:'staged'})).patch!,new RegExp('\\+'+label+'-index'));assert.match((await f.app.diff(f.root,{...input,area:'unstaged'})).patch!,new RegExp('\\+'+label+'-working'));assert.match((await f.app.diff(f.root,{...input,path:'new.txt',area:'untracked'})).patch!,new RegExp('\\+'+label+'-new'));
    const explorerInput={...f.input,checkoutId:checkout.worktreeId,path:'same.ts'};const explorer=await f.app.file(f.root,explorerInput);assert.equal(explorer.content,label+'-working\n');assert.equal(explorer.source.checkoutId,working.source.worktreeId);assert.equal(explorer.source.location,working.source.location);assert.equal(f.app.directory(f.root,{...explorerInput,path:undefined}).source.checkoutId,checkout.worktreeId);assert.ok(f.app.search(f.root,{...explorerInput,query:label+'-working',mode:'content'}).matches.some(match=>match.path==='same.ts'));
    assert.equal((await f.app.file(f.root,{...f.input,worktreeId:checkout.worktreeId,path:'same.ts'})).content,label+'-working\n');assert.equal(f.app.directory(f.root,{...f.input,worktreeId:checkout.worktreeId}).source.worktreeId,checkout.worktreeId);assert.ok(f.app.search(f.root,{...f.input,worktreeId:checkout.worktreeId,query:label+'-working',mode:'content'}).matches.some(match=>match.path==='same.ts'));
  }
  await assert.rejects(f.app.diff(f.root,{...f.input,worktreeId:find(b).worktreeId,path:'same.ts',area:'unstaged',expectedRevision:find(a).observedRevision!}),hasCode('code_source_changed'));
  const branchHistory=f.app.history(f.root,{...f.input,worktreeId:find(a).worktreeId,branch:'topic-a'});assert.equal(branchHistory.source.worktreeId,find(a).worktreeId);assert.ok(branchHistory.commits.some(commit=>commit.hash===first));assert.ok(branchHistory.commits.every(commit=>commit.taskId===null));assert.ok(branchHistory.branches.find(branch=>branch.name==='topic-a')?.current);
  const pinned=await f.app.sourceFile(f.root,{...f.input,worktreeId:find(b).worktreeId,path:'same.ts',area:'commit',commitHash:first});assert.equal(pinned.content,'root-base\n');assert.equal(pinned.source.worktreeId,find(b).worktreeId);
  assert.equal((await f.app.file(f.root,{...f.input,path:'same.ts'})).content,'main-working\n');assert.equal((await f.app.file(f.root,{...f.input,path:'same.ts',taskId:'task-one'})).content,'a-working\n');
  assert.equal(f.app.sourceControl(f.root,{taskId:'missing-task'}).repositories[0].worktrees.length,3);assert.deepEqual([f.root,a,b].map(checkoutSnapshot),before);
});

test('catalog refresh scales Git reads linearly and observes fresh status and inventory on the next request', t => {
  const f = fixture(t,'sha1',true); f.write('same.ts', 'base\n'); f.commit('base');
  const linked = Array.from({ length: 5 }, (_, index) => path.join(f.base, 'topic-' + index));
  for (const [index, directory] of linked.entries()) f.git('worktree', 'add', '-b', 'topic-' + index, directory);
  const canonicalLinked = linked.map(directory => fs.realpathSync(directory));
  const original = childProcess.execFileSync, originalSpawn = childProcess.spawnSync; let gitReads = 0;
  const capture = t.mock.method(childProcess, 'execFileSync', (file: any, args: any, options: any) => {
    if (file === 'git') gitReads++;
    return original(file, args, options);
  });
  const captureSpawn = t.mock.method(childProcess, 'spawnSync', (file: any, args: any, options: any) => {
    if (file === 'git') gitReads++;
    return originalSpawn(file, args, options);
  });
  syncBuiltinESMExports();
  let catalog: ReturnType<typeof f.app.sourceControl>;
  try { catalog = f.app.sourceControl(f.root); }
  finally { capture.mock.restore(); captureSpawn.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(catalog.repositories[0].worktreeCount, 6); assert.equal(catalog.worktreeCoverage.read, 6); assert.deepEqual(catalog.diagnostics, []);
  assert.ok(gitReads <= 4 + 5 * 6, `six worktrees should stay within a linear Git-read budget; observed ${gitReads}`);
  t.diagnostic(`six-worktree refresh: ${gitReads} Git reads and ${f.catalogReads()} full catalog read`);
  assert.equal(f.catalogReads(),1,'one refresh parses the catalog once and checks its observed version thereafter');
  fs.writeFileSync(path.join(linked[0], 'same.ts'), 'changed after first refresh\n'); f.git('worktree', 'remove', linked[1]);
  const refreshed = f.app.sourceControl(f.root).repositories[0];
  assert.equal(refreshed.worktreeCount, 5); assert.equal(refreshed.worktrees.find(worktree => worktree.location === fs.realpathSync(linked[0]))?.fileCount, 1);
  assert.ok(!refreshed.worktrees.some(worktree => worktree.location === canonicalLinked[1]));
  assert.equal(f.catalogReads(),2,'the next refresh owns a fresh catalog observation');
});

test('source-control inventory returns registered order and task scope without starting Git or claiming clean status',t=>{
  const f=fixture(t);f.catalog.repositories.push({id:'missing',code:'missing',name:'Missing',source:{type:'workspace',path:path.join(f.base,'missing')}});
  const capture=t.mock.method(childProcess,'execFileSync',()=>{throw Error('inventory must not launch Git');});
  const captureSpawn=t.mock.method(childProcess,'spawnSync',()=>{throw Error('inventory must not launch Git');});
  syncBuiltinESMExports();
  try{
    const inventory=f.app.sourceControlInventory(f.root,{taskId:'task-one'});
    assert.deepEqual(inventory.repositories.map(repository=>repository.id),['repo-one','missing']);
    assert.deepEqual(inventory.selectedRepositoryIds,['repo-one']);
    assert.equal(inventory.worktreeCoverage.read,0);assert.equal(inventory.worktreeCoverage.total,null);
    for(const repository of inventory.repositories){assert.equal(repository.status,'unavailable');assert.equal(repository.fileCount,null);assert.equal(repository.source,null);assert.deepEqual(repository.worktrees,[]);assert.ok(repository.diagnostics.some(item=>item.code==='code_source_control_pending'));}
    assert.throws(()=>f.app.sourceControlInventory(f.root,{taskId:'missing-task'}),/missing task/);
    assert.throws(()=>f.app.sourceControlInventory(f.root,{repositoryId:'missing'}),hasCode('code_inventory_input_invalid'));
    assert.throws(()=>f.app.sourceControlInventory(f.root,{taskId:''}),hasCode('code_inventory_input_invalid'));
  }finally{capture.mock.restore();captureSpawn.mock.restore();syncBuiltinESMExports();}
});

test('catalog refresh retains legacy workspace sources registered at a repository subdirectory',t=>{
  const f=fixture(t,'sha1',true);f.write('module/same.ts','base\n');f.commit('base');
  f.catalog.repositories[0].source.path=path.join(f.root,'module');
  f.write('module/same.ts','changed\n');
  const repository=f.app.sourceControl(f.root).repositories[0];
  assert.equal(repository.status,'complete');assert.equal(repository.location,fs.realpathSync(f.root));assert.equal(repository.fileCount,1);
  assert.deepEqual(repository.changes.map(file=>file.path),['module/same.ts']);
});

test('versioned catalog refresh rejects a changed registration and reads the replacement only on the next request',t=>{
  const f=fixture(t,'sha1',true);f.write('same.ts','base\n');f.commit('base');
  const other=path.join(f.base,'other');fs.mkdirSync(other);checkoutGit(other,'init','--initial-branch=other');
  const original=childProcess.execFileSync;let retargeted=false;
  const capture=t.mock.method(childProcess,'execFileSync',(file:any,args:any,options:any)=>{
    const result=original(file,args,options);
    if(!retargeted&&file==='git'&&args.includes('status')){retargeted=true;f.catalog.repositories[0].source.path=other;}
    return result;
  });
  syncBuiltinESMExports();
  let catalog:ReturnType<typeof f.app.sourceControl>;
  try{catalog=f.app.sourceControl(f.root);}finally{capture.mock.restore();syncBuiltinESMExports();}
  assert.equal(retargeted,true);assert.equal(catalog.repositories[0].status,'unavailable');assert.equal(catalog.repositories[0].worktrees[0].observedRevision,null);
  assert.ok(catalog.diagnostics.some(item=>item.code==='code_worktree_identity_changed'));assert.equal(f.catalogReads(),1);
  const refreshed=f.app.sourceControl(f.root);assert.equal(refreshed.repositories[0].location,fs.realpathSync(other));assert.equal(refreshed.repositories[0].status,'complete');assert.equal(f.catalogReads(),2);
});

test('catalog refresh rejects a checkout replaced while its status was being read and keeps other members available', t => {
  const f = fixture(t); f.write('same.ts', 'base\n'); f.commit('base');
  const linked = path.join(f.base, 'topic'); f.git('worktree', 'add', '-b', 'topic', linked);
  const canonicalLinked = fs.realpathSync(linked);
  const original = childProcess.execFileSync; let replaced = false;
  const capture = t.mock.method(childProcess, 'execFileSync', (file: any, args: any, options: any) => {
    const result = original(file, args, options);
    if (!replaced && file === 'git' && args.includes('status') && args[args.indexOf('-C') + 1] === canonicalLinked) {
      replaced = true; f.git('worktree', 'remove', linked); f.git('worktree', 'add', linked, 'topic');
    }
    return result;
  });
  syncBuiltinESMExports();
  let catalog: ReturnType<typeof f.app.sourceControl>;
  try { catalog = f.app.sourceControl(f.root); }
  finally { capture.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(replaced, true);
  const repository = catalog.repositories[0], changed = repository.worktrees.find(worktree => !worktree.isMain)!;
  assert.equal(repository.status, 'partial'); assert.equal(repository.worktrees.find(worktree => worktree.isMain)?.status, 'complete');
  assert.equal(changed.status, 'unavailable'); assert.equal(changed.fileCount, null); assert.equal(changed.observedRevision, null);
  assert.ok(changed.diagnostics.some(item => item.code === 'code_worktree_identity_changed'));
});

test('catalog refresh rejects a registered linked checkout redirected while another member is read',t=>{
  const f=fixture(t,'sha1',true);f.write('same.ts','base\n');const head=f.commit('base');
  const linked=path.join(f.base,'registered');f.git('worktree','add','-b','registered',linked);f.catalog.repositories[0].source.path=linked;
  const foreign=path.join(f.base,'foreign');fs.mkdirSync(foreign);checkoutGit(foreign,'init','--initial-branch=foreign');
  // Git can retain stale registrations whose path now belongs to another store.
  // A matching path in the replacement inventory alone cannot prove identity.
  const stale=path.join(foreign,'.git','worktrees','stale');fs.mkdirSync(stale,{recursive:true});
  fs.writeFileSync(path.join(stale,'gitdir'),path.join(fs.realpathSync(f.root),'.git')+'\n');
  fs.writeFileSync(path.join(stale,'HEAD'),head+'\n');fs.writeFileSync(path.join(stale,'commondir'),'../..\n');
  assert.ok(checkoutGit(foreign,'worktree','list','--porcelain').includes(fs.realpathSync(f.root)));
  const original=childProcess.execFileSync;let redirected=false;
  const capture=t.mock.method(childProcess,'execFileSync',(file:any,args:any,options:any)=>{
    const result=original(file,args,options);
    if(!redirected&&file==='git'&&args.includes('status')&&args[args.indexOf('-C')+1]===fs.realpathSync(f.root)){
      redirected=true;fs.writeFileSync(path.join(linked,'.git'),'gitdir: '+path.join(foreign,'.git')+'\n');
    }
    return result;
  });
  syncBuiltinESMExports();
  let catalog:ReturnType<typeof f.app.sourceControl>;
  try{catalog=f.app.sourceControl(f.root);}finally{capture.mock.restore();syncBuiltinESMExports();}
  assert.equal(redirected,true);const observed=catalog.repositories[0].worktrees.find(worktree=>worktree.isMain)!;
  assert.equal(observed.status,'unavailable');assert.equal(observed.observedRevision,null);assert.equal(observed.fileCount,null);
  assert.ok(observed.diagnostics.some(item=>item.code==='code_worktree_identity_changed'));
});

for(const sameRepository of [false,true])test('catalog refresh rejects a repository registration retargeted during status to '+(sameRepository?'the same common Git directory':'a foreign repository')+' and keeps other repositories available', t => {
  const f=fixture(t);f.write('same.ts','base\n');f.commit('base');
  const other=path.join(f.base,'other');
  if(sameRepository)f.git('worktree','add','-b','other',other);
  else{fs.mkdirSync(other);checkoutGit(other,'init','--initial-branch=other');}
  f.catalog.repositories.push({id:'repo-other',code:'other',name:'Other Repository',source:{type:'workspace',path:other}});
  const before=f.snapshot(),original=childProcess.execFileSync;let retargeted=false;
  const capture=t.mock.method(childProcess,'execFileSync',(file:any,args:any,options:any)=>{
    const result=original(file,args,options);
    if(!retargeted&&file==='git'&&args.includes('status')&&args[args.indexOf('-C')+1]===fs.realpathSync(f.root)){
      retargeted=true;f.catalog.repositories[0].source.path=other;
    }
    return result;
  });
  syncBuiltinESMExports();
  let catalog:ReturnType<typeof f.app.sourceControl>;
  try{catalog=f.app.sourceControl(f.root);}finally{capture.mock.restore();syncBuiltinESMExports();}
  assert.equal(retargeted,true);
  const changed=catalog.repositories.find(repository=>repository.id==='repo-one')!;
  assert.equal(changed.status,'unavailable');assert.equal(changed.worktrees[0].observedRevision,null);
  assert.ok(changed.diagnostics.some(item=>item.code==='code_worktree_identity_changed'));
  assert.equal(catalog.repositories.find(repository=>repository.id==='repo-other')?.status,'complete');
  assert.deepEqual(f.snapshot(),before);
});

test('catalog source version comes from the same status observation as the displayed branch',t=>{
  const f=fixture(t);f.write('same.ts','base\n');f.commit('base');
  const original=childProcess.execFileSync;let switched=false;
  const capture=t.mock.method(childProcess,'execFileSync',(file:any,args:any,options:any)=>{
    if(!switched&&file==='git'&&args.includes('status')){switched=true;f.git('switch','-c','status-observation');}
    return original(file,args,options);
  });
  syncBuiltinESMExports();
  let catalog:ReturnType<typeof f.app.sourceControl>;
  try{catalog=f.app.sourceControl(f.root);}finally{capture.mock.restore();syncBuiltinESMExports();}
  const observed=catalog.repositories[0].worktrees[0];
  assert.equal(switched,true);assert.equal(observed.status,'complete');
  assert.equal(observed.branch,'status-observation');assert.equal(observed.source?.version,'status-observation · 当前文件');
});

test('opaque worktree identities reject forged, removed, reused and foreign directories without inventing Git inventory',async t=>{
  const f=fixture(t);f.write('same.ts','base\n');f.commit('base');const linked=path.join(f.base,'linked');f.git('worktree','add','-b','topic',linked);const worktree=f.app.sourceControl(f.root).repositories[0].worktrees.find(worktree=>!worktree.isMain)!;
  fs.mkdirSync(path.join(f.root,'.worktrees','unregistered'),{recursive:true});fs.writeFileSync(path.join(f.root,'.worktrees','unregistered','same.ts'),'must not appear');assert.equal(f.app.sourceControl(f.root).repositories[0].worktrees.length,2);
  const before=f.snapshot();await assert.rejects(f.app.sourceFile(f.root,{...f.input,worktreeId:'checkout-'+'0'.repeat(64),path:'same.ts'}),hasCode('code_worktree_not_registered'));assert.deepEqual(f.snapshot(),before);
  await assert.rejects(f.app.sourceFile(f.root,{...f.input,worktreeId:worktree.worktreeId,taskId:'missing-task',path:'same.ts'}),/missing task/);
  await assert.rejects(f.app.sourceFile(f.root,{...f.input,worktreeId:worktree.worktreeId,taskId:'../task',path:'same.ts'}),/Task ID/);
  assert.equal((await f.app.sourceFile(f.root,{...f.input,worktreeId:worktree.worktreeId,taskId:'task-one',path:'same.ts'})).source.taskId,null);
  f.git('worktree','remove',linked);await assert.rejects(f.app.sourceFile(f.root,{...f.input,worktreeId:worktree.worktreeId,path:'same.ts'}),hasCode('code_worktree_not_registered'));
  f.git('worktree','add',linked,'topic');const replacement=f.app.sourceControl(f.root).repositories[0].worktrees.find(worktree=>!worktree.isMain)!;assert.notEqual(replacement.worktreeId,worktree.worktreeId);await assert.rejects(f.app.sourceFile(f.root,{...f.input,worktreeId:worktree.worktreeId,path:'same.ts'}),hasCode('code_worktree_not_registered'));
  const displaced=linked+'-displaced';fs.renameSync(linked,displaced);fs.mkdirSync(linked);checkoutGit(linked,'init');fs.writeFileSync(path.join(linked,'same.ts'),'foreign');
  const catalog=f.app.sourceControl(f.root),failed=catalog.repositories[0].worktrees.find(worktree=>!worktree.isMain)!;assert.equal(failed.status,'unavailable');assert.equal(failed.fileCount,null);assert.equal(catalog.repositories[0].status,'partial');assert.ok(failed.diagnostics.length);
  await assert.rejects(f.app.sourceFile(f.root,{...f.input,worktreeId:replacement.worktreeId,path:'same.ts'}),hasCode('code_worktree_not_registered'));
});

test('retired task checkout gets an explicit registered-source fallback while missing Git checkout stays visible',async t=>{
  const f=fixture(t);f.write('same.ts','base\n');f.commit('base');const linked=path.join(f.base,'topic');f.git('worktree','add','-b','topic',linked);f.setEvidence({evidence:{repositories:[{sourceRepository:f.root,checkoutPath:linked}]}});
  const original=f.app.sourceControl(f.root,{taskId:'task-one'});assert.equal(original.selectedWorktreeIds.length,1);f.git('worktree','remove',linked);
  const retired=f.app.sourceControl(f.root,{taskId:'task-one'});assert.equal(retired.repositories[0].worktrees.length,1);assert.deepEqual(retired.selectedWorktreeIds,[retired.repositories[0].worktrees[0].worktreeId]);assert.match(retired.scopeReason,/登记目录/);assert.ok(retired.diagnostics.some(diagnostic=>diagnostic.code==='code_task_location_unavailable'));
  f.git('worktree','add',linked,'topic');fs.renameSync(linked,linked+'-moved');const missing=f.app.sourceControl(f.root);assert.equal(missing.repositories[0].worktreeCount,2);assert.equal(missing.repositories[0].worktrees.find(worktree=>!worktree.isMain)?.status,'unavailable');assert.equal(missing.repositories[0].fileCount,null);
});


test('SCM and Explorer registry reads ignore unrelated retired-task evidence while requested-task diagnostics remain', t => {
  const f=fixture(t);f.write('a.ts','base\n');const head=f.commit('base');
  const provider=registerGitWorktreeProvider({assertCanonicalTaskWorkspace:root=>root,readProjectRegistryRecord:()=>({registry:{migrationRequired:false},projects:{}}),readServiceRegistryRecord:()=>({services:{}}),sameGitIdentity:(a,b)=>a===b,atomicWriteJson:(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));},removePath:file=>fs.rmSync(file,{force:true})});
  for(const taskId of ['retired-other','task-one']){const retired=path.join(f.base,taskId);f.git('worktree','add','-b',taskId,retired);provider.writeGitWorktreeEvidence(f.root,{schemaVersion:'buildr.git-worktree-evidence/v1',taskId,workspaceRoot:fs.realpathSync(f.root),branch:taskId,planDigest:'sha256-'+'0'.repeat(64),status:'ready',repositories:[{selector:'workspace',entityType:'workspace',sourcePath:'.',sourceRepository:fs.realpathSync(f.root),checkoutPath:fs.realpathSync(retired),branch:taskId,startPoint:head,head,clean:true,registered:true,state:'ready',diagnostic:null,remote:null,remoteUrl:null}],effects:[],updatedAt:new Date().toISOString()});f.git('worktree','remove',retired);}
  f.write('a.ts','current\n');const before=f.snapshot(),reads:string[]=[];let associationDiscovery=0;
  const app=createCodeApplication({assetCatalog:()=>f.catalog,resolveSourceRoot:(_root,source)=>source.path,readTaskScope:(_root,id)=>{if(id!=='task-one')throw Error('missing task');return {projects:['p'],services:[]};},gitWorktreeEvidencePath:(root,id)=>{associationDiscovery++;return provider.gitWorktreeEvidencePath(root,id);},readGitWorktreeEvidence:(root,id,options)=>{reads.push(id);return provider.readGitWorktreeEvidence(root,id,options);}});
  const global=app.sourceControl(f.root);assert.equal(global.repositories[0].status,'complete');assert.equal(global.repositories[0].worktreeCount,1);assert.equal(global.repositories[0].fileCount,1);assert.deepEqual(global.diagnostics,[]);assert.deepEqual(reads,[]);assert.equal(associationDiscovery,0);
  const explorer=app.repositories(f.root);assert.deepEqual(explorer.diagnostics,[]);assert.equal(explorer.worktrees.some(item=>item.taskId==='retired-other'||item.taskId==='task-one'||!item.available),false);
  const explorerScoped=app.repositories(f.root,'task-one');assert.ok(explorerScoped.diagnostics.some(item=>item.code==='code_task_location_unavailable'&&item.message.includes('task-one')));assert.ok(explorerScoped.diagnostics.every(item=>!item.message.includes('retired-other')));assert.ok(explorerScoped.worktrees.some(item=>item.taskId==='task-one'&&!item.available));assert.equal(explorerScoped.worktrees.some(item=>item.taskId==='retired-other'),false);
  reads.length=0;associationDiscovery=0;const scoped=app.sourceControl(f.root,{taskId:'task-one'});assert.equal(scoped.repositories[0].status,'complete');assert.ok(scoped.diagnostics.some(item=>item.code==='code_task_location_unavailable'));assert.ok(scoped.diagnostics.every(item=>!item.message.includes('retired-other')));assert.deepEqual(reads,['task-one']);assert.equal(associationDiscovery,0);assert.deepEqual(scoped.selectedWorktrees,[{repositoryId:'repo-one',worktreeId:scoped.repositories[0].worktrees[0].worktreeId}]);assert.match(scoped.scopeReason,/登记目录/);assert.deepEqual(f.snapshot(),before);
  f.catalog.repositories.push({id:'unavailable',code:'unavailable',name:'Unavailable',source:{type:'workspace',path:path.join(f.base,'missing')}});const partial=app.sourceControl(f.root);assert.ok(partial.diagnostics.some(item=>item.code==='code_repository_unavailable'&&item.repositoryId==='unavailable'));assert.equal(partial.repositories[0].status,'complete');assert.equal(partial.repositories[1].status,'unavailable');
  assert.equal(partial.diagnostics.filter(item=>item.code==='code_repository_unavailable'&&item.repositoryId==='unavailable').length,1,'the same unavailability is reported once, not per layer');
});

test('explicit repository reads filter before source resolution and retain the complete selected worktree inventory', async t => {
  const f=fixture(t);f.write('same.ts','base\n');f.commit('base');
  const linked=path.join(f.base,'linked');f.git('worktree','add','-b','linked',linked);
  f.catalog.repositories.push({id:'other',code:'other',name:'Unrelated',source:{type:'workspace',path:path.join(f.base,'unrelated')}});
  f.catalog.services.push({id:'s-other',code:'other',repositoryId:'other'});f.catalog.projects[0].serviceIds.push('s-other');
  const resolved:string[]=[];
  const app=createCodeApplication({assetCatalog:()=>f.catalog,resolveSourceRoot:(_root,source)=>{resolved.push(source.path);return source.path;},readTaskScope:()=>({projects:['p'],services:[]}),readGitWorktreeEvidence:()=>null});
  const scoped=app.sourceControl(f.root,{repositoryId:'repo-one'});
  assert.deepEqual(scoped.repositories.map(item=>item.id),['repo-one']);
  assert.equal(scoped.repositories[0].worktrees.length,2);assert.equal(scoped.worktreeCoverage.read,2);
  assert.ok(resolved.length>0);assert.ok(resolved.every(location=>location===f.root),'unrelated registered source must not be resolved or inspected');
  assert.equal(CODE_HTTP_VALIDATORS.validate(CODE_HTTP_SCHEMAS.sourceControl.$id,scoped).valid,true);
  resolved.length=0;
  assert.throws(()=>app.sourceControl(f.root,{repositoryId:'unknown'}),hasCode('code_repository_not_registered'));
  assert.deepEqual(resolved,[],'unknown explicit scope must not fall back to all repositories');
  const taskScoped=app.sourceControl(f.root,{repositoryId:'repo-one',taskId:'task-one'});assert.deepEqual(taskScoped.selectedRepositoryIds,['repo-one']);assert.ok(resolved.every(location=>location===f.root));
  const full=app.sourceControl(f.root);assert.equal(full.repositories.length,2);assert.equal(full.repositories[1].status,'unavailable');
  resolved.length=0;
  const unavailable=app.sourceControl(f.root,{repositoryId:'other'});assert.equal(unavailable.repositories.length,1);assert.equal(unavailable.repositories[0].status,'unavailable');assert.ok(resolved.every(location=>location!==f.root));
  const http=createCodeHttpContribution(app);
  let forwarded:unknown;
  const response=await http.handle({request:{method:'GET'},root:f.root,suffix:'/code/source-control',searchParams:new URLSearchParams({repositoryId:'repo-one'}),submitTaskRead:async(_operation,_readId,params)=>{forwarded=JSON.parse(params.input);return scoped;}});
  assert.equal(response?.status,200);assert.equal((forwarded as {repositoryId:string}).repositoryId,'repo-one');
  await assert.rejects(http.handle({request:{method:'GET'},root:f.root,suffix:'/code/source-control',searchParams:new URLSearchParams({repositoryId:'unknown'})}),hasCode('code_repository_not_registered'));
});

test('Explorer catalog reuses only this request common-directory proofs and still observes changed branches next read', t => {
  const f=fixture(t); f.write('file.txt','base\n'); f.commit('base');
  const linked=path.join(f.base,'linked-catalog');f.git('worktree','add','-b','catalog-task',linked);
  f.setEvidence({evidence:{repositories:[{sourceRepository:f.root,checkoutPath:linked}]}});
  const originalExec=childProcess.execFileSync,originalSpawn=childProcess.spawnSync;let calls=0;
  const captureExec=t.mock.method(childProcess,'execFileSync',(...args:Parameters<typeof childProcess.execFileSync>)=>{if(args[0]==='git')calls++;return originalExec(...args);});
  const captureSpawn=t.mock.method(childProcess,'spawnSync',(...args:Parameters<typeof childProcess.spawnSync>)=>{if(args[0]==='git')calls++;return originalSpawn(...args);});syncBuiltinESMExports();
  try {
    const first=f.app.repositories(f.root,'task-one');
    assert.equal(calls,4,'one repository identity, one membership list, two checkout identities; evidence reuses the proven common directory');
    assert.equal(first.worktrees.find(member=>member.path===fs.realpathSync(linked))?.taskId,'task-one');
    assert.equal(CODE_HTTP_VALIDATORS.validate(CODE_HTTP_SCHEMAS.repositories.$id,first).valid,true,'internal observations do not leak into the response');
    f.git('switch','-c','catalog-new-branch');calls=0;
    const next=f.app.repositories(f.root,'task-one');assert.equal(calls,4);
    assert.equal(next.worktrees.find(member=>member.kind==='main')?.branch,'catalog-new-branch');
    f.catalog.repositories[0].source.path=linked;
    const selected=f.app.repositories(f.root);assert.equal(selected.repositories[0].location,fs.realpathSync(linked));
    assert.equal(selected.worktrees.find(member=>member.path===fs.realpathSync(linked))?.kind,'main');
  } finally {captureExec.mock.restore();captureSpawn.mock.restore();syncBuiltinESMExports();}
});

test('worker sourceControl batches multi-worktree verification and only re-reads invalidated worktrees', async t => {
  const f = fixture(t); f.write('a.ts', 'base\n'); f.commit('base');
  const linkedA = path.join(f.base, 'linked-a'), linkedB = path.join(f.base, 'linked-b');
  f.git('worktree', 'add', '-b', 'topic-a', linkedA);
  f.git('worktree', 'add', '-b', 'topic-b', linkedB);
  fs.writeFileSync(path.join(linkedA, 'a.ts'), 'dirty-a\n');
  const syncBaseline = f.app.sourceControl(f.root);
  const originalExecFile = childProcess.execFile, originalExecFileSync = childProcess.execFileSync;
  const gitCalls: string[][] = [];
  const captureExecFile = t.mock.method(childProcess, 'execFile', (...args: Parameters<typeof childProcess.execFile>) => {
    if (args[0] === 'git' && Array.isArray(args[1])) gitCalls.push(args[1]);
    return (originalExecFile as (...inner: Parameters<typeof childProcess.execFile>) => ReturnType<typeof childProcess.execFile>)(...args);
  });
  const captureExecFileSync = t.mock.method(childProcess, 'execFileSync', (...args: Parameters<typeof childProcess.execFileSync>) => {
    if (args[0] === 'git' && Array.isArray(args[1])) gitCalls.push(args[1]);
    return originalExecFileSync(...args);
  });
  syncBuiltinESMExports();
  try {
    const cold = await f.app.sourceControlInWorker(f.root, {}, []);
    assert.equal(CODE_HTTP_VALIDATORS.validate(CODE_HTTP_SCHEMAS.sourceControl.$id, cold).valid, true);
    const summarize = (result: typeof cold) => result.repositories[0].worktrees.map(member => ({
      id: member.worktreeId, branch: member.branch, status: member.status, paths: member.changes.map(file => file.path)
    }));
    assert.deepEqual(summarize(cold), summarize(syncBaseline));
    assert.equal(gitCalls.filter(args => args.includes('worktree') && args.includes('list')).length, 2);
    assert.equal(gitCalls.filter(args => args.includes('status')).length, 3);

    gitCalls.length = 0;
    fs.writeFileSync(path.join(linkedA, 'extra.ts'), 'new-a\n');
    const cached = cold.repositories[0].worktrees.filter(member => member.location !== fs.realpathSync(linkedA));
    assert.equal(cached.length, 2);
    const warm = await f.app.sourceControlInWorker(f.root, {}, cached);
    assert.equal(CODE_HTTP_VALIDATORS.validate(CODE_HTTP_SCHEMAS.sourceControl.$id, warm).valid, true);
    assert.equal(gitCalls.filter(args => args.includes('status')).length, 1);
    assert.equal(gitCalls.filter(args => args.includes('worktree') && args.includes('list')).length, 2);
    const warmA = warm.repositories[0].worktrees.find(member => member.location === fs.realpathSync(linkedA));
    assert.ok(warmA?.changes.some(file => file.path === 'extra.ts'));

    fs.rmSync(linkedB, { recursive: true, force: true });
    fs.mkdirSync(linkedB, { recursive: true });
    checkoutGit(linkedB, 'init');
    const displaced = await f.app.sourceControlInWorker(f.root, {}, warm.repositories[0].worktrees);
    const failedB = displaced.repositories[0].worktrees.find(member => member.location === fs.realpathSync(linkedB));
    assert.equal(failedB?.status, 'unavailable');
  } finally {
    captureExecFile.mock.restore();
    captureExecFileSync.mock.restore();
    syncBuiltinESMExports();
  }
});

test('light inventory avoids live clone reads; scoped scans revalidate registration and read only the target clone state', async t => {
  const f=fixture(t); f.write('a.txt','a'); f.commit('initial');
  let revision='one', parses=0, cloneFailed=false, drift=false;
  const cloneReads:string[]=[];
  const catalog={...f.catalog,repositories:[...f.catalog.repositories,{id:'other',name:'Other',code:'other',source:{type:'workspace',path:path.join(f.base,'other')}}]};
  const app=createCodeApplication({assetRegistration:()=>{parses++;return structuredClone(catalog);},assetCatalog:()=>{throw Error('unexpected broad live read');},
    assetCatalogVersion:()=>revision,resolveSourceRoot:(_root,source)=>source.path,readTaskScope:()=>({projects:[],services:[]}),readGitWorktreeEvidence:()=>null,
    repositoryCloneStatusForSource:(_root,id)=>{cloneReads.push(id);if(drift) revision='three';return {state:cloneFailed?'failed':null,diagnostic:null,startedAt:null};}});
  const inventory=app.sourceControlInventory(f.root);
  assert.deepEqual(inventory.repositories.map(item=>[item.id,item.fileCount,item.clone]),[['repo-one',null,null],['other',null,null]]);
  assert.equal(parses,1); assert.deepEqual(cloneReads,[]);
  assert.equal((await app.sourceControlInWorker(f.root,f.input)).repositories[0].status,'complete');
  assert.deepEqual(cloneReads,['repo-one','repo-one']); assert.equal(parses,1);
  cloneFailed=true;
  assert.equal((await app.sourceControlInWorker(f.root,f.input)).repositories[0].clone?.state,'failed');
  assert.deepEqual(cloneReads,['repo-one','repo-one','repo-one']); assert.equal(parses,1);
  cloneFailed=false; drift=true; revision='two';
  const changed=await app.sourceControlInWorker(f.root,f.input);
  assert.equal(changed.repositories[0].available,false);
  assert.ok(changed.diagnostics.some(item=>item.code==='code_worktree_identity_changed'));
  assert.equal(parses,2);
  drift=false; catalog.repositories[0].name='Changed';
  assert.equal(app.sourceControlInventory(f.root).repositories[0].name,'Changed'); assert.equal(parses,3);
});

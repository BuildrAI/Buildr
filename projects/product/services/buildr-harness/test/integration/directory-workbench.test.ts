import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HarnessDirectoryHost } from '../../src/application/directory-host.ts';
import { LocalWorkspaceAuthority } from '../../src/application/local-workspaces.ts';
import { createDirectoryWorkbench } from '../../src/application/directory-workbench.ts';
import { codeGitEnvironment } from '../../src/workbench/code-git-environment.ts';

test('directory files are independent of Git and stale writes cannot replace content', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harness-workbench-files-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'ordinary');fs.mkdirSync(dir);
  const filename=path.join(dir,'note.md');fs.writeFileSync(filename,'before\n');
  const guarded=path.join(dir,'AGENTS.md');fs.writeFileSync(guarded,'<!-- buildr:required begin -->\nprotected\n<!-- buildr:required end -->\n');
  const outside=path.join(root,'outside.txt');fs.writeFileSync(outside,'outside\n');
  if(process.platform!=='win32')fs.symlinkSync(outside,path.join(dir,'out'));
  const host=new HarnessDirectoryHost(path.join(root,'profile'));
  const scope=host.register(dir);
  const run=createDirectoryWorkbench(host);
  const call=async(operation:string,input={})=>await run(operation,{scopeId:scope.ref.id,scopeRevision:scope.revision,...input}) as any;
  assert.ok((await call('directory')).entries.some((item:{path:string})=>item.path==='note.md'));
  await assert.rejects(call('status'),{code:'code_checkout_unavailable'});
  await assert.rejects(call('directory',{rootPath:root}),{code:'agent_directory_workbench_input_invalid'});
  await assert.rejects(call('file',{path:'../outside.txt'}),{code:'code_path_forbidden'});
  if(process.platform!=='win32')await assert.rejects(call('file',{path:'out'}),{code:'code_path_forbidden'});
  const observe=(p:string)=>call('editor',{path:p});
  const save=(p:string,observation:any,content:string)=>call('save',{path:p,expectedFileId:observation.fileId,expectedSourceRevision:observation.sourceRevision,expectedRevision:observation.revision,content});
  const first=await observe('note.md');
  const saved=await save('note.md',first,'saved\n');assert.equal(saved.content,'saved\n');
  fs.writeFileSync(filename,'external\n');
  await assert.rejects(save('note.md',saved,'lost\n'),{code:'file_revision_conflict'});
  assert.equal(fs.readFileSync(filename,'utf8'),'external\n');
  await assert.rejects(save('AGENTS.md',await observe('AGENTS.md'),'overwritten\n'),{code:'file_managed_block_changed'});
  fs.renameSync(dir,dir+'-original');fs.mkdirSync(dir);fs.writeFileSync(filename,'replacement\n');
  await assert.rejects(call('file',{path:'note.md'}),{code:'agent_scope_binding_changed'});
  assert.equal(fs.readFileSync(filename,'utf8'),'replacement\n');
});

test('workspace directory lists only the requested filesystem level without spawning Git', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-workspace-list-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'workspace');
  const nested = path.join(root, 'repositories', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'readme.txt'), 'nested');
  execFileSync('git', ['-C', root, '-c', 'init.templateDir=', 'init', '-q'], { env: codeGitEnvironment() });
  const admin = path.join(root, 'relocated');
  execFileSync('git', ['init', '-q', '--bare', admin], { env: codeGitEnvironment() });
  if (process.platform !== 'win32') fs.symlinkSync(temp, path.join(root, 'outside'));
  const host = new HarnessDirectoryHost(path.join(temp, 'profile'));
  const scope = host.register(root);
  const run = createDirectoryWorkbench(host);
  const list = (relative: string) => run('directory', { scopeId: scope.ref.id, scopeRevision: scope.revision, path: relative }) as Promise<{ entries: { path: string }[] }>;
  const originalPath = process.env.PATH;
  const bin = path.join(temp, 'bin');
  fs.mkdirSync(bin);
  const probe = path.join(bin, 'called');
  if (process.platform !== 'win32') {
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\n: > "${0%/*}/called"\nexit 1\n', { mode: 0o700 });
    process.env.PATH = bin + path.delimiter + (originalPath ?? '');
  }
  try {
    const rootEntries = (await list('')).entries.map(item => item.path);
    assert.ok(rootEntries.includes('repositories'));
    assert.ok(!rootEntries.includes('nested') && !rootEntries.includes('.git'));
    assert.deepEqual((await list('repositories')).entries.map(item => item.path), ['repositories/nested']);
    assert.deepEqual((await list('repositories/nested')).entries.map(item => item.path), ['repositories/nested/readme.txt']);
    await assert.rejects(list('relocated/objects'), { code: 'code_path_forbidden' });
    await assert.rejects(list('.git'), { code: 'code_path_forbidden' });
    if (process.platform !== 'win32') await assert.rejects(list('outside'), { code: 'code_path_forbidden' });
    assert.equal(fs.existsSync(probe), false);
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
});

test('local Git workbench reads comparisons and commits only the staged tree', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harness-workbench-git-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'repo');fs.mkdirSync(dir);
  const git=(...args:string[])=>execFileSync('git',['-C',dir,...args],{env:codeGitEnvironment(),encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('-c','init.templateDir=','init','-q','-b','main');
  git('config','user.name','Workbench Fixture');git('config','user.email','workbench@example.invalid');git('config','commit.gpgSign','false');
  for(const name of ['take.txt','keep.txt'])fs.writeFileSync(path.join(dir,name),'base\n');
  git('add','--','take.txt','keep.txt');git('commit','-m','base');
  const original=git('rev-parse','HEAD');
  fs.writeFileSync(path.join(dir,'take.txt'),'selected\n');fs.writeFileSync(path.join(dir,'keep.txt'),'unselected\n');
  const host=new HarnessDirectoryHost(path.join(root,'profile'));
  const scope=host.register(dir);
  const run=createDirectoryWorkbench(host);
  const call=async(operation:string,input:object={})=>await run(operation,{scopeId:scope.ref.id,scopeRevision:scope.revision,...input}) as any;
  const first=await call('status');
  const target={repositoryId:first.repositoryId,worktreeId:first.worktreeId};
  const write=(state:any,action:string,input:object={})=>call('git-write',{worktreeId:state.worktreeId,action,expectedRevision:state.writeRevision,...input});
  assert.match((await call('diff',{...target,path:'take.txt',area:'unstaged'})).patch,/\+selected/);
  assert.equal((await call('history',target)).commits[0].hash,original);
  await assert.rejects(call('directory',{path:'.git'}),{code:'code_path_forbidden'});
  await write(first,'stage',{path:'take.txt'});
  assert.equal(git('diff','--cached','--name-only'),'take.txt');
  await assert.rejects(write(first,'stage',{path:'keep.txt'}),{code:'code_source_changed'});
  await write(await call('status'),'unstage',{path:'take.txt'});
  assert.equal(git('diff','--cached','--name-only'),'');
  await write(await call('status'),'stage',{path:'take.txt'});
  const stale=await call('status');
  git('add','--','keep.txt');
  await assert.rejects(write(stale,'commit',{message:'stale'}),{code:'code_source_changed'});
  await write(await call('status'),'unstage',{path:'keep.txt'});
  const receipt=await write(await call('status'),'commit',{message:'selected only'});
  assert.equal(receipt.hash,git('rev-parse','HEAD'));
  assert.equal(git('show','--format=','--name-only','HEAD'),'take.txt');
  assert.equal(git('show','HEAD:keep.txt'),'base');
  assert.equal(git('diff','--name-only'),'keep.txt');
  assert.equal(git('diff','--cached','--name-only'),'');
  assert.equal(git('remote'),'');
  assert.equal((await call('history',target)).commits[0].subject,'selected only');
  const child=path.join(dir,'child');fs.mkdirSync(child);const childScope=host.register(child);
  await assert.rejects(run('status',{scopeId:childScope.ref.id,scopeRevision:childScope.revision}),{code:'code_checkout_unavailable'});
  assert.deepEqual((await run('directory',{scopeId:childScope.ref.id,scopeRevision:childScope.revision}) as any).entries,[]);
});

test('local registered buildr workspace can be inspected in workbench without Development running', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-workbench-local-ws-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'data');
  const workDir = path.join(root, 'ws');
  fs.mkdirSync(path.join(workDir, '.buildr'), { recursive: true });
  const workspaceId = '66666666-6666-4666-8666-666666666666';
  fs.writeFileSync(path.join(workDir, '.buildr', 'workspace.yml'), `schemaVersion: buildr.workspace/v1\nid: ${workspaceId}\nname: 独立空间\n`);
  fs.writeFileSync(path.join(workDir, 'readme.txt'), 'hello standalone workbench\n');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'workspace-registry.json'), JSON.stringify({
    schemaVersion: 'buildr.local-workspace-registry/v1',
    roots: [workDir],
    lastOpenedRoot: workDir,
  }));

  const authority = new LocalWorkspaceAuthority(dataRoot);
  const scope = authority.resolveExecutionScope({ ref: { sourceId: 'buildr', id: workspaceId } })!;
  const run = createDirectoryWorkbench({
    resolveDirectory: () => ({ ...scope, name: '独立空间', selectedPath: workDir }),
  });
  const listing = await run('directory', { scopeId: workspaceId, scopeRevision: scope.revision }) as { entries: Array<{ path: string }> };
  assert.ok(listing.entries.some(item => item.path === 'readme.txt'));
  const file = await run('file', { scopeId: workspaceId, scopeRevision: scope.revision, path: 'readme.txt' }) as { content: string };
  assert.equal(file.content, 'hello standalone workbench\n');
});

test('directory discovery finds real nested repositories and linked checkouts without engineering registration', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harness-repositories-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const directory=path.join(root,'folder'), first=path.join(directory,'first'), second=path.join(directory,'second'), peer=path.join(root,'linked');
  const git=(where:string,...args:string[])=>execFileSync('git',['-C',where,...args],{env:codeGitEnvironment(),encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  for(const repo of [first,second]){
    fs.mkdirSync(repo,{recursive:true});
    git(repo,'-c','init.templateDir=','init','-q','-b','main');
    git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@example.invalid');git(repo,'config','commit.gpgSign','false');
    fs.writeFileSync(path.join(repo,'same.txt'),path.basename(repo)+'\n');git(repo,'add','same.txt');git(repo,'-c','core.hooksPath=/dev/null','commit','-qm','base');
  }
  git(first,'worktree','add','-qb','linked',peer);
  fs.writeFileSync(path.join(peer,'same.txt'),'linked checkout\n');
  fs.symlinkSync(peer,path.join(directory,'must-not-follow'),process.platform==='win32'?'junction':'dir');
  const host=new HarnessDirectoryHost(path.join(root,'profile'));
  const scope=host.register(directory);
  let opened:string|undefined;
  const run=createDirectoryWorkbench(host,async value=>{opened=value;return {requested:true};});
  const call=async(operation:string,input:object={})=>await run(operation,{scopeId:scope.ref.id,scopeRevision:scope.revision,...input}) as any;
  const catalog=await call('checkouts');
  assert.deepEqual(catalog.repositories.map((item:{path:string})=>item.path).sort(),['first','second']);
  const repo=catalog.repositories.find((item:{path:string})=>item.path==='first');
  const linked=repo.checkouts.members.find((member:{branch:string})=>member.branch==='linked');
  const main={repositoryPath:'first',checkoutId:repo.checkouts.defaultId};
  const selected={repositoryPath:'first',checkoutId:linked.id};
  const identity={repositoryId:repo.id,worktreeId:linked.id};
  assert.equal((await call('file',{...main,path:'same.txt'})).content,'first\n');
  assert.equal((await call('file',{...selected,path:'same.txt'})).content,'linked checkout\n');
  assert.match((await call('diff',{...selected,...identity,path:'same.txt',area:'unstaged'})).patch,/\+linked checkout/);
  await call('open-folder',{...selected,path:'same.txt'});
  assert.ok(opened);
  assert.equal(fs.realpathSync.native(opened),fs.realpathSync.native(peer));
  await assert.rejects(call('file',{...selected,repositoryPath:'second',path:'same.txt'}),{code:'code_worktree_identity_changed'});
  await assert.rejects(call('file',{...selected,repositoryPath:'../linked',path:'same.txt'}),{code:'code_path_forbidden'});
  await assert.rejects(call('file',{...selected,repositoryPath:'must-not-follow',path:'same.txt'}),{code:'code_worktree_identity_changed'});
  const branch=await call('branches',main);
  const occupied=branch.branches.find((item:{name:string})=>item.name==='linked');
  await assert.rejects(call('branch-switch',{...main,targetRef:occupied.ref,expectedTargetHash:occupied.hash,expectedRevision:branch.observedRevision}),{code:'code_branch_occupied'});
  git(first,'branch','next');
  const refreshed=await call('branches',main);
  const next=refreshed.branches.find((item:{name:string})=>item.name==='next');
  const switched=await call('branch-switch',{...main,targetRef:next.ref,expectedTargetHash:next.hash,expectedRevision:refreshed.observedRevision});
  assert.equal(switched.branch,'next');assert.equal(git(peer,'branch','--show-current'),'linked');
  const large=path.join(peer,'large.txt');fs.writeFileSync(large,'first segment\n'.repeat(450000));
  const start=await call('file',{...selected,path:'large.txt'});
  assert.equal(start.page.index,0);
  assert.equal((await call('file',{...selected,path:'large.txt',page:1,expectedRevision:start.revision})).page.index,1);
  fs.appendFileSync(large,'changed');
  await assert.rejects(call('file',{...selected,path:'large.txt',page:1,expectedRevision:start.revision}),{code:'code_file_changed'});
  fs.unlinkSync(large);
  const canonicalPeer=fs.realpathSync.native(peer);
  git(canonicalPeer,'restore','--worktree','--','same.txt');
  assert.equal(git(canonicalPeer,'status','--porcelain','--untracked-files=all'),'');
  git(fs.realpathSync.native(first),'worktree','remove',canonicalPeer);
  assert.equal(fs.existsSync(canonicalPeer),false);
  await assert.rejects(call('file',{...selected,path:'same.txt'}),{code:'code_worktree_identity_changed'});
  assert.equal((await call('file',{...main,path:'same.txt'})).content,'first\n');
});

test('standalone worktree management leaves the original checkout and branches intact', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harness-worktree-actions-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{env:codeGitEnvironment(),encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('-c','init.templateDir=','init','-q','-b','main');
  git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgSign','false');
  fs.writeFileSync(path.join(root,'.gitignore'),'.worktrees/\n*.ignored\n');git('add','.gitignore');git('-c','core.hooksPath=/dev/null','commit','-qm','base');
  const host=new HarnessDirectoryHost(path.join(root,'.git','fixture'));
  const scope=host.register(root), run=createDirectoryWorkbench(host);
  const call=async(operation:string,input:object={})=>await run(operation,{scopeId:scope.ref.id,scopeRevision:scope.revision,...input}) as any;
  const context=await call('worktree-context');assert.ok(context.removeReason);
  const added=await call('worktree-write',{action:'create',name:'new-tree',expectedRevision:context.revision});
  assert.equal(added.status,'succeeded');assert.equal(git('branch','--show-current'),'main');
  const selection={repositoryPath:'',checkoutId:added.checkoutId}, peer=path.join(root,'.worktrees','new-tree');
  const clean=await call('worktree-context',selection);assert.equal(clean.removeReason,null);
  fs.writeFileSync(path.join(peer,'keep.ignored'),'must preserve');
  await assert.rejects(call('worktree-write',{...selection,action:'remove',expectedRevision:clean.revision}),{code:'code_source_changed'});
  const dirty=await call('worktree-context',selection);assert.ok(dirty.removeReason);
  await assert.rejects(call('worktree-write',{...selection,action:'remove',expectedRevision:dirty.revision}),{code:'code_worktree_action_unavailable'});
  assert.equal(fs.readFileSync(path.join(peer,'keep.ignored'),'utf8'),'must preserve');
  fs.unlinkSync(path.join(peer,'keep.ignored'));
  const fresh=await call('worktree-context',selection);
  const removed=await call('worktree-write',{...selection,action:'remove',expectedRevision:fresh.revision});
  assert.equal(removed.status,'succeeded');assert.equal(fs.existsSync(peer),false);
  assert.equal(git('branch','--list','new-tree'),'new-tree');
});

test('Git topology changes on external branches and worktrees, not ordinary file writes', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-git-topology-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { env: codeGitEnvironment(), stdio: 'pipe' });
  git('-c', 'init.templateDir=', 'init', '-q', '-b', 'main');
  git('-c', 'user.name=Fixture', '-c', 'user.email=git@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'initial');
  const host = new HarnessDirectoryHost(path.join(root, 'profile'));
  const scope = host.register(dir);
  const run = createDirectoryWorkbench(host);
  const call = async (operation: string, input = {}) => await run(operation, { scopeId: scope.ref.id, scopeRevision: scope.revision, ...input }) as any;
  const catalog = await call('catalog');
  const topology = async () => (await call('git-topology', { repositoryPaths: catalog.topologyPaths })).revision;
  assert.ok(catalog.topologyRevision);
  assert.equal(await topology(), catalog.topologyRevision);
  fs.writeFileSync(path.join(dir, 'external.txt'), 'not part of topology');
  assert.equal(await topology(), catalog.topologyRevision);
  git('branch', 'background');
  const branch = await topology();
  assert.notEqual(branch, catalog.topologyRevision);
  const tree = path.join(root, 'checkout');
  git('worktree', 'add', tree, 'background');
  assert.notEqual(await topology(), branch);
  const refreshed = await call('catalog');
  assert.ok(refreshed.repositories[0].members.some((member: {branch:string}) => member.branch === 'background'));
  assert.equal(refreshed.topologyRevision, await topology());
  git('worktree', 'remove', tree);
  assert.equal(await topology(), branch);
  await assert.rejects(call('git-topology', { repositoryPaths: ['../outside'] }), { code: 'code_path_forbidden' });
});

test('repository inventory uses in-scope registrations and resumes ordinary shallow discovery without losing a page', async t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'harness-progressive-')));
  t.after(() => fs.rmSync(base,{recursive:true,force:true}));
  const {createDirectoryRepositoryDiscovery} = await import('../../src/application/directory-checkouts.ts');
  const root = path.join(base,'workspace');
  fs.mkdirSync(path.join(root,'.buildr'),{recursive:true});
  fs.mkdirSync(path.join(root,'repositories'));
  fs.writeFileSync(path.join(root,'.buildr/workspace.yml'),'schemaVersion: buildr.workspace/v1\nid: verified\n');
  fs.writeFileSync(path.join(root,'repositories/manifest.yml'),JSON.stringify({schemaVersion:'buildr.repositories/v1',repositories:{one:{workspaceId:'verified',name:'已登记',source:{path:'repositories/deep/repo'}},alpha:{workspaceId:'verified',code:'svc-alpha',name:'核心服务',source:{path:'repositories/svc-alpha'}},outside:{workspaceId:'verified',source:{path:'../escape'}}}}));
  const scope = {ref:{sourceId:'buildr',id:'verified'},rootPath:root,selectedPath:root,revision:'one'};
  let time = 1000;
  const discover = createDirectoryRepositoryDiscovery(() => time);
  const registered = discover(scope);
  assert.deepEqual(registered.repositories,[{path:'repositories/deep/repo',code:'repo',name:'已登记'},{path:'repositories/svc-alpha',code:'svc-alpha',name:'核心服务'}]);
  assert.equal(registered.registered,true); assert.ok(registered.nextCursor); assert.equal(registered.limited,false);
  const local = {...scope,ref:{sourceId:'harness-local',id:'local'}};
  for (const relative of ['shallow','group/deeper/repo']) {
    const dir = path.join(root,relative); fs.mkdirSync(dir,{recursive:true});
    execFileSync('git',['-C',dir,'-c','init.templateDir=','init','-q'],{env:codeGitEnvironment()});
  }
  const first = discover(local);
  assert.deepEqual(first.repositories,[{path:'shallow',code:'shallow',name:'shallow'}]); assert.equal(first.registered,false); assert.ok(first.nextCursor);
  assert.throws(() => discover(scope,first.nextCursor!), {code:'code_directory_discovery_expired'});
  const second = discover(local, first.nextCursor!);
  assert.deepEqual(second.repositories,[{path:'group/deeper/repo',code:'repo',name:'repo'}]);
  assert.equal(second.registered,false);
  assert.deepEqual(discover(local,first.nextCursor!), second);
  const run = createDirectoryWorkbench({resolveDirectory:() => local});
  const call = (operation:string,input={}) => run(operation,{scopeId:'local',scopeRevision:'one',...input}) as Promise<any>;
  assert.equal((await call('catalog',{repositoryPath:'group/deeper/repo'})).repositories[0].members[0].status,'clean');
  assert.equal((await call('catalog',{repositoryPath:'group/deeper/repo'})).repositories.length,1);
  await assert.rejects(call('catalog',{repositoryPath:'../escape'}),{code:'code_path_forbidden'});
  time += 6*60_000;
  assert.throws(() => discover(local,first.nextCursor!), {code:'code_directory_discovery_expired'});
});

test('async git identity, discovery artifact filtering, single-repo topologyRevision and explorer directory listing behave consistently', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-async-perf-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { localGitIdentity, localGitIdentityAsync } = await import('../../src/workbench/local-git.ts');

  const workspace = path.join(root, 'workspace');
  const serviceA = path.join(workspace, 'services', 'java-svc');
  const nestedRepo = path.join(serviceA, 'extra', 'nested');
  const plainDir = path.join(workspace, 'plain');
  fs.mkdirSync(serviceA, { recursive: true });
  fs.mkdirSync(nestedRepo, { recursive: true });
  fs.mkdirSync(plainDir, { recursive: true });

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { env: codeGitEnvironment(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  git(serviceA, '-c', 'init.templateDir=', 'init', '-q', '-b', 'main');
  git(serviceA, 'config', 'user.name', 'Perf Tester');
  git(serviceA, 'config', 'user.email', 'perf@example.invalid');
  git(serviceA, 'config', 'commit.gpgSign', 'false');
  fs.writeFileSync(path.join(serviceA, 'pom.xml'), '<project/>\n');
  fs.writeFileSync(path.join(serviceA, '.gitignore'), 'target/\n.idea/\nlogs/\n');
  git(serviceA, 'add', '.');
  git(serviceA, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'init java svc');

  // Create >2100 build/IDE directories inside target/.idea/logs that discovery must skip without truncation.
  for (let i = 0; i < 2120; i++) {
    fs.mkdirSync(path.join(serviceA, 'target', 'classes', `pkg_${i}`), { recursive: true });
  }
  fs.mkdirSync(path.join(serviceA, '.idea', 'modules'), { recursive: true });
  fs.mkdirSync(path.join(serviceA, 'logs', 'archive'), { recursive: true });

  git(nestedRepo, '-c', 'init.templateDir=', 'init', '-q', '-b', 'main');
  git(nestedRepo, 'config', 'user.name', 'Perf Tester');
  git(nestedRepo, 'config', 'user.email', 'perf@example.invalid');
  git(nestedRepo, 'config', 'commit.gpgSign', 'false');
  fs.writeFileSync(path.join(nestedRepo, 'readme.md'), 'nested\n');
  git(nestedRepo, 'add', '.');
  git(nestedRepo, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'init nested');

  // 1. localGitIdentity === localGitIdentityAsync and matching errors for subdir / non-git
  assert.deepEqual(await localGitIdentityAsync(serviceA), localGitIdentity(serviceA));
  await assert.rejects(() => localGitIdentityAsync(plainDir), (err: any) => err?.code === 'code_checkout_unavailable');
  await assert.rejects(() => localGitIdentityAsync(path.join(serviceA, 'extra')), (err: any) => err?.code === 'code_checkout_unavailable');

  // 2. Non-git workspace root with nested repositories: no 2048 truncation, root '' error does not null out topologyRevision
  const host = new HarnessDirectoryHost(path.join(root, 'profile'));
  const scope = host.register(workspace);
  const run = createDirectoryWorkbench(host);
  const call = (operation: string, input: object = {}) =>
    run(operation, { scopeId: scope.ref.id, scopeRevision: scope.revision, ...input }) as Promise<any>;

  const checkouts = await call('checkouts');
  assert.equal(checkouts.truncated, false);
  assert.deepEqual(checkouts.repositories.map((r: any) => r.path).sort(), ['services/java-svc', 'services/java-svc/extra/nested']);

  const fullCatalog = await call('catalog');
  assert.equal(fullCatalog.truncated, false);
  assert.ok(fullCatalog.topologyRevision);

  // 3. Single-repo catalog topologyRevision matches git-topology repositoryRevisions[0].revision
  const singleCatalog = await call('catalog', { repositoryPath: 'services/java-svc' });
  assert.equal(singleCatalog.repositories.length, 1);
  const topo = await call('git-topology', { repositoryPaths: ['services/java-svc'] });
  assert.equal(singleCatalog.topologyRevision, topo.repositoryRevisions[0].revision);

  // 4. Async directory listing works for both non-git root and git checkout (and still exposes ignored target when showIgnored=true)
  const rootListing = await call('directory', { path: '' });
  assert.ok(rootListing.entries.some((e: any) => e.path === 'plain' && e.kind === 'directory'));
  const svcRepo = singleCatalog.repositories[0];
  const hiddenDefault = await call('directory', { repositoryPath: 'services/java-svc', checkoutId: svcRepo.checkouts.defaultId, path: '' });
  assert.equal(hiddenDefault.entries.some((e: any) => e.path === 'target'), false);
  const shownIgnored = await call('directory', { repositoryPath: 'services/java-svc', checkoutId: svcRepo.checkouts.defaultId, path: '', showIgnored: true });
  assert.equal(shownIgnored.entries.some((e: any) => e.path === 'target'), true);
});

test('directory workbench ignores leftover REBASE_HEAD after rebase --skip while blocking active operations', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-workbench-rebase-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { env: codeGitEnvironment(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('-c', 'init.templateDir=', 'init', '-q', '-b', 'main');
  git('config', 'user.name', 'Workbench Rebase');
  git('config', 'user.email', 'rebase@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  fs.writeFileSync(path.join(repo, 'conflict.txt'), 'base\n');
  git('add', 'conflict.txt');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'base');
  git('switch', '-c', 'upstream');
  fs.writeFileSync(path.join(repo, 'conflict.txt'), 'upstream\n');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-am', 'upstream');
  git('switch', 'main');
  fs.writeFileSync(path.join(repo, 'conflict.txt'), 'local\n');
  const localCommit = (() => {
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-am', 'local');
    return git('rev-parse', 'HEAD');
  })();

  const host = new HarnessDirectoryHost(path.join(root, 'profile'));
  const scope = host.register(repo);
  const run = createDirectoryWorkbench(host);
  const call = (operation: string, input: object = {}) =>
    run(operation, { scopeId: scope.ref.id, scopeRevision: scope.revision, ...input }) as Promise<any>;

  // During an active rebase conflict, status and git-write must reject.
  assert.throws(() => git('rebase', 'upstream'));
  const activeStatus = await call('status');
  assert.equal(activeStatus.writeUnavailable, '当前位置有未结束的 Git 操作或冲突。');
  await assert.rejects(
    call('git-write', { worktreeId: activeStatus.worktreeId, action: 'stage', path: 'conflict.txt', expectedRevision: activeStatus.writeRevision }),
    { code: 'code_local_git_unavailable' },
  );

  // Finish with rebase --skip and ensure stale REBASE_HEAD does not block writes.
  git('rebase', '--skip');
  const gitDir = git('rev-parse', '--absolute-git-dir');
  fs.writeFileSync(path.join(gitDir, 'REBASE_HEAD'), localCommit + '\n');
  fs.writeFileSync(path.join(repo, 'after.txt'), 'after skip\n');

  const readyStatus = await call('status');
  assert.equal(readyStatus.writeUnavailable, null);
  await call('git-write', { worktreeId: readyStatus.worktreeId, action: 'stage', path: 'after.txt', expectedRevision: readyStatus.writeRevision });
  const commitStatus = await call('status');
  assert.equal(commitStatus.writeUnavailable, null);
  const committed = await call('git-write', { worktreeId: commitStatus.worktreeId, action: 'commit', message: 'commit with stale REBASE_HEAD', expectedRevision: commitStatus.writeRevision });
  assert.equal(committed.hash, git('rev-parse', 'HEAD'));

  fs.unlinkSync(path.join(gitDir, 'REBASE_HEAD'));
  fs.writeFileSync(path.join(repo, 'blocked.txt'), 'blocked\n');
  for (const [marker, isDir] of [
    ['rebase-merge', true],
    ['rebase-apply', true],
    ['MERGE_HEAD', false],
    ['CHERRY_PICK_HEAD', false],
    ['REVERT_HEAD', false],
    ['sequencer', true],
    ['BISECT_START', false],
  ] as const) {
    const markerPath = path.join(gitDir, marker);
    if (isDir) fs.mkdirSync(markerPath);
    else fs.writeFileSync(markerPath, localCommit + '\n');
    try {
      const blocked = await call('status');
      assert.equal(blocked.writeUnavailable, '当前位置有未结束的 Git 操作或冲突。', marker);
      await assert.rejects(
        call('git-write', { worktreeId: blocked.worktreeId, action: 'stage', path: 'blocked.txt', expectedRevision: blocked.writeRevision }),
        { code: 'code_local_git_unavailable' },
      );
    } finally {
      fs.rmSync(markerPath, { recursive: true, force: true });
    }
  }
});

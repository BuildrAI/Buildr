import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { AGENT_EXECUTION_CONTRACTS } from '../../src/index.ts';
import { computeAgentRuntimeDigest, prepareAgentRuntime, validateAgentRuntime } from '../../src/process/runtime-unit.ts';
import { writePrivate } from '../../src/process/ownership.ts';
import { materializeRuntimeObject, runtimeObjectUnreferenced } from '../../src/storage/runtime-objects.ts';
import { shareFixtureNode, withImmutableProcessInputs } from '../support/immutable-process-inputs.ts';
import { acquirePreparedProcessFixture, withPreparedProcessFixture } from '../support/prepared-process-fixture.ts';

test('prepared process fixture leases isolate mutation, reject seed pollution and clean after failure', { skip: process.platform === 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-fixture-isolation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packageRoot = packageInput(root), node = path.join(root, 'fixture-node');
  fs.writeFileSync(node, 'private fixture executable bytes');
  const producer = (dataRoot: string) => prepareAgentRuntime({ dataRoot, packageRoot, node, entry: 'build/entry.js' });
  let seedRoot = '', originalDigest = '';
  assert.throws(() => withPreparedProcessFixture(env => {
    seedRoot = env.BUILDR_AGENT_TEST_FIXTURE_ROOT!;
    const leftRoot = path.join(root, 'left'), rightRoot = path.join(root, 'right');
    const left = acquirePreparedProcessFixture(leftRoot, env), right = acquirePreparedProcessFixture(rightRoot, env);
    originalDigest = left.digest;
    assert.equal(left.digest, right.digest);
    assert.notEqual(left.directory, right.directory);
    assert.notEqual(fs.statSync(left.entry).ino, fs.statSync(right.entry).ino);
    assert.notEqual(fs.statSync(left.node).ino, fs.statSync(right.node).ino);
    fs.chmodSync(left.entry, 0o600); fs.writeFileSync(left.entry, 'changed private input');
    assert.throws(() => validateAgentRuntime(leftRoot, left), { code: 'agent_runtime_changed' });
    assert.doesNotThrow(() => validateAgentRuntime(rightRoot, right));
    fs.rmSync(leftRoot, { recursive: true, force: true });
    assert.doesNotThrow(() => validateAgentRuntime(rightRoot, right), 'peer cleanup cannot invalidate a lease');
    assert.throws(() => acquirePreparedProcessFixture(rightRoot, env), /already exists/);
    const seed = JSON.parse(fs.readFileSync(path.join(seedRoot, 'fixture.json'), 'utf8'));
    fs.chmodSync(seed.entry, 0o600); fs.writeFileSync(seed.entry, 'polluted seed');
    assert.throws(() => acquirePreparedProcessFixture(path.join(root, 'third'), env), { code: 'agent_runtime_changed' });
    throw new Error('fixture-run-failed');
  }, {}, producer), /fixture-run-failed/);
  assert.equal(fs.existsSync(seedRoot), false, 'producer cleanup also runs on an assertion failure');
  fs.writeFileSync(path.join(packageRoot, 'build/entry.js'), 'export const changed = true;\n');
  withPreparedProcessFixture(env => {
    const fresh = acquirePreparedProcessFixture(path.join(root, 'fresh'), env);
    assert.notEqual(fresh.digest, originalDigest, 'a new run must prepare current input, not adopt the old seed');
    return 0;
  }, {}, producer);
});

function packageInput(root: string, large=false) {
  const pkg=path.join(root,'package');fs.mkdirSync(path.join(pkg,'build'),{recursive:true});
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({type:'module'}));
  fs.writeFileSync(path.join(pkg,'build/entry.js'),'export {};\n');
  fs.writeFileSync(path.join(pkg,'build/runtime-contracts.json'),JSON.stringify({contracts:AGENT_EXECUTION_CONTRACTS,storageVersion:1,parallelCompatibility:3}));
  if (large) {
    fs.mkdirSync(path.join(pkg,'node_modules/dependency'),{recursive:true});
    fs.writeFileSync(path.join(pkg,'node_modules/dependency/data'),Buffer.alloc(3*1024*1024+13,7));
    fs.writeFileSync(path.join(pkg,'build/large'),Buffer.alloc(5*1024*1024+31,11));
  }
  return pkg;
}

test('bounded runtime hashing preserves the complete legacy digest and detects copied-node and tree tampering', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agent-runtime-digest-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const packageRoot=packageInput(root,true), node=path.join(root,'node-input'), dataRoot=path.join(root,'profile');
  fs.writeFileSync(node,Buffer.alloc(8*1024*1024+17,19));
  const entry='build/entry.js', names=['package.json',...fs.globSync('build/**/*',{cwd:packageRoot}),...fs.globSync('node_modules/**/*',{cwd:packageRoot})]
    .filter(name=>fs.statSync(path.join(packageRoot,name)).isFile()).sort();
  // Independent reference: the pre-optimization full-buffer algorithm and byte order.
  const expected=createHash('sha256');expected.update(JSON.stringify({entry,node:createHash('sha256').update(fs.readFileSync(node)).digest('hex')}));
  for(const name of names){expected.update(JSON.stringify([name,fs.statSync(path.join(packageRoot,name)).mode&0o111]));expected.update(fs.readFileSync(path.join(packageRoot,name)));}
  const runtime=prepareAgentRuntime({dataRoot,packageRoot,node,entry});
  assert.equal(runtime.digest,expected.digest('hex'));
  fs.writeFileSync(node,Buffer.alloc(9,23));
  fs.writeFileSync(path.join(packageRoot,'build/large'),'source was changed');
  assert.doesNotThrow(()=>validateAgentRuntime(dataRoot,runtime),'copy-on-write preserves independent retained bytes');
  if (process.getuid?.()!==0) assert.throws(()=>fs.writeFileSync(runtime.node,'blocked'),{code:process.platform==='win32'?'EPERM':'EACCES'});
  fs.chmodSync(runtime.node,0o700);fs.writeFileSync(runtime.node,'tampered');assert.throws(()=>validateAgentRuntime(dataRoot,runtime),{code:'agent_runtime_changed'});
  fs.writeFileSync(runtime.node,Buffer.alloc(8*1024*1024+17,19));
  fs.chmodSync(path.join(runtime.directory,'build/entry.js'),0o600);fs.writeFileSync(path.join(runtime.directory,'build/entry.js'),'tampered');assert.throws(()=>validateAgentRuntime(dataRoot,runtime),{code:'agent_runtime_changed'});
});

test('platform-native runtime entry paths use the same canonical digest',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agent-runtime-entry-path-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const packageRoot=packageInput(root),node=path.join(root,'node'),dataRoot=path.join(root,'profile');fs.writeFileSync(node,'test node');
  const portable=computeAgentRuntimeDigest({packageRoot,node,entry:'build/entry.js'});
  const native=computeAgentRuntimeDigest({packageRoot,node,entry:path.join('build','entry.js')});
  assert.equal(native,portable);
  const runtime=prepareAgentRuntime({dataRoot,packageRoot,node,entry:path.join('build','entry.js')});
  assert.doesNotThrow(()=>validateAgentRuntime(dataRoot,runtime));
});

test('Windows runtime object verification ignores nonrepresentable executable mode bits',{skip:process.platform!=='win32'},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agent-runtime-object-mode-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const serviceRoot=path.join(root,'agent-service'),source=path.join(root,'node');fs.mkdirSync(serviceRoot,{recursive:true});fs.writeFileSync(source,'test node');
  const target=materializeRuntimeObject(serviceRoot,source,0o100),directory=path.dirname(target),identity=path.basename(directory);
  assert.equal(runtimeObjectUnreferenced(directory,identity,{complete:true,objects:new Set()}),true);
});

test('test Node sharing keeps private paths, rejects mutation, survives peer cleanup and never links the installed executable', {skip:process.platform==='win32'}, ()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agent-runtime-inputs-')), packageRoot=packageInput(root);
  let inputRoot='';
  const result=withImmutableProcessInputs(env=>{
    inputRoot=env.BUILDR_AGENT_TEST_INPUT_ROOT!;
    try {
      const prepare=(name: string)=>prepareAgentRuntime({dataRoot:path.join(root,name),packageRoot,entry:'build/entry.js'});
      const first=shareFixtureNode(prepare('one'),env),second=shareFixtureNode(prepare('two'),env);
      assert.notEqual(first.node,second.node);assert.equal(fs.statSync(first.node).ino,fs.statSync(second.node).ino);
      assert.notEqual(fs.statSync(first.node).ino,fs.statSync(process.execPath).ino);
      assert.equal(fs.statSync(first.node).mode&0o222,0);
      if (process.getuid?.()!==0) assert.throws(()=>fs.writeFileSync(first.node,'must not write'),{code:'EACCES'});
      fs.rmSync(path.join(root,'one'),{recursive:true,force:true});
      assert.doesNotThrow(()=>validateAgentRuntime(path.join(root,'two'),second));
      const alternate=path.join(root,'alternate-node');fs.writeFileSync(alternate,'different node bytes');
      const separate=prepareAgentRuntime({dataRoot:path.join(root,'alternate'),packageRoot,entry:'build/entry.js',node:alternate});
      assert.equal(shareFixtureNode(separate,env),separate);assert.notEqual(fs.statSync(separate.node).ino,fs.statSync(second.node).ino);
      // Deliberate immutable-input violation must be rejected before replacing a private node.
      const seed=path.join(inputRoot,'node');fs.chmodSync(seed,0o700);
      const fd=fs.openSync(seed,'r+');try{fs.writeSync(fd,Buffer.from([0]),0,1,0);}finally{fs.closeSync(fd);}fs.chmodSync(seed,0o500);
      const third=prepare('three');assert.equal(third.digest,first.digest,'the installed executable was never linked or modified');
      assert.throws(()=>shareFixtureNode(third,env),/content changed/);
      assert.doesNotThrow(()=>validateAgentRuntime(path.join(root,'three'),third));
      return 0;
    } finally { fs.rmSync(root,{recursive:true,force:true}); }
  },{});
  assert.equal(result,0);assert.equal(fs.existsSync(inputRoot),false);
});


test('npm generated bin shims are not runtime inputs, while dependency and build links still fail closed',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'harness-npm-shims-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const pkg=packageInput(root),dataRoot=path.join(root,'profile'),node=path.join(root,'node');fs.writeFileSync(node,'test node');
  fs.mkdirSync(path.join(pkg,'node_modules/dependency'),{recursive:true});fs.writeFileSync(path.join(pkg,'node_modules/dependency/cli.js'),'export {};');
  fs.mkdirSync(path.join(pkg,'node_modules/.bin'));fs.symlinkSync('../dependency/cli.js',path.join(pkg,'node_modules/.bin/dependency'));
  const runtime=prepareAgentRuntime({dataRoot,packageRoot:pkg,node,entry:'build/entry.js'});assert.equal(fs.existsSync(path.join(runtime.directory,'node_modules/.bin')),false);assert.doesNotThrow(()=>validateAgentRuntime(dataRoot,runtime));
  fs.symlinkSync('cli.js',path.join(pkg,'node_modules/dependency/unsafe.js'));assert.throws(()=>prepareAgentRuntime({dataRoot,packageRoot:pkg,node,entry:'build/entry.js'}),{code:'agent_runtime_symlink'});fs.unlinkSync(path.join(pkg,'node_modules/dependency/unsafe.js'));
  fs.symlinkSync('../node_modules/.bin',path.join(pkg,'build/.bin'));assert.throws(()=>prepareAgentRuntime({dataRoot,packageRoot:pkg,node,entry:'build/entry.js'}),{code:'agent_runtime_symlink'});
});

test('retained runtime versions use one Node object and identical dependency inodes, retaining legacy manifests', t => {
  const dataRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-retained-runtime-')));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const pkg = path.join(dataRoot, 'package');
  const file = (name: string, content: string) => { fs.mkdirSync(path.dirname(name), { recursive: true }); fs.writeFileSync(name, content); };
  file(path.join(pkg, 'package.json'), '{"type":"module"}');
  file(path.join(pkg, 'build/runtime-contracts.json'), JSON.stringify({ contracts: AGENT_EXECUTION_CONTRACTS, storageVersion: 1 }));
  file(path.join(pkg, 'node_modules/example/index.js'), 'export const dependency = 1;');
  const node = path.join(dataRoot, 'fixture-node'); file(node, 'node-fixture'); fs.chmodSync(node, 0o700);
  file(path.join(pkg, 'build/entry.js'), 'export const version = 1;');
  const first = prepareAgentRuntime({ dataRoot, packageRoot: pkg, entry: 'build/entry.js', node });
  file(path.join(pkg, 'build/entry.js'), 'export const version = 2;');
  const second = prepareAgentRuntime({ dataRoot, packageRoot: pkg, entry: 'build/entry.js', node });
  assert.notEqual(first.node, second.node, 'legacy-compatible paths remain per version');
  assert.equal(fs.statSync(first.node).ino, fs.statSync(second.node).ino, 'Node paths share one physical inode');
  const left = fs.statSync(path.join(first.directory, 'node_modules/example/index.js')), right = fs.statSync(path.join(second.directory, 'node_modules/example/index.js'));
  assert.equal(left.ino, right.ino); assert.equal(left.dev, right.dev);
  assert.equal(left.mode & 0o222, 0, 'shared dependencies cannot be modified through a normal view');
  const manifestFile = path.join(first.directory, 'runtime.json'), manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const legacyNode = path.join(first.directory, path.basename(first.node));
  fs.unlinkSync(first.node); fs.copyFileSync(node, legacyNode); manifest.node = legacyNode;
  writePrivate(manifestFile, manifest);
  file(path.join(pkg, 'build/entry.js'), 'export const version = 1;');
  assert.equal(prepareAgentRuntime({ dataRoot, packageRoot: pkg, entry: 'build/entry.js', node }).node, manifest.node, 'old self-contained Node stays valid until safe migration');
});

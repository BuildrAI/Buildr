import test from 'node:test';
import assert from 'node:assert/strict';
import {canUseFiles, moduleDestination, moduleForPath, restoredTabs} from '../src/app/work-area.ts';

test('work area remembers the exact engineering object, never the location of a different workspace or module', () => {
  const article = {pathname:'/workspaces/a/articles', search:'?project=p', hash:'#intro', state:{resourceViews:['draft']}};
  assert.equal(moduleDestination('a','development',article),article);
  assert.deepEqual(moduleDestination('b','development',article), {pathname:'/workspaces/b/tasks'});
  assert.deepEqual(moduleDestination('a','explorer',article), {pathname:'/workspaces/a/code/explorer'});
  assert.deepEqual(moduleDestination('a','development',{pathname:'/workspaces/a/code/source-control'}), {pathname:'/workspaces/a/tasks'});
  assert.equal(moduleForPath('a','/workspaces/ab/code/explorer'),'development');
  assert.equal(moduleForPath('a','/workspaces/a/code/source-control'),'source-control');
  assert.equal(moduleDestination(null,'explorer',article),null);
  assert.equal(moduleDestination(null,'development',article).search,'?catalog=1');
});

test('reload validates module identities, preserves order, and never reopens a closed last tab over the launcher', () => {
  assert.deepEqual(restoredTabs(['unknown','explorer','explorer',null,'toString'],'a','development','module'),['explorer','development']);
  assert.deepEqual(restoredTabs(['explorer','source-control'],null,'development','module'),['development']);
  assert.deepEqual(restoredTabs(null,'a','explorer','launcher'),[]);
  assert.deepEqual(restoredTabs(null,'a','development','assistant'),[]);
  assert.deepEqual(restoredTabs(['explorer'],'a','development','assistant'),['explorer']);
});

test('only a concrete workspace can supply files; a different active conversation is not the source', () => {
  assert.equal(canUseFiles(null,undefined,false),false);
  assert.equal(canUseFiles('a','b',true),false);
  assert.equal(canUseFiles('a','a',true),true);
  assert.equal(canUseFiles('a',undefined,true),true);
  assert.equal(canUseFiles('b','a',false),true);
});

import {adjacentModule, launcherAddress} from '../src/app/work-area.ts';
test('close selects the next accessible tab, then the previous, then no module', () => {
  const tabs = ['development','explorer','source-control'];
  assert.equal(adjacentModule(tabs,'explorer',()=>true),'source-control');
  assert.equal(adjacentModule(tabs,'explorer',id=>id==='development'),'development');
  assert.equal(adjacentModule(tabs,'development',()=>false),undefined);
});
test('explicit web addresses are distinct from filenames and unsafe addresses', () => {
  assert.equal(launcherAddress(' https://example.org '),'https://example.org/');
  assert.equal(launcherAddress('http://localhost:8080/test'),'http://localhost:8080/test');
  assert.equal(launcherAddress('src/app.ts'),undefined);
  for (const value of ['javascript:alert(1)','file:///a','https://','https://a:b@example.org']) assert.equal(launcherAddress(value),null);
});

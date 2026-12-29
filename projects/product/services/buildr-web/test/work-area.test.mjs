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
  assert.deepEqual(restoredTabs(['unknown','explorer','explorer',null,'toString'],'a','development',false),['explorer','development']);
  assert.deepEqual(restoredTabs(['explorer','source-control'],null,'development',false),['development']);
  assert.deepEqual(restoredTabs(null,'a','explorer',true),[]);
});

test('only a concrete workspace can supply files; a different active conversation is not the source', () => {
  assert.equal(canUseFiles(null,undefined,false),false);
  assert.equal(canUseFiles('a','b',true),false);
  assert.equal(canUseFiles('a','a',true),true);
  assert.equal(canUseFiles('a',undefined,true),true);
  assert.equal(canUseFiles('b','a',false),true);
});

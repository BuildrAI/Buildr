import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';

registerHooks({resolve(specifier, context, next) {
  if (context.parentURL?.includes('/lib/reload-view.ts')) {
    const stub = specifier === 'react' ? 'export const useLayoutEffect=fn=>fn(), useState=fn=>[fn()]' :
      specifier === 'react-router-dom' ? 'export const useLocation=()=>globalThis.route' : null;
    if (stub) return {url:'data:text/javascript,'+encodeURIComponent(stub),shortCircuit:true};
  }
  return next(specifier,context);
}});

test('同页快照只恢复当前标签的准确历史项，不覆盖新导航，存储不可用不影响页面', async t => {
  const current = {key:'a',pathname:'/tasks',search:'?q=test',hash:'#x'};
  let encoded, hide, type='reload', version=0;
  const globals = {window:{location:current,history:{state:{key:'a'}},addEventListener:(_,fn)=>{hide=fn;}},
    route:current,document:{querySelector:()=>null},performance:{getEntriesByType:()=>[{type}]},
    sessionStorage:{getItem:()=>encoded,removeItem:()=>{encoded=undefined;},setItem:(_,data)=>{encoded=data;}}};
  for (const [key,value] of Object.entries(globals)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
    t.after(()=>old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  const load=()=>import('../src/lib/reload-view.ts?test='+version++);
  const first=await load();
  first.useReloadView('selection',()=>false);
  globalThis.route={...current,pathname:'/other'};
  first.useReloadView('selection',()=> 'background');
  hide();
  const snapshot=encoded;
  assert.ok(!snapshot.includes('background'));
  globalThis.route=current;
  const read=async()=> (await load()).useReloadField('selection',true)[0];
  assert.equal(await read(),false);
  assert.equal(await read(),true);
  encoded=snapshot;window.history.state.key='b';assert.equal(await read(),true);
  encoded=snapshot;window.history.state.key='a';type='navigate';assert.equal(await read(),true);
  encoded='{';assert.equal(await read(),true);
  globalThis.sessionStorage=null;assert.equal(await read(),true);assert.doesNotThrow(hide);
});

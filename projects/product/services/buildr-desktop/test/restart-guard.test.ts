import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {inspectPage} from '../restart-guard.ts';

function page(values: Record<string, string> = {}) {
  const window = new EventTarget();
  const field = {value: 'default', matches: () => false, closest: (selector: string) => selector.startsWith('input') ? field : null};
  let edit: (event: unknown) => void;
  const document = {
    readyState: 'complete',
    querySelectorAll: () => [field],
    addEventListener: (name: string, callback: typeof edit) => { if (name === 'beforeinput') edit = callback; },
  };
  const sessionStorage = {
    length: Object.keys(values).length,
    key: (i: number) => Object.keys(values)[i],
    getItem: (key: string) => values[key],
  };
  const context = vm.createContext({window, document, sessionStorage, Event, WeakMap});
  vm.runInContext(fs.readFileSync(new URL('../dev-edits.cjs', import.meta.url), 'utf8'), context);
  return {window, document, field, type: () => edit({target: field, isTrusted: true}),
    check: (restart = true) => vm.runInContext(`(${inspectPage})(${restart})`, context)};
}

test('pre-filled fields, search, edits and undo', () => {
  const p = page();
  assert.equal(p.check(), null);
  p.field.matches = () => true;
  p.type();
  p.field.value = 'search';
  assert.equal(p.check(), null);
  p.field.matches = () => false;
  p.type();
  p.field.value = '';
  assert.equal(p.check(), 'form');
  p.field.value = 'search';
  assert.equal(p.check(), null);
});

test('editor veto and loading stay distinct', () => {
  const p = page();
  p.window.addEventListener('beforeunload', event => event.preventDefault());
  assert.equal(p.check(), 'editor');
  p.document.readyState = 'loading';
  assert.equal(p.check(), 'loading');
});

test('only restart loses session drafts, including other conversations and attachments', () => {
  const conversation = 'buildr.agent-conversation.draft:p:new';
  const attachments = 'buildr.agent-conversation.attachments:p';
  const assistant = 'buildr.assistant.draft.v1p';
  assert.equal(page({[conversation]: '{"workspaceId":"w","text":""}', [conversation+':migrated']: 'true',
    [attachments]: '{"x":[]}', [assistant]: '{"text":"","files":[],"reply":{}}'}).check(), null);
  assert.equal(page({[conversation]: 'legacy'}).check(), 'conversation');
  assert.equal(page({[conversation]: '{"text":"msg"}'}).check(), 'conversation');
  assert.equal(page({[attachments]: '{"x":[{}]}'}).check(), 'conversation');
  const p = page({[assistant]: '{"text":"draft"}'});
  assert.equal(p.check(), 'assistant');
  assert.equal(p.check(false), null);
  assert.equal(page({'buildr.assistant.discussion.draft.v1:p': '{"files":[{}]}'}).check(), 'discussion');
});

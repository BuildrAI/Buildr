import assert from 'node:assert/strict';
import test from 'node:test';
import { interactionPolicy, blocksExecution } from '../../src/domain/interaction-policy.ts';
import { apply, inject } from '../../src/executors/dsh/interaction-plugin.ts';
import { createCodexExecutor } from '../../src/executors/codex/index.ts';
import { createDshExecutor, dshInstructions } from '../../src/executors/dsh/index.ts';
import { createQoderExecutor } from '../../src/executors/qoder/index.ts';

test('all built-in executors declare the same Buildr-owned interaction contract', () => {
  for (const create of [createCodexExecutor, createDshExecutor, createQoderExecutor]) {
    assert.equal(create().descriptor.capabilities.interaction?.policy, interactionPolicy.version);
  }
});

test('shared work instructions require visible pre-tool intent, grouped by purpose rather than every call', () => {
  const instructions = interactionPolicy.instructions;
  assert.match(instructions, /工具执行前[^。\n]*用户可见[^。\n]*做什么及其目的[^。\n]*再调用工具/);
  assert.match(instructions, /同一目的[^。\n]*连续工具调用[^。\n]*共用一次说明/);
  assert.match(instructions, /阶段或执行方向发生变化时[^。\n]*先更新说明再继续/);
  assert.match(instructions, /说明使用用户的语言[^。\n]*不以内部思考代替/);
  assert.match(instructions, /不机械复述工具名称[^。\n]*不把说明变成等待用户批准/);
});

test('legacy questions block, explicit non-blocking questions do not, approvals cannot bypass', () => {
  assert.equal(blocksExecution({ kind: 'question' }), true);
  assert.equal(blocksExecution({ kind: 'question', blocking: false }), false);
  assert.equal(blocksExecution({ kind: 'approval', blocking: false }), true);
});

test('DSH registers the common instruction as an additional native section, not a complete replacement', () => {
  const sections: any[] = [];
  assert.deepEqual(inject, ['systemPrompt']);
  apply({ systemPrompt: { getSectionOrder: () => 10200, section: (section: any) => sections.push(section) } }, { instructions: interactionPolicy.instructions });
  assert.equal(sections.length, 1);
  assert.equal(sections[0].text, interactionPolicy.instructions);
  assert.equal(sections[0].order, 10201);
  assert.equal(sections[0].interpolate, false);
  assert.notEqual(sections[0].complete, true);
});

import {coreInteractionPolicy,defaultSystemPrompt,composeInteractionPolicy} from '../../src/domain/interaction-policy.ts';
import {DEFAULT_SYSTEM_PROMPT_TEXT} from '../../src/domain/system-prompt.ts';
import {createClaudeExecutor} from '../../src/executors/claude/index.ts';
import {createQoderCnExecutor} from '../../src/executors/qoder-cn/index.ts';
import {createAntigravityExecutor} from '../../src/executors/antigravity/index.ts';

test('the default editable prompt appends without replacing the core or losing completeness requirements',()=>{
  assert.ok(interactionPolicy.instructions.startsWith(coreInteractionPolicy.instructions));
  assert.equal(interactionPolicy.instructions.split(DEFAULT_SYSTEM_PROMPT_TEXT).length,2);
  assert.match(DEFAULT_SYSTEM_PROMPT_TEXT,/回复、进展和文档默认用简体中文/);
  assert.match(DEFAULT_SYSTEM_PROMPT_TEXT,/内部排查与推演不发成可见消息/);
  assert.match(DEFAULT_SYSTEM_PROMPT_TEXT,/阶段变化时简短说明[^。\n]*不逐步播报操作/);
  assert.match(DEFAULT_SYSTEM_PROMPT_TEXT,/不罗列文件路径[^。\n]*必需的链接与操作信息照常提供[^。\n]*保持准确/);
  assert.match(DEFAULT_SYSTEM_PROMPT_TEXT,/简洁只约束表达[^。\n]*重要风险、失败、不确定性和待决定事项须如实讲清影响/);
  assert.equal(composeInteractionPolicy(coreInteractionPolicy,{...defaultSystemPrompt,enabled:false}).instructions,coreInteractionPolicy.instructions);
  const literal='Literal {{cwd}} and <instructions> remain user-authored text';
  assert.ok(composeInteractionPolicy(coreInteractionPolicy,{...defaultSystemPrompt,text:literal}).instructions.endsWith(literal));
});

test('all six built-in adapters declare native append support; handshake may narrow runtime support',()=>{
  for(const create of [createCodexExecutor,createDshExecutor,createQoderExecutor,createClaudeExecutor,createQoderCnExecutor,createAntigravityExecutor])assert.equal(create().descriptor.capabilities.systemPrompt?.append,true);
});

test('only DSH adds shell rules; no compulsory recap with or without a custom prompt', () => {
  for (const enabled of [false,true]) {
    const shared = composeInteractionPolicy(coreInteractionPolicy,{...defaultSystemPrompt,enabled,text:'自定义正文'}).instructions;
    assert.doesNotMatch(shared,/DSH|timeoutMs|run_in_background|中途已说明|最终答复时/);
    for (const text of [shared,dshInstructions(shared)]) {
      assert.equal(text.includes('自定义正文'),enabled);
      assert.match(text,/普通补充不撤销原要求/);
      assert.match(text,/未知副作用不重放/);
      assert.match(text,/后台作业/);
      assert.match(text,/未完成或未确认事项和原因/);
    }
    assert.match(dshInstructions(shared),/timeoutMs.*run_in_background.*jobId/);
    assert.ok(dshInstructions(shared).endsWith(shared));
  }
});

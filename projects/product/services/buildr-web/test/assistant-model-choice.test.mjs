import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseAssistantModel, assistantModelIssue} from '../src/features/workbench/assistant/model-choice.ts';
import {modelRoutes} from '../../buildr-harness-web/src/lib/model-routes.ts';

const codex = {id:'codex'}, google = {id:'antigravity'};
const gemini = {id:'g::gemini',modelId:'gemini',identity:'g',provider:'native-antigravity',chat:true};
const prior = {model:'o::gpt',identity:'o',connection:'codex',effort:'max',serviceTier:'priority'};

test('switching from Codex uses only Gemini routes, not old options or an incompatible request', () => {
  const row = {...gemini, executors:modelRoutes(gemini,[codex,google])};
  const choice = chooseAssistantModel(row,prior);
  assert.deepEqual(choice,{model:row.id,identity:'g',connection:'antigravity',serviceTier:undefined});
  assert.equal(chooseAssistantModel(row,prior,'codex'),undefined);
  assert.equal(chooseAssistantModel({id:prior.model,identity:'o',executors:[codex]},choice).connection,'codex');
});

test('a missing route does not prevent model selection or retain Codex; direct chat still works', () => {
  const row = {...gemini,executors:[],chat:false,issue:'不可发送',routeIssue:'此模型需要 Antigravity，请检查连接后刷新模型。'};
  const choice = chooseAssistantModel(row,prior);
  assert.equal(choice.model,row.id);
  assert.equal(choice.connection,undefined);
  for(const execution of [true,false]) assert.match(assistantModelIssue(row,execution),/Antigravity/);
  assert.equal(assistantModelIssue({provider:'openai',chat:true,executors:[]},false),undefined);
  assert.equal(chooseAssistantModel({...gemini,executors:[google]},choice).connection,'antigravity');
});

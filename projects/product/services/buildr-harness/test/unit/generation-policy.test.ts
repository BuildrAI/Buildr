import assert from 'node:assert/strict';
import test from 'node:test';
import { generationPolicy } from '../../src/model-access/generation-policy.ts';
const model = { available: true, provider: 'future', modelId: 'm', images: true } as any;
const route = { id: 'runtime', enabled: true, configPath: 'fixture', capabilities: {
  text: true, restrictedSessions: { providers: ['future'], steer: true },
} } as any;
const input = { session: true, images: false };
test('未知品牌按组合能力协商，图片降到无工具，禁用与错误身份不换连接', () => {
  const policy = generationPolicy(model, [route]);
  assert.equal(policy.resolve('runtime', input).mode, 'restricted');
  assert.equal(policy.resolve('runtime', input).steer, true);
  assert.equal(policy.resolve('runtime', {...input, images:true}).mode, 'tool-free');
  assert.equal(policy.resolve('other', input).mode, 'unavailable');
  assert.equal(generationPolicy({...model, enabled:false}, [route]).resolve('runtime',input).mode,'unavailable');
  assert.equal(generationPolicy({...model, provider:'other'}, [route]).resolve('runtime', input).steer,false);
});
test('模型限定由 Harness 提供，UI 无需匹配品牌', () => {
  const google = {...model, modelId:'gemini-2'};
  assert.equal(generationPolicy(google, [route]).resolve(undefined,input).mode,'unavailable');
  const native = {...google, provider:'native-antigravity', sharing:{kind:'executor-exclusive',executors:['antigravity']}};
  assert.match(generationPolicy(native).routeIssue!,/Antigravity/);
  assert.equal(generationPolicy(native,[{...route,id:'antigravity'}]).resolve('antigravity',input).mode,'tool-free');
});

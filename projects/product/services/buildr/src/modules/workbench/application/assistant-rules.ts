import fs from 'node:fs';
import { resolveProductResource } from '../../../infrastructure/product-resources/index.ts';

function ruleError(message: string) {
  return Object.assign(new Error(message), {
    code: 'development_workbench_assistant_invalid',
    status: 500,
  });
}

export function loadAssistantRule(name: string): string {
  if (!/^[a-z0-9][a-z0-9-]*\.md$/.test(name)) {
    throw ruleError(`内置助手规则名称无效：${name}`);
  }
  let file: string;
  try {
    file = resolveProductResource(`product/resources/runtime/assistant/${name}`);
  } catch (error) {
    throw ruleError(`内置助手规则资源不可用（${name}）：${error instanceof Error ? error.message : String(error)}`);
  }
  let content: string;
  try {
    content = fs.readFileSync(file, 'utf8').trim();
  } catch (error) {
    throw ruleError(`内置助手规则资源读取失败（${name}）：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!content) {
    throw ruleError(`内置助手规则资源为空：${name}`);
  }
  return content;
}

export const loadGoalCloseoutRules = () => loadAssistantRule('goal-closeout.md');
// Routing does not choose a verdict. Keep the evidence protocol out of the chat window.
export const loadGoalRoutingRules = () => loadGoalCloseoutRules().split('### 整体复核')[0]!;
export const loadTaskCloseoutRules = () => loadAssistantRule('task-closeout.md');

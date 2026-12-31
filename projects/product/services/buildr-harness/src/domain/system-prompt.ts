import { createHash } from 'node:crypto';
import type { HarnessSystemPrompt } from '../contracts.ts';

export const DEFAULT_SYSTEM_PROMPT_TEXT = '';
export const systemPromptDigest = (value: {enabled:boolean;text:string}) => 'sha256-' + createHash('sha256').update(JSON.stringify([value.enabled,value.text])).digest('hex');
export const defaultSystemPrompt: HarnessSystemPrompt = {
  name: 'Buildr Harness 系统提示词', enabled: true, text: DEFAULT_SYSTEM_PROMPT_TEXT,
  revision: systemPromptDigest({enabled:true,text:DEFAULT_SYSTEM_PROMPT_TEXT}), defaultText: DEFAULT_SYSTEM_PROMPT_TEXT,
};
export function composeInteractionPolicy(base: {version:'buildr-interaction/v1';instructions:string}, prompt = defaultSystemPrompt) {
  return { ...base, instructions: base.instructions + (prompt.enabled && prompt.text ? '\n\n# Buildr Harness 系统提示词\n' + prompt.text : '') };
}

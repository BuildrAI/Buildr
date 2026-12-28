import type { AgentOperations } from '@buildr-ai/buildr-harness';
import { requireThat } from './assistant.ts';

// Enumerable symbol survives object spread, but not JSON or a restart. Never
// trust a role, model-produced field or persisted message as a write permit.
const proof = Symbol('answer');
const issued = new WeakMap<object, string>();
export type Answer = { role: 'assistant'; text: string; [proof]: object };
type Generate = AgentOperations['models']['generate'];

export async function requestGeneration(models: {generate: Generate}, request: Parameters<Generate>[0]) {
  const raw = await models.generate(request);
  const answer = request.conversationId === `assistant:answer:${request.runId}`;
  return { raw, reply(): Answer {
    requireThat(answer, '只有答复会话可以生成主聊回答。');
    const value = raw.trim();
    const clean = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    let text = value;
    if (/^\{/.test(clean)) {
      const parsed = JSON.parse(clean);
      text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    }
    requireThat(text && text !== '-', '没有取得有效答复。');
    const token = {};
    issued.set(token, text);
    return { role: 'assistant', text, [proof]: token };
  }};
}

export function checkAnswer(note: { role?: string; text: string; [proof]?: object }) {
  if (note.role === 'assistant') {
    const token = note[proof];
    requireThat(token && issued.get(token) === note.text, '助手正文必须来自答复会话。');
  }
}

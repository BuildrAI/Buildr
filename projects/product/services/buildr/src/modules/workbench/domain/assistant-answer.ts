import type { AgentOperations } from '@buildr-ai/buildr-harness';
import { requireThat } from './assistant.ts';

// Enumerable symbol survives object spread, but not JSON or a restart. Never
// trust a role, model-produced field or persisted message as a write permit.
const proof = Symbol('answer');
type Binding = { goal: string; task: string };
const issued = new WeakMap<object, { text: string; binding?: Binding }>();
export type Answer = { role: 'assistant'; text: string; [proof]: object };
type Generate = AgentOperations['models']['generate'];

function issue(text: string, binding?: Binding): Answer {
  const token = {};
  issued.set(token, { text, binding });
  return { role: 'assistant', text, [proof]: token };
}

export async function requestGeneration(
  models: { generate: Generate },
  request: Parameters<Generate>[0],
  receipt?: Binding,
  lookup = false,
) {
  const raw = await models.generate(request);
  const answer = request.conversationId === `assistant:answer:${request.runId}`;
  return {
    raw,
    lookupReply():Answer|undefined {
      if (!lookup || request.conversationId!==`assistant:decision:${request.runId}` || receipt) return;
      const data=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
      const text=data?.lookupAnswer;
      if (typeof text==='string' && text.trim() && text.length<=8000 && Object.keys(data).length===1) return issue(text.trim());
    },
    receiptReply(kind: 'result' | 'milestone'): Answer | undefined {
      // Only the V2 receipt caller supplies this host-side binding. Never accept
      // a text argument here or issue a permit from the public chat history.
      if (!receipt || request.conversationId !== `assistant:decision:${request.runId}`) return;
      const data = JSON.parse(
        raw
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, ''),
      );
      if (data?.publish !== kind || typeof data.summary !== 'string') return;
      const text = data.summary.trim();
      if (!text || text === '-' || text.includes(receipt.task) || text.includes(receipt.goal)) return;
      if (
        kind === 'milestone'
          ? data.verdict !== 'follow'
          : !['deliver', 'archive', 'wait', 'finish'].includes(data.verdict)
      )
        return;
      return issue(text, receipt);
    },
    reply(): Answer {
      requireThat(answer, '只有答复会话可以生成主聊回答。');
      const value = raw.trim();
      const clean = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      let text = value;
      if (/^\{/.test(clean)) {
        const parsed = JSON.parse(clean);
        text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      }
      requireThat(text && text !== '-', '没有取得有效答复。');
      return issue(text);
    },
  };
}

export function checkAnswer(note: { role?: string; goal?: string; task?: string; text: string; [proof]?: object }) {
  if (note.role === 'assistant') {
    const token = note[proof];
    const value = token && issued.get(token);
    requireThat(value && value.text === note.text, '助手正文必须来自答复会话或可公开的复核结果。');
    const binding = value.binding;
    requireThat(!binding || (binding.goal === note.goal && binding.task === note.task), '复核答复归属不符。');
  }
}

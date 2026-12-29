import { ModelAccessError, type ProtocolJson } from './contracts.ts';

// This lease belongs only to an auxiliary native thread. Do not trust the
// executor's configured tool set: a new program may add more built-ins.
export function withoutTools(body: ProtocolJson) {
  body.tools = [];
  delete body.tool_choice;
  delete body.parallel_tool_calls;
  delete body.functions;
  delete body.function_call;
}

function invalid(): never {
  throw new ModelAccessError('model_restricted_output', '受限会话只接受文本结果。', 409);
}
function checkItem(item: any) {
  if (!item || !['message', 'reasoning', 'compaction'].includes(item.type)) invalid();
  if (
    item.type === 'message' &&
    (item.role !== 'assistant' ||
      !Array.isArray(item.content) ||
      item.content.some((part: any) => !['output_text', 'refusal'].includes(part?.type)))
  )
    invalid();
}

/** Never forward a partial, not-yet-validated SSE frame to the native process. */
export function restrictedResponse(source: Response): Response {
  if (!source.body || !source.headers.get('content-type')?.includes('text/event-stream')) {
    void source.body?.cancel().catch(() => {});
    invalid();
  }
  let buffer = '';
  const encoder = new TextEncoder();
  const stream = source.body.pipeThrough(new TextDecoderStream()).pipeThrough(
    new TransformStream<string, Uint8Array>({
      transform(chunk, next) {
        buffer += chunk;
        let match;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          const data = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5))
            .join('\n')
            .trim();
          if (!data || data === '[DONE]') continue;
          const event = JSON.parse(data);
          // Codex interleaves transport metadata with Responses events. Discard
          // the entire frame: no metadata, nested actions or raw payload goes to the agent.
          if (event.type === 'codex.response.metadata' || event.type === 'response.metadata' || event.type === 'codex.rate_limits') continue;
          if (
            !/^response\.(?:created|queued|in_progress|completed|failed|incomplete|(?:output_item|content_part|reasoning_summary_part)\.(?:added|done)|(?:output_text|refusal|reasoning_text|reasoning_summary_text)\.(?:delta|done))$/.test(
              event.type,
            )
          )
            invalid();
          if (event.item || event.type.startsWith('response.output_item.')) checkItem(event.item);
          for (const item of event.response?.output ?? []) checkItem(item);
          next.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
        }
        if (buffer.length > 8 * 1024 * 1024) invalid();
      },
      flush() {
        if (buffer.trim()) invalid();
      },
    }),
  );
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

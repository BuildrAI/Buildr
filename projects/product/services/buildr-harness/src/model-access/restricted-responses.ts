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
export function restrictedResponse(source: Response, discard: readonly string[] = [],
  observe?: { firstText(): void; completed(usage?: unknown): void }): Response {
  if (!source.body || !source.headers.get('content-type')?.includes('text/event-stream')) {
    void source.body?.cancel().catch(() => {});
    invalid();
  }
  let buffer = '';
  let completed = false;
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
          // Discard metadata wholesale, never pass through its nested payload.
          if (discard.includes(event.type)) continue;
          if (
            !/^response\.(?:created|queued|in_progress|completed|failed|incomplete|(?:output_item|content_part|reasoning_summary_part)\.(?:added|done)|(?:output_text|refusal|reasoning_text|reasoning_summary_text)\.(?:delta|done))$/.test(
              event.type,
            )
          )
            invalid();
          if (event.item || event.type.startsWith('response.output_item.')) checkItem(event.item);
          for (const item of event.response?.output ?? []) checkItem(item);
          if (event.type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta.trim())
            observe?.firstText();
          // Native consumers may close as soon as this frame is delivered.
          if (!completed && event.type === 'response.completed' && event.response?.status === 'completed') {
            completed = true;
            observe?.completed(event.response.usage);
          }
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

// A native turn may span several provider requests (including a steer). Keep
// only the provider's counters, never the frame, token estimates or thread totals.
export function restrictedUsage() {
  let input = 0, output = 0, cached = 0;
  let completeInput = true, completeOutput = true, completeCache = true;
  return {
    record(usage: unknown) {
      const u = usage as { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } | null;
      const i = u?.input_tokens, o = u?.output_tokens, c = u?.input_tokens_details?.cached_tokens;
      if (i !== undefined && Number.isSafeInteger(i) && i > 0) input += i;
      else completeInput = false;
      if (o !== undefined && Number.isSafeInteger(o) && o >= 0) output += o;
      else completeOutput = false;
      if (c !== undefined && Number.isSafeInteger(c) && c >= 0 && i !== undefined && c <= i) cached += c;
      else completeCache = false;
    },
    read() {
      if (!completeInput || !input || !Number.isSafeInteger(input)) return {};
      return { input, cached: completeCache ? cached : undefined, output: completeOutput && Number.isSafeInteger(output) ? output : undefined };
    },
  };
}

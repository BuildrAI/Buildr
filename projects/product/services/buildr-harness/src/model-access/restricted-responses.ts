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

const allowedEvent = /^response\.(?:created|queued|in_progress|completed|failed|incomplete|(?:output_item|content_part|reasoning_summary_part)\.(?:added|done)|(?:output_text|refusal|reasoning_text|reasoning_summary_text)\.(?:delta|done))$/;
// Diagnostic vocabulary only. Never echo arbitrary upstream strings, even token-shaped ones.
const knownRejected = new Set([
  'ping', 'heartbeat', 'keepalive', 'error', 'response.ping', 'response.keep_alive',
  'response.heartbeat', 'response.keepalive', 'response.status', 'response.error',
  'response.function_call_arguments.delta', 'response.function_call_arguments.done',
  'response.custom_tool_call_input.delta', 'response.custom_tool_call_input.done',
  'response.output_text.annotation.added', 'response.web_search_call.in_progress',
]);
function eventLabel(type: unknown) {
  if (type === undefined) return 'missing';
  if (typeof type !== 'string') return 'non-string';
  return allowedEvent.test(type) || knownRejected.has(type) ? type : 'unknown';
}
function checkItem(item: any, reject: (reason: string) => never) {
  if (!item) reject('missing-item');
  if (!['message', 'reasoning', 'compaction'].includes(item.type)) reject('item-type');
  if (item.type !== 'message') return;
  if (item.role !== 'assistant') reject('message-role');
  if (!Array.isArray(item.content)) reject('message-content');
  if (item.content.some((part: any) => !['output_text', 'refusal'].includes(part?.type))) reject('part-type');
}

/** Never forward a partial, not-yet-validated SSE frame to the native process. */
export function restrictedResponse(source: Response, discard: readonly string[] = [],
  observe?: { firstText(): void; completed(usage?: unknown): void;
    rejected?(eventType: string, reason: string, durationMs: number): void }): Response {
  const started = performance.now();
  function report(reason: string, type: string) {
    try { observe?.rejected?.(type, reason, Math.round(performance.now() - started)); }
    catch { /* A diagnostic sink must not change stream behavior. */ }
  }
  function invalid(reason: string, type = 'none'): never {
    report(reason, type);
    throw new ModelAccessError('model_restricted_output', '受限会话只接受文本结果。', 409);
  }
  if (!source.body || !source.headers.get('content-type')?.includes('text/event-stream')) {
    void source.body?.cancel().catch(() => {});
    invalid(source.body ? 'content-type' : 'missing-body');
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
          let event;
          try { event = JSON.parse(data); }
          catch (error) { report('invalid-json', 'none'); throw error; }
          // Discard metadata wholesale, never pass through its nested payload.
          let branch = 'event-type';
          try {
            if (discard.includes(event.type)) continue;
            if (!allowedEvent.test(event.type)) invalid(branch, eventLabel(event.type));
            if (event.item || event.type.startsWith('response.output_item.'))
              checkItem(event.item, reason => invalid(`event-${reason}`, eventLabel(event.type)));
            branch = 'output-not-iterable';
            for (const item of event.response?.output ?? [])
              checkItem(item, reason => invalid(`output-${reason}`, eventLabel(event.type)));
          } catch (error) {
            if (!(error instanceof ModelAccessError)) report(branch, eventLabel(event?.type));
            throw error;
          }
          if (event.type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta.trim())
            observe?.firstText();
          // Native consumers may close as soon as this frame is delivered.
          if (!completed && event.type === 'response.completed' && event.response?.status === 'completed') {
            completed = true;
            observe?.completed(event.response.usage);
          }
          next.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
        }
        if (buffer.length > 8 * 1024 * 1024) invalid('buffer-limit');
      },
      flush() {
        if (buffer.trim()) invalid('trailing-frame');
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

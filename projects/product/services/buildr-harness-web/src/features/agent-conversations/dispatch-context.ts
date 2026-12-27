export type DispatchContextSection = { title: string; content: string };

export type ParsedDispatchContext = {
  instruction: string;
  kind: string;
  sections: DispatchContextSection[];
  raw: string;
};

const DISPATCH_MARKER = /\n\n---\n【Buildr 调度上下文(?: · ([^】]+))?】\n([\s\S]+)$/;

/** Parses assistant-dispatched structured user prompts. Returns null for ordinary or legacy messages. */
export function parseDispatchContext(text: string): ParsedDispatchContext | null {
  if (!text || !text.includes('【Buildr 调度上下文')) return null;
  const match = DISPATCH_MARKER.exec(text);
  if (!match) return null;
  const instruction = text.slice(0, match.index).trim();
  if (!instruction) return null;
  const kind = (match[1] ?? '').trim() || '调度';
  const body = match[2]!.trim();
  const sections: DispatchContextSection[] = [];
  const blocks = body.split(/(?:^|\n\n)###\s+/);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const newline = trimmed.indexOf('\n');
    if (newline === -1) {
      sections.push({ title: trimmed, content: '' });
      continue;
    }
    const title = trimmed.slice(0, newline).trim();
    const content = trimmed.slice(newline + 1).trim();
    if (title && content) sections.push({ title, content });
  }
  if (!sections.length) return null;
  return { instruction, kind, sections, raw: text };
}

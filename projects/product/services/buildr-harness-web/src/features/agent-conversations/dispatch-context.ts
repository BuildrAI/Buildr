export type DispatchContextSection = { title: string; content: string };

export type ParsedDispatchContext = {
  instruction: string;
  kind: string;
  sections: DispatchContextSection[];
  raw: string;
};

const DISPATCH_MARKER = /\n\n---\n【Buildr 调度上下文(?: · ([^】\n]+))?】\n/;
// Legacy messages have no heading delimiters. A document's own headings
// (including code samples) should not become dispatch sections.
const titles = new Set([
  '本轮来源', '用户原话', '目标背景', '目标更新', '历史待处理事项（仅供核对，不是批准或验收）',
  '引用原消息', '参考资料', '本目标此前要求', '历史要求', '直接介入记录', '调度规则', '本轮边界', '需要用户决定时',
]);

export function parseDispatchContext(text: string): ParsedDispatchContext | null {
  if (!text?.includes('【Buildr 调度上下文')) return null;
  const normalized = text.replaceAll('\r\n', '\n');
  const match = DISPATCH_MARKER.exec(normalized);
  if (!match) return null;
  const instruction = normalized.slice(0, match.index).trim();
  if (!instruction) return null;
  const body = normalized.slice(match.index + match[0].length);
  const sections: DispatchContextSection[] = [];
  let closing: string | undefined;
  let start = 0;
  let title = '';
  let fence = '';
  for (const line of body.matchAll(/^(?: {0,3}(`{3,}|~{3,})([^\n]*)|### (\S+)( #+)?)(?=\n)/gm)) {
    const [, ticks, info, name, suffix = ''] = line;
    // Only legacy messages need the fence check. A new section's unique
    // closing hashes work even if an embedded document ends mid-code.
    if (ticks && !closing) {
      if (!fence) fence = ticks;
      else if (ticks.startsWith(fence) && !info?.trim()) fence = '';
      continue;
    }
    if (fence || !name || !titles.has(name) || (closing !== undefined && closing !== suffix)) continue;
    if (!title && line.index !== 0) return null;
    if (title) {
      if (body.slice(line.index - 2, line.index) !== '\n\n') continue;
      sections.push({ title, content: body.slice(start, line.index - 2) });
    }
    closing = suffix;
    title = name;
    start = line.index + line[0].length + 1;
  }
  if (!title) return null;
  sections.push({ title, content: body.slice(start) });
  if (sections.some(section => !section.content.trim())) return null;
  return { instruction, kind: match[1]?.trim() || '调度', sections, raw: text };
}

/** Older prompts put the source and a 内容： prefix on the first Markdown block. */
export function dispatchSectionView(section: DispatchContextSection): DispatchContextSection {
  if (section.title !== '引用原消息') return section;
  const source = /^来源：(助手回复|用户消息)\n(?:内容：|\n)?/.exec(section.content);
  return source ? { title: `引用原消息 · ${source[1]}`, content: section.content.slice(source[0].length) } : section;
}

/** Only fold the fixed suffix. Keep turn-specific limits and earlier sections in place. */
export function dispatchSectionsForReading(sections: DispatchContextSection[]) {
  let start = sections.length;
  if (sections[start - 1]?.title === '需要用户决定时') start--;
  if (sections[start - 1]?.title === '调度规则') start--;
  return {
    context: sections.slice(0, start).map(dispatchSectionView),
    guidance: sections.slice(start).map(({ title, content }) => ({
      title: title === '调度规则' ? '执行约定' : '提问方式',
      content,
    })),
  };
}

/** Only group complete sentences of unformatted prose for reading. Never edit the payload or copied text. */
export function instructionForReading(text: string): string {
  if (text.length < 120 || /[\n`*_~#\[\]<>|\\$]|^\s*(?:[-+]|\d+[.)])\s/.test(text)) return text;
  const paragraphs: string[] = [];
  let paragraph = '';
  for (const sentence of text.split(/(?<=。)/u)) {
    paragraph += sentence;
    if (paragraph.length >= 48) { paragraphs.push(paragraph); paragraph = ''; }
  }
  if (paragraph) paragraphs.push(paragraph);
  return paragraphs.join('\n\n');
}

import { Tokenizer } from 'marked';

// Only override GFM bare URLs. Marked still parses explicit destinations and
// consumes exactly the matched prefix, leaving adjacent prose for inline lexing.
export function bareUrl(this: Tokenizer, source: string) {
  if (!/^(?:https?:\/\/|www\.)/i.test(source)) return false;
  const token = Tokenizer.prototype.url.call(this, source);
  if (!token) return;
  let depth = 0;
  for (let i = 0; i < token.raw.length; i++) {
    const char = token.raw[i];
    if (char === '(') depth++;
    if ((char === ')' && depth === 0) || /[，。！？；：、…（）【】《》〈〉「」『』“”‘’［］｛｝]/u.test(char)) {
      return Tokenizer.prototype.url.call(this, token.raw.slice(0, i));
    }
    if (char === ')') depth--;
  }
  return token;
}

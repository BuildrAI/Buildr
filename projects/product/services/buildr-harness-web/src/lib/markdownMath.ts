import katex from 'katex';

// Let Marked consume escapes and code spans first; only match at a token boundary.
const delimiters = new Map([
  ['\\(', '\\)'],
  ['\\[', '\\]'],
  ['$$', '$$'],
  ['$', '$'],
]);
function formula(source: string) {
  const open = delimiters.has(source.slice(0, 2)) ? source.slice(0, 2) : source[0];
  const close = delimiters.get(open);
  if (!close) return;
  const display = open === '\\[' || open === '$$';
  if (open === '$' && /\s/.test(source[1])) return;
  for (let i = open.length; i < source.length; i++) {
    if (!display && source[i] === '\n') return;
    if (source.startsWith(close, i)) {
      const text = source.slice(open.length, i);
      if (!text.trim() || (open === '$' && (/\s$/.test(text) || /[\d$]/.test(source[i + 1])))) return;
      return { type: 'formula', raw: source.slice(0, i + close.length), text, display };
    }
    if (source[i] === '\\') i++;
  }
}
export const mathExtensions = [
  {
    name: 'formula',
    level: 'inline',
    start: (s: string) => s.search(/\$|\\[([]/),
    tokenizer: formula,
  },
  {
    name: 'displayFormula',
    level: 'block',
    start(s: string) {
      return s.search(/\n(?:\$\$|\\\[)/);
    },
    tokenizer(s: string) {
      if (!s.startsWith('$$') && !s.startsWith('\\[')) return;
      const token = formula(s);
      if (token && /^[ \t]*(?:\n|$)/.test(s.slice(token.raw.length))) return token;
    },
  },
];

export function renderFormula(doc: Document, token: { raw: string; text: string; display: boolean }) {
  const span = doc.createElement('span');
  span.className = token.display ? 'md-math md-display' : 'md-math';
  try {
    katex.render(token.text.trim(), span, {
      displayMode: token.display,
      trust: false,
      throwOnError: true,
      maxExpand: 500,
      maxSize: 30,
      strict: 'ignore',
    });
  } catch {
    span.className += ' md-math-source';
    span.textContent = token.raw;
  }
  return span;
}

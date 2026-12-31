// @ts-nocheck
import { bareUrl, mathExtensions, renderFormula } from '../../buildr-harness-web/src/workbench-model.ts';
import { Lexer, Marked } from 'marked';
import { decodeHTML } from 'entities';
import { markdownDestination } from './lib/markdownDestination.ts';
import { localFilePath } from './lib/localFileLink.ts';
import { copyText } from './lib/copyText.ts';
import { cachedDiagramSvg, rememberBlockDiagramSvg, setDiagramSvg } from './lib/markdownDiagramSvg.ts';
/** Failed destinations stay textual across re-renders; a new document load starts with a clean view. */

export type MarkdownRenderOptions = {
  document?: Document;
  headingOffset?: number;
  sourcePath?: string;
  headingCounts?: Record<string, number>;
  allowRelativeLinks?: boolean;
  /** Only callers with a source-checked opener may enable absolute file references. */
  allowAbsoluteFileLinks?: boolean;
  blockedLinkDisplay?: 'diagnostic' | 'label';
  /** Explicit task source for retained conversations; null means there is no task workspace. */
  taskLinkPathname?: string | null;
  /** When true with allowRelativeLinks, relative href may include `..` segments (still sanitized by consumer / API). */
  allowParentRelativeLinks?: boolean;
  imageResolver?: (href: string) => { href: string } | { load: (signal: AbortSignal) => Promise<string> } | null | undefined;
  imageSignal?: AbortSignal;
  /** Hosts that can present the resolved image may offer an enlarged preview. */
  onImageClick?: (image: { src: string; alt: string; reference: string }) => void;
  onRelativeLinkClick?: (href: string, event: MouseEvent, fileUrl?: string) => void;
};

function resolveSafeHref(href, { allowRelativeLinks = false, allowParentRelativeLinks = false, allowAbsoluteFileLinks = false } = {}) {
  const value = markdownDestination(String(href ?? ''));
  if (!value) return { error: '链接目的地为空或包含非法字符' };

  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return { href: value, external: true };
      }
    } catch {
      return { error: '链接地址无效' };
    }
    return { error: '链接地址无效' };
  }

  if (/^file:/i.test(value)) {
    const path = localFilePath(value);
    if (!path) return { error: '仅支持本机 file:// 文件链接' };
    if (!allowAbsoluteFileLinks) return { error: '当前视图不允许打开本地文件' };
    return { href: path, external: false, localFile: true };
  }

  if (allowAbsoluteFileLinks && (/^\/(?!\/)/.test(value) || /^[a-z]:[\\/]/i.test(value)) && !/[\0\r\n]/.test(value)) return {href:value,external:false,localFile:true};
  if (!allowRelativeLinks) return { error: '当前视图不允许打开此链接' };
  if (value.startsWith('//')) return { error: '不支持协议相对链接' };
  const citation = /^[^:?#]+:[1-9]\d*(?::[1-9]\d*)?$/.test(value);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) && !citation) return { error: '不支持此链接协议' };
  if (value.startsWith('/') || value.includes('\\')) return { error: '链接路径包含非法字符' };

  const hashIndex = value.indexOf('#');
  const queryIndex = value.indexOf('?');
  let pathEnd = value.length;
  if (hashIndex >= 0) pathEnd = Math.min(pathEnd, hashIndex);
  if (queryIndex >= 0) pathEnd = Math.min(pathEnd, queryIndex);
  const pathPart = value.slice(0, pathEnd);
  const suffix = value.slice(pathEnd);
  const segments = pathPart.split('/');
  if (!allowParentRelativeLinks && segments.some((segment) => segment === '..')) return { error: '链接路径超出允许范围' };

  const normalizedPath = segments.filter((segment) => segment && segment !== '.').join('/');
  if (!normalizedPath && !suffix.startsWith('#')) return { error: '链接目的地无效' };
  // A root filename with a line suffix must not become a browser URL scheme.
  return { href: `${citation ? './' : ''}${normalizedPath}${suffix}`, external: false };
}

function imageFallback(doc, alt) {
  const fallback = doc.createElement('span');
  fallback.className = 'markdown-image-fallback';
  fallback.setAttribute('role', 'img');
  fallback.textContent = alt ? `图片无法预览：${alt}` : '图片无法预览';
  fallback.setAttribute('aria-label', fallback.textContent);
  return fallback;
}

// Parse syntax once; author content is only ever written as text or safe DOM nodes.
const HTML_BREAK_TAG = /^<br\s*\/?>$/i;
const HTML_BREAK_LINE = /^ {0,3}<br[ \t]*\/?>[ \t]*(?:\r?\n|$)/i;

function isHtmlBreak(token) {
  return token?.type === 'html' && HTML_BREAK_TAG.test(token.text || '');
}

function inlineText(tokens, lineBreak = '') {
  return tokens.map(token => token.tokens ? inlineText(token.tokens, lineBreak) : token.type === 'br' || isHtmlBreak(token) ? lineBreak : ['codespan', 'html'].includes(token.type) ? token.text : decodeHTML(token.text || '')).join('');
}

function linkFallback(doc, tokens, destination, reason, linkOptions) {
  if (linkOptions.blockedLinkDisplay === 'label') {
    const label = doc.createDocumentFragment();
    appendInline(label, tokens, doc, linkOptions);
    return label;
  }
  const fallback = doc.createElement('span');
  fallback.className = 'markdown-link-fallback';
  fallback.setAttribute('title', `${reason}：${destination}`);
  const label = doc.createElement('span');
  label.className = 'markdown-link-fallback-label';
  appendInline(label, tokens, doc, linkOptions);
  const note = doc.createElement('span');
  note.className = 'markdown-link-fallback-note';
  note.append(doc.createTextNode(`（${reason}：`));
  const path = doc.createElement('code');
  path.textContent = destination;
  note.append(path, doc.createTextNode('）'));
  fallback.append(label, note);
  return fallback;
}

function appendInline(parent, tokens, doc, linkOptions) {
  for (const token of tokens) {
    if (token.type === 'formula') parent.append(renderFormula(doc, token));
    else if (['strong', 'em', 'del'].includes(token.type)) {
      const element = doc.createElement(token.type);
      appendInline(element, token.tokens, doc, linkOptions);
      parent.append(element);
    } else if (token.type === 'link') {
      const destination = decodeHTML(token.href);
      const resolved = resolveSafeHref(destination, linkOptions);
      if (resolved.error) { parent.append(linkFallback(doc, token.tokens, markdownDestination(destination) ?? destination, resolved.error, linkOptions)); continue; }
      const link = doc.createElement('a');
      link.setAttribute('href', resolved.href);
      if (resolved.external) {
        link.setAttribute('rel', 'noopener noreferrer');
        link.setAttribute('target', '_blank');
        link.setAttribute('data-harness-web-link', '');
      } else {
        link.className = 'markdown-relative-link';
        link.setAttribute('data-markdown-href', resolved.localFile ? resolved.href : destination);
        const fileUrl = resolved.localFile && markdownDestination(destination);
        if (fileUrl && /^file:/i.test(fileUrl)) link.setAttribute('data-markdown-file-url', fileUrl);
        link.setAttribute('title', `${resolved.localFile ? '本地文件' : '相对路径'}：${resolved.href}`);
      }
      appendInline(link, token.tokens, doc, linkOptions);
      parent.append(link);
    } else if (token.type === 'image') {
      const destination = decodeHTML(token.href);
      const resolved = linkOptions.imageResolver?.(markdownDestination(destination) ?? '');
      const alt = token.tokens ? inlineText(token.tokens) : decodeHTML(token.text);
      if (!resolved?.href && !resolved?.load) {
        parent.append(imageFallback(doc, alt)); continue;
      }
      const image = doc.createElement('img');
      image.setAttribute('alt', alt);
      image.setAttribute('loading', 'lazy');
      image.setAttribute('referrerpolicy', 'no-referrer');
      // Keep the authored reference so an enlarged preview can show its real source.
      image.setAttribute('data-markdown-href', destination);
      image.addEventListener?.('error', () => {
        if (image.parentNode) image.replaceWith(imageFallback(doc, alt));
      });
      parent.append(image);
      if (resolved.href) image.setAttribute('src', resolved.href);
      else if (linkOptions.imageSignal) {
        const signal = linkOptions.imageSignal;
        void Promise.resolve().then(() => { signal.throwIfAborted(); return resolved.load(signal); }).then(src => {
          if (!signal.aborted) image.setAttribute('src', src);
        }, () => { if (!signal.aborted && image.parentNode) image.replaceWith(imageFallback(doc, alt)); });
      } else image.replaceWith(imageFallback(doc, alt));
    } else if (token.type === 'codespan') {
      const code = doc.createElement('code');
      code.textContent = token.text;
      const resolved = /^https?:\/\/[^\s]+$/i.test(token.text.trim()) ? resolveSafeHref(token.text.trim(), linkOptions) : null;
      if (resolved) {
        const link = doc.createElement('a');
        link.setAttribute('href', resolved.href);
        link.setAttribute('rel', 'noopener noreferrer');
        link.setAttribute('target', '_blank');
        link.setAttribute('data-harness-web-link', '');
        link.append(code);
        parent.append(link);
      } else parent.append(code);
    } else if (token.type === 'br' || isHtmlBreak(token)) {
      parent.append(doc.createElement('br'));
    } else if (token.tokens) {
      appendInline(parent, token.tokens, doc, linkOptions);
    } else {
      // Raw HTML is intentionally literal, not a trusted markup surface.
      parent.append(doc.createTextNode(token.type === 'html' ? token.text : decodeHTML(token.text || token.raw || '')));
    }
  }
}

export function markdownHeadingSlug(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replace(/ /g, '-');
}

// Use the same fence rules for rendering and split-document heading counters.
function openingFence(line: string) {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/);
  if (!match || (match[1][0] === '`' && match[2].includes('`'))) return null;
  return { marker: match[1][0], length: match[1].length, language: match[2].trim().split(/\s+/)[0] || '' };
}

function closesFence(line: string, fence: { marker: string; length: number }) {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
  return Boolean(match && match[1][0] === fence.marker && match[1].length >= fence.length);
}

// CommonMark's flanking rules reject a delimiter glued to punctuation, so a
// Chinese sentence like 按**"改了哪个文件"**选组 renders its asterisks instead
// of emphasis. Adapt only those narrow spellings; code, escapes and all other
// emphasis remain under the normal Markdown lexer.
const cjkStrongSpellings = [
  // Closing punctuation glued to a letter or number: **验证限制：**24 小时
  /^\*\*(?!\*)([^\s*\\`\n][^*\\`\n]*[，。；：！？、）】》」』])\*\*(?=[\p{L}\p{N}])/u,
  // A quote or bracket glued to the opener: 按**"改了哪个文件"**选组 / 按**（见上）**处理
  /^\*\*(?!\*)(\p{P}(?:[^*\\`\n]*[^\s*\\`\n])?)\*\*(?!\*)/u,
];
const hanText = /\p{Script=Han}/u;

function cjkStrongMatch(source: string) {
  const closing = cjkStrongSpellings[0].exec(source);
  if (closing && hanText.test(closing[1])) return closing;
  const opening = cjkStrongSpellings[1].exec(source);
  // Plain English prose keeps CommonMark's rule; only Chinese context opts in.
  if (opening && (hanText.test(opening[1]) || hanText.test(source.charAt(opening[0].length)))) return opening;
  return null;
}

// Marked 16's closing-fence pattern accepts spaces but not trailing tabs.
// Adapt only that valid spelling; leave all other syntax to its normal lexer.
const markdownParser = new Marked({
  gfm: true,
  extensions: [...mathExtensions, {
    name: 'cjkStrong',
    level: 'inline',
    start(source) { return source.indexOf('**'); },
    tokenizer(source) {
      const match = cjkStrongMatch(source);
      if (!match) return;
      return { type: 'strong', raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) };
    },
  }],
  tokenizer: {
    url: bareUrl,
    html(source: string) {
      if (HTML_BREAK_LINE.test(source)) return undefined;
      return false;
    },
    fences(source: string) {
      const newline = source.indexOf('\n');
      const fence = openingFence(newline < 0 ? source : source.slice(0, newline));
      if (!fence || newline < 0) return false;
      // Scan only this block, rather than splitting the remaining document for
      // every code block in a long file.
      for (let start = newline + 1; start < source.length;) {
        const end = source.indexOf('\n', start);
        const line = source.slice(start, end < 0 ? source.length : end);
        const next = end < 0 ? source.length : end + 1;
        if (closesFence(line, fence)) {
          if (!line.includes('\t')) return false;
          const raw = source.slice(0, next);
          const normalized = source.slice(0, start) + line.replace(/\t/g, ' ') + '\n';
          const token = Lexer.lex(normalized, { gfm: true })[0];
          return { ...token, raw };
        }
        start = next;
      }
      return false;
    },
  },
});

/** A single line of visible text, never a nested link inside a list button. */
export function markdownSummary(markdown: string): string {
  function blocks(tokens) {
    return tokens.map(token => {
      if (token.type === 'blockquote' || token.type === 'list_item') return blocks(token.tokens);
      if (token.type === 'list') return blocks(token.items);
      if (token.type === 'table') return [token.header, ...token.rows].flat().map(cell => inlineText(cell.tokens, ' ')).join(' ');
      return token.tokens ? inlineText(token.tokens, ' ') : token.text ?? '';
    }).join(' ');
  }
  // A bounded progress preview can end in the middle of a link destination.
  const source = markdown.replace(/!?\[([^\[\]\n]+)\]\([^\n)]*$/, '$1');
  return blocks(markdownParser.lexer(source)).replace(/\s+/g, ' ').trim();
}

/** Counts and displayed anchors use exactly the same parsed headings. */
export function markdownHeadingCounts(markdown: string, initial: Record<string, number> = {}) {
  const counts = { ...initial };
  function visit(tokens) {
    for (const token of tokens) {
      if (token.type === 'heading') {
        const slug = markdownHeadingSlug(inlineText(token.tokens));
        counts[slug] = (counts[slug] || 0) + 1;
      } else if (token.type === 'blockquote') visit(token.tokens);
      else if (token.type === 'list') for (const item of token.items) visit(item.tokens);
    }
  }
  visit(markdownParser.lexer(markdown));
  return counts;
}

/** An outer reader title replaces presentation only, never its source anchor. */
export function markdownDocumentBody(markdown: string, omitTitle = false) {
  const title = omitTitle ? markdown.match(/^# [^\n]*\n/)?.[0] : undefined;
  const headingCounts = markdownHeadingCounts(title || '');
  return { content: title ? markdown.slice(title.length) : markdown, headingCounts, anchor: Object.keys(headingCounts)[0] };
}

const COPY_ICON_PATH = 'M832 64H296c-4.4 0-8 3.6-8 8v56c0 4.4 3.6 8 8 8h496v688c0 4.4 3.6 8 8 8h56c4.4 0 8-3.6 8-8V96c0-17.7-14.3-32-32-32zM704 192H192c-17.7 0-32 14.3-32 32v530.7c0 8.5 3.4 16.6 9.4 22.6l173.3 173.3c2.2 2.2 4.7 4 7.4 5.5v1.9h4.2c3.5 1.3 7.2 2 11 2H704c17.7 0 32-14.3 32-32V224c0-17.7-14.3-32-32-32zM350 856.2L263.9 770H350v86.2zM664 888H414V746c0-22.1-17.9-40-40-40H232V264h432v624z';
const CHECK_ICON_PATH = 'M912 190h-69.9c-9.8 0-19.1 4.5-25.1 12.2L404.7 724.5 207 474a32 32 0 00-25.1-12.2H112c-6.7 0-10.4 7.7-6.3 12.9l273.9 347c12.8 16.2 37.4 16.2 50.3 0l488.4-618.9c4.1-5.1.4-12.8-6.3-12.8z';

function createSvgElement(doc, tag) {
  return typeof doc.createElementNS === 'function'
    ? doc.createElementNS('http://www.w3.org/2000/svg', tag)
    : doc.createElement(tag);
}

const VERTICAL_SCROLL_OVERFLOW = new Set(['auto', 'scroll', 'overlay']);

function canScrollElementVertically(element, deltaY: number): boolean {
  if (!element || deltaY === 0) return false;
  const scrollHeight = Number(element.scrollHeight) || 0;
  const clientHeight = Number(element.clientHeight) || 0;
  const scrollTop = Number(element.scrollTop) || 0;
  if (scrollHeight <= clientHeight + 1) return false;
  return deltaY < 0 ? scrollTop > 0.5 : scrollTop + clientHeight < scrollHeight - 1;
}

function findVerticalScrollTarget(start, deltaY: number) {
  const view = start?.ownerDocument?.defaultView ?? globalThis;
  let node = start?.parentElement ?? null;
  while (node) {
    const overflowY = typeof view?.getComputedStyle === 'function'
      ? view.getComputedStyle(node).overflowY
      : node.style?.overflowY;
    if (VERTICAL_SCROLL_OVERFLOW.has(overflowY) && canScrollElementVertically(node, deltaY)) {
      return node;
    }
    node = node.parentElement ?? null;
  }
  const root = start?.ownerDocument?.scrollingElement;
  return root && root !== start && canScrollElementVertically(root, deltaY) ? root : null;
}

/** Forward vertical wheel gestures past a diagram boundary so the outer transcript keeps scrolling. */
export function forwardDiagramBoundaryWheel(graph, event) {
  if (!graph || !event || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const deltaY = Number(event.deltaY) || 0;
  const deltaX = Number(event.deltaX) || 0;
  if (!deltaY || Math.abs(deltaY) < Math.abs(deltaX)) return false;
  if (canScrollElementVertically(graph, deltaY)) return false;
  const target = findVerticalScrollTarget(graph, deltaY);
  if (!target) return false;
  event.preventDefault?.();
  const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (Number(target.clientHeight) || 400) : 1;
  target.scrollTop += deltaY * factor;
  return true;
}

function createCodeBlock(language, code, doc, sourcePath, complete = true) {
  const block = doc.createElement('div');
  block.className = 'markdown-code-block';
  const copy = doc.createElement('button');
  copy.className = 'markdown-copy-code';
  copy.setAttribute('type', 'button');
  copy.setAttribute('data-copy-code', '');
  copy.setAttribute('aria-label', '复制代码');
  copy.setAttribute('title', '复制代码');
  const icon = doc.createElement('span');
  icon.className = 'markdown-copy-code-icon';
  icon.setAttribute('aria-hidden', 'true');
  const svg = createSvgElement(doc, 'svg');
  svg.setAttribute('viewBox', '64 64 896 896');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-hidden', 'true');
  const iconPath = createSvgElement(doc, 'path');
  iconPath.setAttribute('d', COPY_ICON_PATH);
  svg.append(iconPath);
  icon.append(svg);
  const label = doc.createElement('span');
  label.className = 'markdown-copy-code-label';
  label.textContent = '复制代码';
  copy.append(icon, label);
  let restore: ReturnType<typeof setTimeout> | undefined;
  const setCopyState = (state: 'idle' | 'copied' | 'failed') => {
    const copied = state === 'copied';
    const failed = state === 'failed';
    const text = copied ? '已复制' : failed ? '复制失败，请选择代码复制' : '复制代码';
    copy.disabled = copied;
    copy.setAttribute('data-copied', copied ? 'true' : '');
    copy.setAttribute('data-copy-failed', failed ? 'true' : '');
    copy.setAttribute('aria-label', text);
    copy.setAttribute('title', text);
    iconPath.setAttribute('d', copied ? CHECK_ICON_PATH : COPY_ICON_PATH);
    label.textContent = text;
  };
  copy.addEventListener?.('click', async () => {
    if (copy.getAttribute('data-copied') === 'true') return;
    clearTimeout(restore);
    if (!await copyText(code)) {
      setCopyState('failed');
      restore = setTimeout(() => setCopyState('idle'), 3000);
      return;
    }
    setCopyState('copied');
    restore = setTimeout(() => setCopyState('idle'), 3000);
  });
  block.append(copy);
  const diagram = language.toLowerCase() === 'mermaid';
  const cached = diagram && complete ? cachedDiagramSvg(code) : undefined;
  if (diagram) {
    block.className += ' markdown-diagram';
    if (complete && !cached) block.setAttribute('data-mermaid-source', code);
    block.setAttribute('data-mermaid-state', cached ? 'rendered' : complete ? 'pending' : 'incomplete');
    const graph = doc.createElement('div');
    graph.className = 'markdown-diagram-view';
    graph.setAttribute('role', 'img');
    graph.setAttribute('aria-label', 'Mermaid 图示');
    graph.setAttribute('tabindex', '0');
    graph.hidden = !cached;
    if (cached) {
      setDiagramSvg(graph, cached);
      rememberBlockDiagramSvg(block, cached);
    }
    graph.addEventListener?.('wheel', event => forwardDiagramBoundaryWheel(graph, event), { passive: false });
    block.append(graph);
    const note = doc.createElement('p');
    note.className = 'markdown-render-note';
    note.setAttribute('role', 'status');
    note.hidden = Boolean(cached);
    note.textContent = `${complete ? '正在绘制图示，当前可查看 Mermaid 源码' : '图示尚未完整输出，当前显示 Mermaid 源码'}${sourcePath ? `；原文件：${sourcePath}` : ''}。`;
    block.append(note);
  }
  const pre = doc.createElement('pre');
  const codeNode = doc.createElement('code');
  if (language) codeNode.setAttribute('data-language', language);
  codeNode.textContent = code;
  pre.append(codeNode);
  if (diagram) {
    const details = doc.createElement('details');
    details.open = !cached;
    const summary = doc.createElement('summary');
    summary.textContent = '查看源码';
    details.append(summary, pre);
    block.append(details);
  } else block.append(pre);
  return block;
}

function createTable(token, doc, linkOptions) {
  const table = doc.createElement('table');
  function row(cells, tag) {
    const tr = doc.createElement('tr');
    cells.forEach((cell, index) => {
      const element = doc.createElement(tag);
      if (token.align[index]) element.setAttribute('style', `text-align: ${token.align[index]}`);
      appendInline(element, cell.tokens, doc, linkOptions);
      tr.append(element);
    });
    return tr;
  }
  const thead = doc.createElement('thead');
  thead.append(row(token.header, 'th'));
  table.append(thead);
  const tbody = doc.createElement('tbody');
  for (const cells of token.rows) tbody.append(row(cells, 'td'));
  table.append(tbody);
  const scroll = doc.createElement('div');
  scroll.className = 'markdown-table-scroll';
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', '表格，可横向滚动');
  scroll.setAttribute('tabindex', '0');
  scroll.append(table);
  return scroll;
}

function completeCodeFence(token) {
  const lines = token.raw.replace(/\r\n/g, '\n').trimEnd().split('\n');
  const fence = openingFence(lines[0]);
  return !fence || (lines.length > 1 && closesFence(lines.at(-1), fence));
}

function appendBlocks(parent, tokens, doc, options, linkOptions, tight = false) {
  for (const token of tokens) {
    if (token.type === 'space' || token.type === 'def') continue;
    if (token.type === 'formula') parent.append(renderFormula(doc, token));
    else if (token.type === 'code') {
      parent.append(createCodeBlock(token.lang?.split(/\s+/)[0] || '', token.text, doc, options.sourcePath, completeCodeFence(token)));
    } else if (token.type === 'heading') {
      const level = Math.min(Math.max(token.depth + (options.headingOffset || 0), 1), 6);
      const heading = doc.createElement(`h${level}`);
      appendInline(heading, token.tokens, doc, linkOptions);
      const slug = markdownHeadingSlug(String(heading.textContent));
      const count = linkOptions.headings.get(slug) || 0;
      linkOptions.headings.set(slug, count + 1);
      heading.setAttribute('id', count ? `${slug}-${count}` : slug);
      parent.append(heading);
    } else if (token.type === 'blockquote') {
      const quote = doc.createElement('blockquote');
      appendBlocks(quote, token.tokens, doc, options, linkOptions);
      parent.append(quote);
    } else if (token.type === 'list') {
      const list = doc.createElement(token.ordered ? 'ol' : 'ul');
      if (token.ordered && token.start !== 1) list.setAttribute('start', String(token.start));
      if (token.items.some(item => item.task)) list.className = 'task-list';
      for (const item of token.items) {
        const li = doc.createElement('li');
        let content = li;
        if (item.task) {
          li.className = 'task-list-item';
          const checkbox = doc.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.disabled = true;
          checkbox.checked = item.checked;
          li.append(checkbox);
          content = doc.createElement('div');
          content.className = 'markdown-task-content';
          li.append(content);
        }
        appendBlocks(content, item.tokens, doc, options, linkOptions, !token.loose);
        list.append(li);
      }
      parent.append(list);
    } else if (token.type === 'table') {
      parent.append(createTable(token, doc, linkOptions));
    } else if (token.type === 'hr') {
      parent.append(doc.createElement('hr'));
    } else if (token.type === 'paragraph' || token.type === 'text') {
      const paragraph = tight ? parent : doc.createElement('p');
      appendInline(paragraph, token.tokens || Lexer.lexInline(token.text, { gfm: true }), doc, linkOptions);
      if (!tight) parent.append(paragraph);
    } else {
      // Includes block HTML: never use innerHTML for document authors' input.
      parent.append(doc.createTextNode(token.raw || token.text || ''));
    }
  }
}

function normalizeRenderArgs(docOrOptions, maybeOptions) {
  if (docOrOptions && typeof docOrOptions.createElement === 'function') {
    return {
      doc: docOrOptions,
      options: maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {},
    };
  }
  if (docOrOptions && typeof docOrOptions === 'object') {
    return {
      doc: docOrOptions.document || globalThis.document,
      options: docOrOptions,
    };
  }
  return {
    doc: globalThis.document,
    options: maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {},
  };
}

export function renderMarkdown(markdown: string, docOrOptions: Document | MarkdownRenderOptions = globalThis.document, maybeOptions: MarkdownRenderOptions = {}): HTMLElement {
  const { doc, options } = normalizeRenderArgs(docOrOptions, maybeOptions);
  const headingOffset = Math.max(0, Number.isFinite(options.headingOffset) ? options.headingOffset : 0);
  const linkOptions = {
    allowRelativeLinks: Boolean(options.allowRelativeLinks),
    allowAbsoluteFileLinks: Boolean(options.allowAbsoluteFileLinks),
    blockedLinkDisplay: options.blockedLinkDisplay,
    allowParentRelativeLinks: Boolean(options.allowParentRelativeLinks),
    imageResolver: options.imageResolver,
    imageSignal: options.imageSignal,
    headings: new Map(Object.entries(options.headingCounts || {})),
  };
  const root = doc.createElement('div');
  root.className = 'markdown-body';
  const tokens = markdownParser.lexer(String(markdown ?? ''));
  appendBlocks(root, tokens, doc, { ...options, headingOffset }, linkOptions);
  return root;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../../src/markdown.ts';

const makeElement = tag => ({
  tag, attributes: {}, children: [],
  setAttribute(name, value) { this.attributes[name] = value; },
  append(...children) { this.children.push(...children); },
});
const document = { createElement: makeElement, createTextNode: text => text };
const anchors = node => typeof node === 'string' ? [] : [
  ...(node.tag === 'a' ? [node.attributes] : []), ...node.children.flatMap(anchors),
];

test('Harness marks external Markdown links for its desktop host and keeps document links local', () => {
  const root = renderMarkdown('[web](https://example.test) [`docs`](https://example.test/docs) [local](report.md) [blocked](javascript:alert%281%29)',
    document, { allowRelativeLinks: true });
  const links = anchors(root);
  assert.equal(links.length, 3);
  for (const [link, url] of [[links[0], 'https://example.test'], [links[1], 'https://example.test/docs']]) {
    assert.equal(link.href, url);
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.ok(Object.hasOwn(link, 'data-harness-web-link'));
  }
  assert.equal(links[2]['data-markdown-href'], 'report.md');
  assert.ok(!Object.hasOwn(links[2], 'data-harness-web-link'));
});

test('消息裸链接不包含右括号、中文标点与后续正文', () => {
  const url = 'http://127.0.0.1:4458/';
  const tail = '），模型独立选择、右侧浮窗及其他模型默认 Codex';
  const [paragraph] = renderMarkdown(`（${url}${tail}`, document).children;
  const [before, link, ...after] = paragraph.children;
  assert.equal(before, '（');
  assert.equal(link.attributes.href, url);
  assert.deepEqual(link.children, [url]);
  assert.equal(after.join(''), tail);
});

test('消息中的中文加粗标签紧接数字或字母时只加粗标签', () => {
  for (const body of ['24 小时', 'Buildr Dev']) {
    const [paragraph] = renderMarkdown(`**验证限制：**${body}`, document).children;
    const [label, ...rest] = paragraph.children;
    assert.equal(label.tag, 'strong');
    assert.deepEqual(label.children, ['验证限制：']);
    assert.equal(rest.join(''), body);
  }
});

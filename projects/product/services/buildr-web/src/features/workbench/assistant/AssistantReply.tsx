import { Fragment, useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Spin, Tooltip } from 'antd';
import { RightOutlined, FileTextOutlined, PictureOutlined, FilePdfOutlined, FileExcelOutlined, CodeOutlined } from '@ant-design/icons';
import { api, type ApiError } from '../../../api';
import type { HarnessFileContent } from '../../../../../buildr-harness-web/src/conversation';
import { conversationFileLink, LocalFilePreviewBody } from '../../../../../buildr-harness-web/src/conversation';
import { assistantImageResolver, validFilePath, validImage } from './result-media';
import type { MarkdownRenderOptions } from '../../../markdown';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import type { Message, Reading } from './api';
import './reading.css';

const bitmap = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i;
export type Preview = { message: string; item: Reading; imageSrc?: string; failure?: string; fragment?: string; line?: number; index?: number; gallery?: number[]; items?: Reading[] };
const positions = new Map<string, { content: string; top: number }>();

async function readFile(path: string, signal: AbortSignal) {
  return await api('/api/v1/conversation-file', {
    method: 'POST', body: JSON.stringify({ path }), signal,
  }) as HarnessFileContent;
}
const imageResolver = assistantImageResolver(readFile);

function useFile(path?: string) {
  const [value, set] = useState<HarnessFileContent>();
  const [error, fail] = useState('');
  useEffect(() => {
    if (!path) return;
    if (!validFilePath(path)) {
      fail('无法确认文件位置。');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void readFile(path, signal)
      .then(file => {
        if (signal.aborted) return;
        if (file.kind === 'image' && !validImage(file.content)) {
          fail('此图片格式不支持预览。');
          return;
        }
        set(file);
      })
      .catch((e: ApiError) => {
        if (!signal.aborted)
          fail(
            e.status === 404
              ? '文件不存在，可能已移动或删除。'
              : e.status === 403
                ? '当前会话无权读取此文件。'
                : e.status === 413
                  ? '文件超过预览大小限制。'
                  : '无法读取文件，请检查访问权限。',
          );
      });
    return () => controller.abort();
  }, [path]);
  return { value, error };
}
function Thumb({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, show] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver(([entry]) => show(entry.isIntersecting), { rootMargin: '300px' });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, []);
  return (
    <span ref={ref} className="bot-thumb">
      {visible && <ThumbImage path={path} />}
    </span>
  );
}
function ThumbImage({ path }: { path: string }) {
  const { value } = useFile(path);
  return value?.kind === 'image' ? <img alt="" src={value.content} /> : <PictureOutlined />;
}

function materialIcon(path = '') {
  if (bitmap.test(path)) return <PictureOutlined />;
  if (/\.html?$/i.test(path)) return <CodeOutlined />;
  if (/\.pdf$/i.test(path)) return <FilePdfOutlined />;
  if (/\.(xlsx?|csv)$/i.test(path)) return <FileExcelOutlined />;
  return <FileTextOutlined />;
}

function DocumentIcon() {
  return (
    <svg className="bot-document-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 6C9 4 5.5 4 2 5v14c3.5-1 7-1 10 1 3-2 6.5-2 10-1V5c-3.5-1-7-1-10 1Zm0 0v14" />
      <path d="M5 9q2-.5 4 .3M15 9.3q2-.8 4-.3M5 12.5q2-.5 4 .3" />
    </svg>
  );
}

export function AssistantReply({ event, open }: { event: Message; open: (p: Preview) => void }) {
  const { text, readings = [] } = event;
  const links = new Map<number, number[]>();
  const gallery = readings.flatMap((r, i) => (r.path && bitmap.test(r.path) ? [i] : []));
  const show = (index: number) => open({ message: event.id, item: readings[index], index, gallery, items: readings });
  readings.forEach((item, i) => {
    if (gallery.length > 4 && gallery.indexOf(i) >= 3) return;
    const marker = item.after;
    let end = text.length;
    if (marker && text.indexOf(marker) >= 0 && text.indexOf(marker) === text.lastIndexOf(marker)) {
      const pos = text.indexOf(marker) + marker.length;
      if (/^\s*\n\s*\n/.test(text.slice(pos)) && !/^(?:\s{0,3})(?:```|~~~)/m.test(text.slice(0, pos))) end = pos;
    }
    links.set(end, [...(links.get(end) ?? []), i]);
  });
  const media: MarkdownRenderOptions = {
    imageResolver,
    onImageClick: ({ src, alt }) => {
      if (src) open({ message: event.id, item: { title: alt || '图片' }, imageSrc: src });
    },
    onRelativeLinkClick: (href, _event, fileUrl) => {
      try {
        const target = conversationFileLink(fileUrl ?? href, false);
        const path = fileUrl ? target.path : decodeURIComponent(target.path);
        open({ message: event.id, item: { title: path.split('/').pop() || path, path },
          fragment: target.fragment, line: target.line });
      } catch {
        open({ message: event.id, item: { title: '文件预览' }, failure: '无法确认文件位置。' });
      }
    },
  };
  if (!links.size) return <WorkbenchMarkdown text={text} media={media} />;
  let start = 0;
  return (
    <>
      {[...links.keys(), ...(links.has(text.length) ? [] : [text.length])]
        .sort((a, b) => a - b)
        .map((end) => {
          const part = text.slice(start, end).trim();
          start = end;
          return (
            <Fragment key={end}>
              <WorkbenchMarkdown text={part} media={media} />
              {end === text.length && gallery.length > 4 && (
                <Button onClick={() => show(gallery[3])}>查看完整图集 · {gallery.length} 张</Button>
              )}
              {links.has(end) && (
                <div className="bot-materials">
                  {links.get(end)!.map((index) => {
                    const item = readings[index];
                    const inline = end !== text.length && item.path && bitmap.test(item.path);
                    const isDocument = !!item.markdown || /\.(?:md|markdown|txt)$/i.test(item.path ?? '');
                    return (
                      <Tooltip key={index} title={item.title} trigger={['hover', 'focus']} mouseEnterDelay={0.35}>
                        <button
                          aria-label={item.title}
                          className={inline ? 'bot-illustration' + (item.dense ? ' is-dense' : '') : isDocument ? 'bot-artifact bot-document' : 'bot-artifact'}
                          onClick={() => show(index)}
                          type="button"
                        >
                          {inline && item.path ? (
                            <Thumb path={item.path} />
                          ) : (
                            <>
                              {isDocument ? <DocumentIcon /> : materialIcon(item.path)}
                              <span className="bot-artifact-info">{item.title}</span>
                              {isDocument && <RightOutlined className="bot-document-arrow" aria-hidden="true" />}
                            </>
                          )}
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              )}
            </Fragment>
          );
        })}
    </>
  );
}

export function ReadingPreview({
  preview,
  change,
  close,
  unread,
}: {
  preview: Preview;
  change: (p: Preview) => void;
  close: () => void;
  unread: boolean;
}) {
  const { item, message, index, gallery = [], items = [] } = preview;
  const current = gallery.indexOf(index ?? -1);
  const move = (delta: number) => {
    const next = gallery[current + delta];
    change({ ...preview, index: next, item: items[next] });
  };
  const { value: remote, error } = useFile(item.path);
  const value = preview.imageSrc ? { kind: 'image' as const, content: preview.imageSrc, truncated: false } : item.markdown ? { kind: 'markdown', content: item.markdown, truncated: false } : remote;
  const key = JSON.stringify([message, index, item.path]);
  const area = useRef<HTMLDivElement>(null);
  const [scale, zoom] = useState(1);
  const down = useRef<{ x: number; y: number; top: number; left: number } | undefined>(undefined);
  const image = value?.kind === 'image';
  const content = value?.content;
  useEffect(() => {
    const el = area.current;
    if (!el || !content || image || value?.truncated) return;
    const mark = positions.get(key);
    if (mark?.content === content) el.scrollTop = mark.top;
    const save = () => {
      positions.delete(key);
      positions.set(key, { content, top: el.scrollTop });
      if (positions.size > 12) positions.delete(positions.keys().next().value!);
    };
    el.addEventListener('scroll', save);
    return () => el.removeEventListener('scroll', save);
  }, [key, content, image, value?.truncated]);
  return (
    <Modal
      open
      centered
      width="min(1120px,94vw)"
      wrapClassName="bot-reading"
      footer={null}
      onCancel={close}
      title={
        <div className="bot-reading-title">
          <span>{item.title}</span>
          {unread && <small>有新消息</small>}
          {current >= 0 && gallery.length > 1 && (
            <>
              <Button aria-label="上一张" disabled={current === 0} onClick={() => move(-1)}>
                ‹
              </Button>
              <small>
                {current + 1}/{gallery.length}
              </small>
              <Button aria-label="下一张" disabled={current === gallery.length - 1} onClick={() => move(1)}>
                ›
              </Button>
            </>
          )}
          {image && (
            <>
              <Button disabled={scale === 1} onClick={() => zoom(scale - 1)}>
                缩小
              </Button>
              <Button disabled={scale >= 5} onClick={() => zoom(scale + 1)}>
                放大
              </Button>
            </>
          )}
        </div>
      }
    >
      <div
        ref={area}
        className="bot-reading-area"
        onWheel={() => (down.current = undefined)}
        onScroll={() => (down.current = undefined)}
      >
        {preview.failure || error ? (
          <Alert type="warning" message={preview.failure || error} />
        ) : !value ? (
          <Spin />
        ) : image ? (
          <img
            className="bot-reading-image"
            style={{
              width: `${scale * 100}%`,
              height: `${scale * 100}%`,
              cursor: scale === 1 ? 'zoom-out' : 'default',
            }}
            draggable={false}
            alt={item.title}
            src={content}
            onPointerDown={(e) => {
              const el = area.current!;
              down.current =
                e.isPrimary && e.button === 0
                  ? {
                      x: e.clientX,
                      y: e.clientY,
                      top: el.scrollTop,
                      left: el.scrollLeft,
                    }
                  : undefined;
            }}
            onPointerMove={(e) => {
              const p = down.current;
              if (p && Math.hypot(p.x - e.clientX, p.y - e.clientY) > 4) down.current = undefined;
            }}
            onPointerCancel={() => (down.current = undefined)}
            onClick={(e) => {
              const p = down.current;
              const el = area.current!;
              if (
                p &&
                scale === 1 &&
                el.scrollTop === p.top &&
                el.scrollLeft === p.left &&
                Math.hypot(p.x - e.clientX, p.y - e.clientY) < 5
              )
                close();
            }}
          />
        ) : (
          <LocalFilePreviewBody fragment={preview.fragment} line={preview.line} path={item.path || item.title} value={value} />
        )}
      </div>
    </Modal>
  );
}

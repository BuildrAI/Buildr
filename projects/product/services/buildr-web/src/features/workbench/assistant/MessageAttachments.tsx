import { useEffect, useRef, useState } from 'react';
import { ImageThumbnail, conversationDocumentTypes } from '../../../../../buildr-harness-web/src/conversation';
import {useBot} from './BotPicker';

type AttachmentMeta = { name: string; mimeType: string; size?: number };

const MAX_CACHED_FILES = 60;
const fileCache = new Map<string, File>();

function readCachedFile(key: string) {
  const cached = fileCache.get(key);
  if (!cached) return undefined;
  fileCache.delete(key);
  fileCache.set(key, cached);
  return cached;
}

function storeCachedFile(key: string, file: File) {
  if (fileCache.has(key)) fileCache.delete(key);
  fileCache.set(key, file);
  while (fileCache.size > MAX_CACHED_FILES) {
    const oldest = fileCache.keys().next().value;
    if (!oldest) break;
    fileCache.delete(oldest);
  }
}

async function fetchAttachment(get:ReturnType<typeof useBot>['get'], messageId: string, index: number, meta: AttachmentMeta, signal?: AbortSignal) {
  const { data } = await get<{ data: string }>(
    `assistant/attachment?message=${encodeURIComponent(messageId)}&index=${index}`,
    signal,
  );
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], meta.name, { type: meta.mimeType });
}

function StoredAttachment({
  messageId,
  index,
  meta,
}: {
  messageId: string;
  index: number;
  meta: AttachmentMeta;
}) {
  const {get,endpoint}=useBot();
  const cacheKey = `${endpoint}:${messageId}:${index}`;
  const isImage = meta.mimeType.startsWith('image/');
  const target = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | undefined>(() => (isImage ? readCachedFile(cacheKey) : undefined));
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!isImage) return;
    const cached = readCachedFile(cacheKey);
    if (cached && retry === 0) {
      setFile(cached);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    let started = false;
    setFailed(false);
    const load = () => {
      if (started) return;
      started = true;
      void fetchAttachment(get, messageId, index, meta, controller.signal)
        .then((loaded) => {
          storeCachedFile(cacheKey, loaded);
          if (active) setFile(loaded);
        })
        .catch(() => {
          if (active && !controller.signal.aborted) setFailed(true);
        });
    };
    const observer: IntersectionObserver | undefined =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(
            (entries) => {
              if (entries.some((entry) => entry.isIntersecting)) {
                observer?.disconnect();
                load();
              }
            },
            { rootMargin: '200px' },
          );
    if (observer && target.current) observer.observe(target.current);
    else load();
    return () => {
      active = false;
      observer?.disconnect();
      controller.abort();
    };
  }, [cacheKey, index, isImage, messageId, meta.mimeType, meta.name, retry]);

  if (!isImage) {
    return (
      <div className="ac-stored-image">
        {conversationDocumentTypes.includes(meta.mimeType) ? (
          <ImageThumbnail image={{ name: meta.name, mimeType: meta.mimeType, size: meta.size }} />
        ) : (
          <span title={meta.name}>{meta.name}</span>
        )}
      </div>
    );
  }

  return (
    <div ref={target} className="ac-stored-image">
      {file ? (
        <ImageThumbnail image={{ name: meta.name, mimeType: meta.mimeType, size: meta.size, file }} />
      ) : failed ? (
        <button type="button" onClick={() => setRetry((value) => value + 1)} title={meta.name}>
          预览失败，点击重试
        </button>
      ) : (
        <span title={meta.name}>附件 {index + 1}</span>
      )}
    </div>
  );
}

export function MessageAttachments({
  messageId,
  attachments,
}: {
  messageId: string;
  attachments: AttachmentMeta[];
}) {
  if (!attachments.length) return null;
  return (
    <div className="ac-attachments ac-message-images bot-message-attachments" aria-label="已发送附件">
      {attachments.map((meta, index) => (
        <StoredAttachment key={`${messageId}:${index}:${meta.name}`} messageId={messageId} index={index} meta={meta} />
      ))}
    </div>
  );
}

import { png } from './BubbleActions';
import type { Attachment } from './draft';

const format = 'web application/x-buildr-attachment';
const key = 'buildr.assistant.clipboard';
let copied: { token: string; file: File } | undefined;

export async function copyDraftFile({ file, mimeType }: Attachment) {
  if (!navigator.clipboard?.write || !window.ClipboardItem) throw Error('剪贴板不可用');
  const token = crypto.randomUUID();
  const marker = document.createElement('span');
  marker.dataset.attachment = token;
  marker.textContent = file.name;
  // Never cut on a filename-only fallback. Keep the original bytes alongside
  // the interoperable PNG; the in-page fast path avoids a read permission prompt.
  const formats: Record<string, Blob | Promise<Blob>> = {
    [format]: new Blob([token, file], { type: format.slice(4) }),
    'text/html': new Blob([marker.outerHTML], { type: 'text/html' }),
    'text/plain': new Blob([file.name], { type: 'text/plain' }),
  };
  if (mimeType.startsWith('image/')) formats['image/png'] = png(file);
  await navigator.clipboard.write([new ClipboardItem(formats)]);
  copied = { token, file };
  try {
    sessionStorage.setItem(key, JSON.stringify({ token, name: file.name, type: file.type, size: file.size }));
  } catch { /* The current page still owns its snapshot. */ }
}

export function pastedDraftFile(data: DataTransfer): Promise<File> | undefined {
  const html = data.getData('text/html');
  if (!html) return;
  if (copied && html.includes(copied.token)) return Promise.resolve(copied.file);
  try {
    const ref = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (ref?.token && html.includes(ref.token)) return readOriginal(ref);
  } catch { /* Not our paste. */ }
}

async function readOriginal(ref: {token: string; name: string; type: string; size: number}) {
  const item = (await navigator.clipboard.read()).find(entry => entry.types.includes(format));
  const blob = await item?.getType(format);
  if (!blob || blob.size !== ref.size + ref.token.length || await blob.slice(0, ref.token.length).text() !== ref.token)
    throw Error('剪贴板内容已变化');
  return new File([blob.slice(ref.token.length)], ref.name, {type: ref.type});
}

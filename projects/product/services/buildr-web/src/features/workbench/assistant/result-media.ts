import { conversationImageSource } from '../../../../../buildr-harness-web/src/workbench-model.ts';
import { localFilePath } from '../../../lib/localFileLink.ts';

export function validFilePath(path: string) {
  return /^(?:\/(?!\/)|[a-z]:\/)/i.test(path) && !/[\x00-\x1f\x7f\\]/.test(path) && !path.split('/').includes('..');
}
export const validImage = (src: string) => /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,/.test(src);

type Reader = (path: string, signal: AbortSignal) => Promise<{ kind: string; content: string }>;

export function assistantImageResolver(read: Reader) {
  return (href: string) => {
    // A report may span several workspaces. Never resolve against the currently selected one.
    const source = conversationImageSource(undefined, href);
    if (source?.href) return { href: source.href };
    const path = source?.path ?? localFilePath(href.split('#', 1)[0]);
    if (!path || !validFilePath(path) || !/\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path)) return null;
    return { load: async (signal: AbortSignal) => {
      const file = await read(path, signal);
      if (file.kind !== 'image' || !validImage(file.content)) throw new Error('此图片格式不支持预览。');
      return file.content;
    } };
  };
}

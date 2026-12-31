import { memo } from 'react';
import { CopyOutlined, CommentOutlined, BulbOutlined, AimOutlined } from '@ant-design/icons';
import { App, Tooltip } from 'antd';
import {useBot} from './BotPicker';
type Get=ReturnType<typeof useBot>['get'];
import { problem, type Message } from './api';

// Only this page can resolve the random clipboard marker. No session headers,
// file URLs, or durable attachment identifiers leave the application.
let copied: { get:Get; token: string; source: Message } | undefined;
async function original(get:Get, source: Message, index: number) {
  const attachment = source.attachments![index]!;
  const { data } = await get<{ data: string }>(
    `assistant/attachment?message=${encodeURIComponent(source.id)}&index=${index}`,
  );
  const binary = atob(data),
    bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], attachment.name, { type: attachment.mimeType });
}
export function copiedBubble(data: DataTransfer, get:Get) {
  if (!copied || copied.get!==get || !data.getData('text/html').includes(copied.token)) return;
  const { source } = copied;
  return async () => {
    const files: File[] = [];
    for (let i = 0; i < source.attachments!.length; i++) files.push(await original(get, source, i));
    return { text: source.text, files };
  };
}
export async function png(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject()), 'image/png'));
  } finally {
    bitmap.close();
  }
}
async function copy(get:Get, source: Message, message: ReturnType<typeof App.useApp>['message']) {
  const files = source.attachments ?? [];
  if (!files.length) {
    await navigator.clipboard.writeText(source.text);
    message.success('已复制');
    return;
  }
  const text = source.text + '\n附件：' + files.map((f) => f.name).join('、');
  const token = crypto.randomUUID();
  const node = document.createElement('pre');
  node.dataset.bubble = token;
  node.textContent = text;
  const formats: Record<string, Blob | Promise<Blob>> = {
    'text/plain': new Blob([text], { type: 'text/plain' }),
    'text/html': new Blob([node.outerHTML], { type: 'text/html' }),
  };
  const write = () => navigator.clipboard.write([new ClipboardItem(formats)]);
  let image = files.length === 1 && files[0]!.mimeType.startsWith('image/');
  try {
    if (image) formats['image/png'] = original(get, source, 0).then(png);
    try {
      await write();
    } catch (e) {
      if (!image) throw e;
      delete formats['image/png'];
      image = false;
      await write();
    }
    copied = { get, token, source };
    message.success(image ? '已复制文字和图片，可在本页粘贴原件' : '本页粘贴可恢复全部附件，其他应用仅含文字和文件名');
  } catch {
    await navigator.clipboard.writeText(text);
    message.warning('仅复制了文字和文件名，未复制附件');
  }
}
export const BubbleActions = memo(function BubbleActions({
  item,
  disabled,
  reply,
  discuss,
  inspect,
}: {
  item: Message;
  disabled: boolean;
  reply: (id: string, summary: string) => void;
  discuss: (item: Message) => void;
  inspect: (goal?: string) => void;
}) {
  const {get}=useBot();
  const { message } = App.useApp();
  return (
    <footer className="bubble-actions">
      <Tooltip title="复制" trigger={['hover', 'focus']}>
        <button type="button" className="bubble-tool" aria-label="复制消息"
          onClick={() => void copy(get, item, message).catch((e) => message.error(problem(e)))}>
          <CopyOutlined />
        </button>
      </Tooltip>
      <Tooltip title="引用" trigger={['hover', 'focus']}>
        <button type="button" className="bubble-tool" aria-label="引用消息" disabled={disabled} onClick={(e) => {
          const body = e.currentTarget.closest('.bubble-row')?.querySelector<HTMLElement>('.bubble-content');
          reply(item.id, (body?.innerText || item.text || item.fileName || '').replace(/\s+/g, ' ').trim());
        }}>
          <CommentOutlined />
        </button>
      </Tooltip>
      <Tooltip title="讨论" trigger={['hover', 'focus']}>
        <button type="button" className="bubble-tool" aria-label="讨论" disabled={disabled} onClick={() => discuss(item)}>
          <BulbOutlined />
        </button>
      </Tooltip>
      {item.goal && item.goalTitle && (
        <Tooltip title={item.goalTitle} trigger={['hover', 'focus']}>
          <button type="button" className="bubble-tool bubble-goal" aria-label={`所属目标：${item.goalTitle}`} onClick={() => inspect(item.goal)}>
            <AimOutlined />
          </button>
        </Tooltip>
      )}
    </footer>
  );
});

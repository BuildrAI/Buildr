import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Dropdown, Image, type MenuProps } from 'antd';
import { CloseOutlined, FileImageOutlined, FileTextOutlined } from '@ant-design/icons';
import { requestDesktopImagePreview } from '../../dsh-desktop-bridge.ts';
import type { AttachmentView } from './types.ts';
import { attachmentMimeType, conversationDocumentTypes, transferredFiles } from './conversation-images.ts';

export type DraftImage = AttachmentView & { name: string; file?: File };
export function ImageThumbnail({ image, disabled = false, onRemove, menu }: { menu?: MenuProps; image: Pick<DraftImage, 'name' | 'file'> & {mimeType?:string;size?:number}; disabled?: boolean; onRemove?(): void }) {
  const [url, setUrl] = useState<string>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const pendingPreview = useRef<AbortController | null>(null);
  useEffect(() => () => { pendingPreview.current?.abort(); }, [url]);
  const openPreview = async (open: boolean) => {
    if (!open) { setPreviewOpen(false); return; }
    if (!url || pendingPreview.current) return;
    const pending = new AbortController();
    pendingPreview.current = pending;
    try {
      if (!await requestDesktopImagePreview(url, image.name, pending.signal) && !pending.signal.aborted) setPreviewOpen(true);
    } finally { if (pendingPreview.current === pending) pendingPreview.current = null; }
  };
  const type = image.file?.type || image.mimeType || '';
  const video = type.startsWith('video/'), document = conversationDocumentTypes.includes(type);
  useEffect(() => {
    if (!image.file || document) { setUrl(undefined); return; }
    if (video) { const local = URL.createObjectURL(image.file); setUrl(local); return () => URL.revokeObjectURL(local); }
    // The application permits data: images, while blob: remains blocked by its CSP.
    const reader = new FileReader(); setUrl(undefined);
    reader.onload = () => { if (typeof reader.result === 'string') setUrl(reader.result); };
    reader.readAsDataURL(image.file);
    return () => { reader.onload = null; reader.abort(); };
  }, [image.file, video, document]);
  const thumbnail = <div className={'ac-image-thumbnail'+(document?' ac-document-thumbnail':video?' ac-video-thumbnail':'')} title={image.name}>
    {document ? <><FileTextOutlined/><span className="ac-document-name">{image.name}</span><small>{Math.ceil((image.size ?? image.file?.size ?? 0)/1024)} KiB</small></> : url ? video ? <><video src={url} controls preload="metadata" playsInline aria-label={image.name}/><small>视频 · 抽样画面，不含音轨</small></> : <Image src={url} alt={image.name} width={72} height={72} preview={{ mask: <></>, visible: previewOpen, onVisibleChange: openPreview }} /> : <FileImageOutlined />}
    {onRemove && <Button type="text" size="small" className="ac-image-remove" icon={<CloseOutlined />} aria-label={(document?'移除文档 ':video?'移除视频 ':'移除图片 ') + image.name} disabled={disabled} onClick={onRemove} />}
  </div>;
  return menu && !disabled ? <Dropdown trigger={['contextMenu']} menu={menu}>{thumbnail}</Dropdown> : thumbnail;
}

export function ConversationImageInput({ images, attachmentMenu, disabled, onAdd, onRemove, onBlocked, children }: {
  attachmentMenu?(id: string): MenuProps;
  images: Omit<DraftImage, 'revision'>[]; disabled: boolean; onAdd(files: File[]): Promise<void>; onRemove(id: string): void; onBlocked(): void; children: ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  return <div className={'ac-composer' + (dragging ? ' ac-composer-dragging' : '')}
    onPaste={event => {
      const files = transferredFiles(event.clipboardData).filter(file => (/^(image|video)\//.test(attachmentMimeType(file)) || conversationDocumentTypes.includes(attachmentMimeType(file))));
      if (!files.length) return;
      event.preventDefault();
      if (disabled) onBlocked(); else void onAdd(files);
    }}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'; setDragging(!disabled); } }}
    onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); event.stopPropagation(); setDragging(false);
      if (disabled) onBlocked(); else void onAdd(transferredFiles(event.dataTransfer));
    }}>
    {images.length > 0 && <div className="ac-attachments" aria-label="待发送附件">{images.map(image => <ImageThumbnail key={image.id} menu={attachmentMenu?.(image.id)} image={image} disabled={disabled} onRemove={() => onRemove(image.id)} />)}</div>}
    {children}
    {dragging && <div className="ac-image-drop-hint">松开以添加图片、视频或文档</div>}
  </div>;
}

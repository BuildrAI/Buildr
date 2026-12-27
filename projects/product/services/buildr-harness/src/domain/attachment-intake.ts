import { documentTypes, documentBytes, attachmentName, MAX_DOCUMENT_BYTES } from './document-attachments.ts';
import { fail } from './agent-state.ts';

export const attachmentLimits = Object.freeze({
  count: 20,
  image: 20 * 1024 * 1024,
  video: 32 * 1024 * 1024,
  document: MAX_DOCUMENT_BYTES,
  total: 256 * 1024 * 1024,
});
export function attachmentByteLimit(type: string) {
  return documentTypes.includes(type)
    ? attachmentLimits.document
    : type.startsWith('video/')
      ? attachmentLimits.video
      : attachmentLimits.image;
}
export function checkedUploadId(id: string | undefined) {
  if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)))
    fail('agent_image_invalid', '附件标识无效。');
  return id;
}

export function imageBytes(input: { mimeType: string; bytes: Uint8Array; name?: string }): Buffer {
  attachmentName(input.name);
  if (documentTypes.includes(input.mimeType)) return documentBytes(input);
  if (!(input.bytes instanceof Uint8Array)) fail('agent_image_invalid', '图片内容无效。');
  const bytes = Buffer.from(input.bytes);
  if (!bytes.length || bytes.length > attachmentByteLimit(input.mimeType))
    fail(
      input.mimeType.startsWith('video/') ? 'agent_video_invalid' : 'agent_image_invalid',
      input.mimeType.startsWith('video/') ? '视频为空或超过32 MiB。' : '图片内容无效或超过20 MiB。',
      413,
    );
  const video =
    input.mimeType === 'video/webm'
      ? bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) &&
        bytes.subarray(0, 4096).includes(Buffer.from('webm'))
      : ['video/mp4', 'video/quicktime'].includes(input.mimeType) &&
        bytes.length >= 16 &&
        bytes.subarray(4, 8).toString() === 'ftyp' &&
        /^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |qt  |MSNV|dash)/.test(bytes.subarray(8, 12).toString());
  const valid =
    video ||
    (input.mimeType === 'image/png'
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : input.mimeType === 'image/jpeg'
        ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        : input.mimeType === 'image/gif'
          ? ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString())
          : input.mimeType === 'image/webp' &&
            bytes.subarray(0, 4).toString() === 'RIFF' &&
            bytes.subarray(8, 12).toString() === 'WEBP');
  if (!valid) {
    if (input.mimeType.startsWith('video/')) fail('agent_video_invalid', '视频内容与声明类型不符。');
    fail('agent_image_invalid', '图片内容与声明类型不符。');
  }
  return bytes;
}

import { useEffect, useState } from 'react';
import { Alert, Modal, Spin } from 'antd';
import { api, type ApiError } from '../../../api';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';

function LocalImagePreview({ path, close }: { path: string; close: () => void }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    // Only explicit local bitmap links use the authenticated conversation reader.
    if (!/^(?:\/(?!\/)|[a-z]:\/)/i.test(path) || /[\x00-\x1f\x7f\\]/.test(path) || path.split('/').includes('..') ||
        !/\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path)) {
      setError('仅支持预览本机的常见位图文件。');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void api('/api/v1/conversation-file', { method: 'POST', body: JSON.stringify({ path }), signal })
      .then(result => {
        if (signal.aborted) return;
        const file = result as { kind: string; content: string };
        if (file.kind === 'image' && /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,/.test(file.content)) {
          setSrc(file.content);
        } else setError('此文件不是可预览的图片。');
      })
      .catch((failure: ApiError) => {
        if (signal.aborted) return;
        if (failure.status === 404) setError('图片不存在，可能已移动或删除。');
        else if (failure.status === 403 || failure.code === 'EACCES' || failure.code === 'EPERM') setError('当前会话无权读取这张图片，请检查文件权限或刷新页面。');
        else if (failure.status === 413) setError('图片超过预览大小限制。');
        else setError('无法读取图片，请检查文件和访问权限。');
      });
    return () => controller.abort();
  }, [path]);

  return (
    <Modal open title="本地图片预览" footer={null} onCancel={close} width="min(960px, 94vw)" centered>
      {error ? <Alert type="warning" message={error} /> : src ? (
        <img className="bot-local-image" src={src} alt={path.split('/').pop()} onError={() => setError('图片格式无效或文件已损坏。')} />
      ) : <Spin />}
      <div className="bot-local-path">{path}</div>
    </Modal>
  );
}

export function AssistantReply({ text }: { text: string }) {
  const [path, setPath] = useState('');
  return <>
    <WorkbenchMarkdown text={text} onLocalFile={setPath} />
    {path && <LocalImagePreview key={path} path={path} close={() => setPath('')} />}
  </>;
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { changeFiles, readDraft, restoreFiles, saveDraft, type Attachment, type FileRef } from './draft';

export function useDiscussionDraft(profile: string, suffix: string, defaultSpace?: string) {
  const [saved] = useState(() => readDraft(profile, 'discussion'));
  const [question, editQuestion] = useState(saved.text);
  const [space, chooseScope] = useState(typeof saved.workspace === 'string' ? saved.workspace : undefined);
  const scope = space ?? defaultSpace;
  const [discussionFiles, setFiles] = useState<Attachment[]>([]);
  const [restoring, setRestoring] = useState(!!saved.files.length);
  const [missingFiles, setMissing] = useState<FileRef[]>([]);
  const [volatile, setVolatile] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const persisted = useRef(saved.files);

  useEffect(() => {
    if (!saved.files.length) return;
    let active = true;
    void restoreFiles(saved.files, undefined, suffix).then(({ available, missing }) => {
      if (!active) return;
      setFiles(available);
      setMissing(missing);
      setRestoring(false);
    });
    return () => { active = false; };
  }, [saved, suffix]);

  useLayoutEffect(() => {
    const files = restoring ? saved.files : [
      ...discussionFiles.map(({ id, name, mimeType, size }) => ({ id, name, mimeType, size })), ...missingFiles,
    ];
    // Pin the implicit workspace once editing starts, even if the workbench later switches.
    if ((question || files.length) && scope && !space) chooseScope(scope);
    const ok = saveDraft(profile, { text: question, workspace: scope, files, review: false }, 'discussion');
    setFailed(!ok);
    if (!ok) return;
    const removed = persisted.current.filter(old => !files.some(item => item.id === old.id));
    persisted.current = files;
    if (removed.length) void changeFiles([], removed.map(item => item.id), suffix).catch(() => {});
  }, [profile, suffix, question, space, scope, restoring, saved, discussionFiles, missingFiles]);

  const addFiles = async (added: Attachment[]) => {
    setFiles(prev => [...prev, ...added]);
    try { await changeFiles(added, [], suffix); }
    catch { setVolatile(prev => [...prev, ...added.map(item => item.id)]); }
  };
  const storageWarning = failed ? '无法保存讨论草稿，刷新后可能丢失或恢复旧内容。'
    : discussionFiles.some(item => volatile.includes(item.id)) ? '部分附件仅在当前页面可用，刷新后需重新添加。' : '';
  return { question, editQuestion, scope, chooseScope, discussionFiles, restoring, missingFiles, storageWarning, addFiles,
    removeFile: (id: string) => setFiles(prev => prev.filter(item => item.id !== id)),
    discardMissing: () => setMissing([]),
    clearDiscussion: () => { editQuestion(''); setFiles([]); setVolatile([]); },
  };
}

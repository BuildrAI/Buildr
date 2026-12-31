import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { changeFiles, readDraft, restoreFiles, saveDraft, type Attachment, type FileRef } from './draft';
import type { Goal, Message } from './api';
import type { useBot } from './BotPicker';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import { blankDiscussionWorkspace, discussionWorkspace, discussionWorkspaceKey } from './assistant-view-state';

export function useDiscussionDraft(profile: string, suffix: string, get: ReturnType<typeof useBot>['get'],
  workspaces: readonly {id: string}[], starting: boolean) {
  const [saved] = useState(() => readDraft(profile, 'discussion'));
  const preferenceKey = discussionWorkspaceKey(profile);
  const [remembered, remember] = useState(() => readOptionalPreference(preferenceKey));
  const [question, editQuestion] = useState(saved.text);
  const [scope, chooseScope] = useState(typeof saved.workspace === 'string' ? saved.workspace : undefined);
  const [quote, setQuote] = useState(saved.reply);
  const [pendingGoal, setPendingGoal] = useState(saved.pendingDiscussionGoal);
  const [scopeWarning, warnScope] = useState('');
  const [discussionFiles, setFiles] = useState<Attachment[]>([]);
  const [restoring, setRestoring] = useState(!!saved.files.length);
  const [missingFiles, setMissing] = useState<FileRef[]>([]);
  const [volatile, setVolatile] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const persisted = useRef(saved.files);

  // A restored draft owns its scope, including an empty or unavailable selection.
  const blank = !question && !quote && !pendingGoal && !restoring && !discussionFiles.length && !missingFiles.length;
  const defaultScope = blankDiscussionWorkspace(remembered, workspaces);
  useLayoutEffect(() => {
    if (starting && blank) chooseScope(defaultScope);
  }, [starting, blank, defaultScope]);

  const quoteMessage = useCallback((message?: Message) => {
    setQuote(message && {id: message.id, summary: message.text || message.fileName || ''});
    warnScope('');
    setPendingGoal(message?.goal);
    if (message) chooseScope(undefined);
  }, []);

  useEffect(() => {
    if (!pendingGoal) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    void get<Goal>('tasks/' + encodeURIComponent(pendingGoal), signal).then(goal => {
      if (controller.signal.aborted) return;
      if (goal.id !== pendingGoal) throw Error('目标已变化');
      chooseScope(discussionWorkspace(goal.workspaceIds));
    }).catch(() => {
      if (!controller.signal.aborted) warnScope('无法读取原目标的工作空间，未预选。请在发送前核对。');
    }).finally(() => {
      if (!controller.signal.aborted) setPendingGoal(undefined);
    });
    return () => controller.abort();
  }, [pendingGoal, get]);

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
    const ok = saveDraft(profile, {
      text: question, reply: quote, workspace: scope, pendingDiscussionGoal: pendingGoal, files, review: false,
    }, 'discussion');
    setFailed(!ok);
    if (!ok) return;
    const removed = persisted.current.filter(old => !files.some(item => item.id === old.id));
    persisted.current = files;
    if (removed.length) void changeFiles([], removed.map(item => item.id), suffix).catch(() => {});
  }, [profile, suffix, question, quote, scope, pendingGoal, restoring, saved, discussionFiles, missingFiles]);

  const addFiles = async (added: Attachment[]) => {
    setFiles(prev => [...prev, ...added]);
    try { await changeFiles(added, [], suffix); }
    catch { setVolatile(prev => [...prev, ...added.map(item => item.id)]); }
  };
  const storageWarning = failed ? '无法保存讨论草稿，刷新后可能丢失或恢复旧内容。'
    : discussionFiles.some(item => volatile.includes(item.id)) ? '部分附件仅在当前页面可用，刷新后需重新添加。' : '';
  return { question, editQuestion, quote, quoteMessage, scope, resolvingScope: !!pendingGoal, scopeWarning,
    chooseScope: (value?: string) => {
      warnScope('');
      chooseScope(value);
      remember(value ?? null);
      writeOptionalPreference(preferenceKey, value ?? '');
    },
    discussionFiles, restoring, missingFiles, storageWarning, addFiles,
    removeFile: (id: string) => setFiles(prev => prev.filter(item => item.id !== id)),
    discardMissing: () => setMissing([]),
    clearDiscussion: () => { editQuestion(''); quoteMessage(); chooseScope(undefined); setFiles([]); setVolatile([]); },
  };
}

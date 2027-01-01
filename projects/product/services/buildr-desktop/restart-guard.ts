export const reasons = {
  assistant: '助手里有未发送的消息或附件，请先处理草稿。',
  discussion: '助手讨论里有未发送的消息或附件，请先处理讨论草稿。',
  conversation: '对话里有未发送的消息或附件，请先处理对话草稿。',
  editor: '页面编辑器阻止了退出，请先保存文件或文章。',
  form: '页面有尚未提交的输入，请先保存或撤销修改。',
  loading: '页面仍在加载，请等加载完成。',
  changed: '检查期间窗口或页面发生了变化，请等页面稳定。',
  unavailable: '未能检查页面的保存状态，请确认页面响应正常。',
  connecting: '正在连接本机服务，请等连接完成。',
  compiling: '已有编译正在进行，请等待编译结果。',
};

// Serialized into the renderer. Never return a key, path or draft content.
export function inspectPage(restart: boolean): keyof typeof reasons | null {
  if (document.readyState !== 'complete') return 'loading';
  if (!window.dispatchEvent(new Event('beforeunload', {cancelable: true}))) return 'editor';
  if (restart) {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)!;
      const discussion = key.startsWith('buildr.assistant.discussion.draft.v1:');
      if (discussion || key.startsWith('buildr.assistant.draft.v1')) {
        const draft = JSON.parse(sessionStorage.getItem(key)!);
        if (draft?.text?.trim() || draft?.files?.length || draft?.unavailable?.length)
          return discussion ? 'discussion' : 'assistant';
      } else if (key.startsWith('buildr.agent-conversation.draft:') && !key.endsWith(':migrated')) {
        const raw = sessionStorage.getItem(key) || '';
        let text = raw;
        if (raw.startsWith('{')) {
          try {
            const value = JSON.parse(raw);
            if (typeof value?.text === 'string') text = value.text;
          } catch { /* Plain text can also start with a brace. */ }
        }
        if (text.trim()) return 'conversation';
      } else if (key.startsWith('buildr.agent-conversation.attachments:')) {
        const files = JSON.parse(sessionStorage.getItem(key)!);
        if (Object.values(files || {}).some(items => Array.isArray(items) && items.length)) return 'conversation';
      }
    }
  }
  return window.dispatchEvent(new Event('buildr:check-edits', {cancelable: true})) ? null : 'form';
}

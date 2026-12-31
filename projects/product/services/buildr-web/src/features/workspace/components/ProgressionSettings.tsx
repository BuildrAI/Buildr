import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, App, Button, Input, Skeleton, Tag } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { workspaceApi } from '../api/workspace-api';
import type { WorkspaceProgression } from '../api/workspace-client';

export type ProgressionDraft = { revision: number; text: string };
type Props = {
  workspaceId: string;
  drafts: Map<string, ProgressionDraft>;
  disabled: boolean;
  setSaving: (saving: boolean) => void;
  setChanged: (changed: boolean | 'conflict') => void;
};

export function ProgressionSettings({ workspaceId, drafts, disabled, setSaving, setChanged }: Props) {
  const { message } = App.useApp();
  const [current, setCurrent] = useState<WorkspaceProgression>();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    setError('');
    void workspaceApi.progression(workspaceId, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      if (data.workspaceId !== workspaceId) throw Error('工作空间已变化，请重新读取。');
      const draft = drafts.get(workspaceId);
      if (draft?.text === data.supplement) drafts.delete(workspaceId);
      setCurrent(data);
      setText(draft?.text ?? data.supplement);
      setChanged(drafts.has(workspaceId) && (draft?.revision !== data.revision ? 'conflict' : true));
    }).catch(e => { if (!controller.signal.aborted) setError(e.message || '读取失败'); });
    return () => { mounted.current = false; controller.abort(); };
  }, [workspaceId, drafts, retry, setChanged]);

  const draft = drafts.get(workspaceId);
  const conflict = draft && current && draft.revision !== current.revision;
  function edit(value: string, revision: number) {
    setText(value);
    setError('');
    if (value === current?.supplement) drafts.delete(workspaceId);
    else drafts.set(workspaceId, { text: value, revision });
    setChanged(drafts.has(workspaceId) && (revision !== current?.revision ? 'conflict' : true));
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!current || !draft || conflict || disabled) return;
    setSaving(true);
    try {
      const saved = await workspaceApi.saveProgression(workspaceId, draft.revision, text);
      if (!mounted.current) return;
      if (saved.workspaceId !== workspaceId) throw Error('保存结果待核对');
      drafts.delete(workspaceId);
      setCurrent(saved);
      setText(saved.supplement);
      setChanged(false);
      setError('');
      void message.success('默认推进目标已保存');
    } catch (e) {
      if (!mounted.current) return;
      if ((e as {code?: string}).code === 'development_workbench_conflict') { setChanged('conflict'); setRetry(i => i + 1); }
      else setError(e instanceof Error ? e.message : '保存结果待核对');
    } finally {
      if (mounted.current) setSaving(false);
    }
  }
  return <form id="workspace-progression-form" className="plans-form" onSubmit={save}>
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setRetry(i => i + 1)}>重新读取</Button>} />}
    {!current ? !error && <Skeleton active /> : <>
      <h3>默认推进目标</h3>
      <small>{current.boundary}</small>
      <div className="plan-summary workspace-progression-base">
        <strong>基础推进要求</strong> <Tag>内置</Tag>
        {current.baseRequirements.map(item => <div key={item}><CheckOutlined />{item}</div>)}
      </div>
      <label>工作空间补充要求
      <Input.TextArea id="workspace-supplement" value={text} disabled={disabled} maxLength={2000}
        autoSize={{ minRows: 5, maxRows: 12 }} placeholder="例如：关键流程变更需在本地验证真实业务场景。"
        onChange={e => edit(e.target.value, draft?.revision ?? current.revision)} />
      </label>
      <small>补充要求与基础要求一起生效。留空时仅使用基础要求。</small>
      {conflict && <Alert type="warning" showIcon message="推进目标已更新，当前输入已保留" description={<>
        <p>最新内容：{current.supplement || '仅使用基础要求'}</p>
        <div className="plans-footer workspace-settings-conflict-actions">
          <Button size="small" onClick={() => edit(current.supplement, current.revision)}>使用最新内容</Button>
          <Button size="small" onClick={() => edit(text, current.revision)}>保留输入继续编辑</Button>
        </div>
      </>} />}
    </>}
  </form>;
}

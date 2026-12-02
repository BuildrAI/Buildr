import { useState, type FormEvent } from 'react';
import { Alert, Button, Input, Modal } from 'antd';
import { WorkDetailMenu } from './WorkDetailMenu';
import { executionSessionKey, type WorkbenchPullRequest } from '../execution-session-pull-requests';

export type WorkSession = { label: string; sessionId: string; deviceId?: string };
type SessionChange = { addExecutionSession: WorkSession } | { removeExecutionSession: Omit<WorkSession, 'label'> };
type SessionForm = { revision: number; editing: boolean; label: string; sessionId: string; deviceId: string };

export function ExecutionSessionSection({ sessions = [], pullRequests, revision, onUpdate, onOpenSession, opening }: {
  sessions?: WorkSession[];
  pullRequests?: ReadonlyMap<string, readonly WorkbenchPullRequest[]>;
  revision: number;
  opening?: boolean;
  onUpdate(observed: number, change: SessionChange): Promise<void>;
  onOpenSession?(session: WorkSession): void | Promise<void>;
}) {
  const [form, setForm] = useState<SessionForm | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  function edit(session?: WorkSession) {
    setError('');
    setForm({ revision, editing: Boolean(session), label: session?.label ?? '', sessionId: session?.sessionId ?? '', deviceId: session?.deviceId ?? '' });
  }
  async function update(observed: number, change: SessionChange) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await onUpdate(observed, change);
      setForm(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '执行会话关联更新失败。');
    } finally {
      setSaving(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    const deviceId = form.deviceId.trim();
    void update(form.revision, { addExecutionSession: {
      label: form.label.trim(), sessionId: form.sessionId.trim(), ...(deviceId ? { deviceId } : {}),
    } });
  }
  return <section className="task-reader-section development-work-section">
    <div className="development-section-heading">
      <h3>执行会话</h3>
      <Button type="link" size="small" disabled={saving || sessions.length >= 12} onClick={() => edit()}>关联会话</Button>
    </div>
    {!form && error && <Alert type="error" showIcon message={error} />}
    {sessions.length > 0 ? <ul className="development-associations">
      {sessions.map(({ label, sessionId, deviceId }) => {
        const key = executionSessionKey({ sessionId, deviceId });
        const requests = pullRequests?.get(key);
        return <li className="development-association-row" key={key}>
          <div className="development-association-copy">
            <strong>{label}</strong><small>{deviceId ?? '本机'} · {sessionId}</small>
            {requests && requests.length > 0 && <ul className="development-session-prs" aria-label="关联 PR">
              {requests.map(pr => <li key={pr.url}>
                <a href={pr.url} target="_blank" rel="noopener noreferrer">{pr.label}</a>
                <small>{pr.statusLabel}</small>
              </li>)}
            </ul>}
          </div>
          <div className="development-work-actions">
            {onOpenSession && <Button type="link" size="small" disabled={saving || opening} onClick={() => void onOpenSession({ label, sessionId, deviceId })}>打开会话</Button>}
            <WorkDetailMenu label={`会话操作 ${label}`} disabled={saving} menu={{
              items: [
                { key: 'rename', label: '改显示名' },
                { key: 'remove', label: '解除关联', danger: true },
              ],
              onClick: ({ key }) => {
                if (key === 'rename') edit({ label, sessionId, deviceId });
                else if (key === 'remove') void update(revision, { removeExecutionSession: { sessionId, deviceId } });
              },
            }} />
          </div>
        </li>;
      })}
    </ul> : <p className="development-material-meta">暂无关联会话</p>}
    {form && <Modal open title={form.editing ? '更改会话显示名' : '关联执行会话'} onCancel={() => setForm(null)}
      closable={!saving} keyboard={!saving} maskClosable={false} footer={null}>
      <form className="development-work-form" onSubmit={submit}>
        {error && <Alert type="error" showIcon message={error} />}
        <label>显示名<Input autoFocus required maxLength={160} value={form.label} onChange={event => setForm({ ...form, label: event.target.value })} /></label>
        <label>Cindy 会话 ID<Input required maxLength={256} readOnly={form.editing} value={form.sessionId} onChange={event => setForm({ ...form, sessionId: event.target.value })} /></label>
        <label>设备 ID<Input maxLength={256} readOnly={form.editing} placeholder="留空使用本机" value={form.deviceId} onChange={event => setForm({ ...form, deviceId: event.target.value })} /></label>
        <div className="development-work-actions">
          <Button disabled={saving} onClick={() => setForm(null)}>取消</Button>
          <Button type="primary" htmlType="submit" loading={saving} disabled={!form.label.trim() || !form.sessionId.trim()}>保存</Button>
        </div>
      </form>
    </Modal>}
  </section>;
}

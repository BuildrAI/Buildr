import { useState, type FormEvent } from 'react';
import { Alert, Button, Input, Modal } from 'antd';
import { DownOutlined, RightOutlined } from '@ant-design/icons';
import { hasActiveSessionPullRequest, orderExecutionSessions } from '../development-workbench-presentation';
import { WorkDetailMenu } from './WorkDetailMenu';
import {
  executionSessionKey, executionSessionLabel, parseCindyTaskLink,
  type SessionChange, type WorkSession, type WorkSessionPlacement, type WorkbenchPullRequest,
} from '../execution-session-pull-requests';

type SessionForm = { revision: number; existing?: WorkSession; label: string; sessionId: string; deviceId: string };

export function ExecutionSessionSection({ sessions = [], placements, pullRequests, revision, onUpdate, onOpenSession, opening, readOnly }: {
  sessions?: WorkSession[];
  placements?: ReadonlyMap<string, WorkSessionPlacement>;
  pullRequests?: ReadonlyMap<string, readonly WorkbenchPullRequest[]>;
  revision: number;
  opening?: boolean;
  readOnly?: boolean;
  onUpdate?(observed: number, change: SessionChange): Promise<void>;
  onOpenSession?(session: WorkSession): void | Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [form, setForm] = useState<SessionForm | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  function edit(session?: WorkSession) {
    setError('');
    setForm({
      revision, existing: session, label: session?.customLabel ? session.label : '',
      sessionId: session?.sessionId ?? '', deviceId: session?.deviceId ?? '',
    });
  }

  async function update(observed: number, change: SessionChange) {
    if (saving || !onUpdate) return;
    setSaving(true);
    setError('');
    try {
      await onUpdate(observed, change);
      if ('addExecutionSession' in change) setExpanded(true);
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
    const label = form.label.trim();
    const target = { sessionId: form.sessionId.trim(), ...(deviceId ? { deviceId } : {}) };
    if (form.existing) {
      void update(form.revision, { addExecutionSession: {
        ...target, label: label || form.existing.label, customLabel: Boolean(label),
      } });
    } else {
      void update(form.revision, { addExecutionSession: { ...target, ...(label ? { label, customLabel: true } : {}) } });
    }
  }

  function changeSessionId(value: string) {
    if (!form) return;
    const link = parseCindyTaskLink(value);
    setForm(link ? { ...form, sessionId: link.sessionId, deviceId: link.deviceId ?? '' } : { ...form, sessionId: value });
  }

  const ordered = orderExecutionSessions(sessions, pullRequests);
  const hasActivePr = hasActiveSessionPullRequest(sessions, pullRequests);
  const total = ordered.length;

  return <section className="development-dock-section" aria-label="执行会话">
    <div className="development-section-heading">
      <h3 className="development-dock-title">
        <button type="button" className="development-disclosure-row" aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
          <span>执行会话</span>
          {total > 0
            ? <span className="development-section-count">{total}</span>
            : <span className="development-section-muted">暂无</span>}
          {!expanded && hasActivePr && <span className="development-dock-badge">PR 跟进中</span>}
        </button>
      </h3>
      {!readOnly && <Button type="link" size="small" disabled={saving || sessions.length >= 12} onClick={() => edit()}>关联会话</Button>}
    </div>
    {!form && error && <Alert type="error" showIcon message={error} />}
    {expanded && (total > 0 ? (
      <ul className="development-associations">
        {ordered.map(session => {
          const { sessionId, deviceId } = session;
          const key = executionSessionKey(session);
          const placement = placements?.get(key);
          const label = executionSessionLabel(session, placement);
          const requests = pullRequests?.get(key);
          const unavailable = Boolean(placement && !placement.available);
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
              {onOpenSession && <Button type="link" size="small" disabled={saving || opening || unavailable}
                onClick={() => void onOpenSession(session)}>打开会话</Button>}
              {!readOnly && <WorkDetailMenu label={`会话操作 ${label}`} disabled={saving} menu={{
                items: [
                  { key: 'rename', label: '改显示名' },
                  { key: 'remove', label: '解除关联', danger: true },
                ],
                onClick: ({ key }) => {
                  if (key === 'rename') edit(session);
                  else if (key === 'remove') void update(revision, { removeExecutionSession: { sessionId, deviceId } });
                },
              }} />}
            </div>
          </li>;
        })}
      </ul>
    ) : <p className="development-material-meta">暂无关联会话</p>)}
    {form && <Modal open title={form.existing ? '更改会话显示名' : '关联执行会话'} onCancel={() => { if (!saving) setForm(null); }}
      closable={!saving} keyboard={!saving} maskClosable={false} footer={null}>
      <form className="development-work-form" onSubmit={submit}>
        {error && <Alert type="error" showIcon message={error} />}
        <label>Cindy 会话 ID<Input autoFocus={!form.existing} required maxLength={1024} readOnly={Boolean(form.existing)}
          placeholder="粘贴 Cindy 任务链接或填写 ID" value={form.sessionId} onChange={event => changeSessionId(event.target.value)} /></label>
        <label>设备 ID<Input maxLength={256} readOnly={Boolean(form.existing)} placeholder="留空使用本机"
          value={form.deviceId} onChange={event => setForm({ ...form, deviceId: event.target.value })} /></label>
        <label>显示名<Input autoFocus={Boolean(form.existing)} maxLength={160} value={form.label}
          placeholder="留空使用 Cindy 会话标题" onChange={event => setForm({ ...form, label: event.target.value })} /></label>
        <div className="development-work-actions">
          <Button disabled={saving} onClick={() => setForm(null)}>取消</Button>
          <Button type="primary" htmlType="submit" loading={saving} disabled={!form.sessionId.trim()}>保存</Button>
        </div>
      </form>
    </Modal>}
  </section>;
}

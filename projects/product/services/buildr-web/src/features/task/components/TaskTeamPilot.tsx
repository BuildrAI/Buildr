import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, Space, Tag, Typography } from 'antd';
import { api } from '../../../api';

const statuses = { queued: '等待执行', running: '执行中', recovery_required: '待恢复', completed: '已完成', failed: '执行失败' };
type Run = { runId: string; attempt: number; status: keyof typeof statuses; baseCommit: string; candidateCommit: string | null; summary: string | null };
type Pilot =
  | { enabled: false }
  | { enabled: true; signedIn: false }
  | { enabled: true; signedIn: true; username: string; canStart: boolean; canRetry: boolean; revision: string; run: Run | null };

export function TaskTeamPilot({ workspaceId, taskId }: { workspaceId: string; taskId: string }) {
  const endpoint = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}/team-pilot`;
  const [pilot, setPilot] = useState<Pilot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm<{ username: string; password: string }>();
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const data = await api(endpoint, { signal, headers: { 'x-buildr-session': '' } }) as Pilot;
    if (!signal?.aborted) setPilot(data);
  }, [endpoint]);
  const report = (cause: unknown) => setError(cause instanceof Error ? cause.message : '团队执行操作失败。');

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [refresh]);

  const currentRun = pilot?.enabled && pilot.signedIn ? pilot.run : null;
  const status = currentRun?.status;
  useEffect(() => {
    if (status !== 'queued' && status !== 'running') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        await refresh(controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted) report(cause);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 1200);
      }
    };
    timer = setTimeout(() => void poll(), 750);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh, status]);

  async function act(action: string, body: object) {
    setBusy(true);
    setError('');
    try {
      await api(`${endpoint}/${action}`, { method: 'POST', body: JSON.stringify(body) });
      await refresh();
    } catch (cause) {
      report(cause);
    } finally {
      if (action === 'login') form.resetFields(['password']);
      setBusy(false);
    }
  }

  if (!pilot?.enabled) return null;
  return <Card size="small" title="团队执行 · 云验证">
    <Space direction="vertical" size="small" style={{ display: 'flex' }}>
      {error && <Alert type="error" showIcon message={error} />}
      {!pilot.signedIn ? <Form form={form} layout="inline" onFinish={values => void act('login', values)}>
        <Form.Item name="username" rules={[{ required: true, message: '请输入用户名' }]}>
          <Input aria-label="试点用户名" autoComplete="username" placeholder="试点用户名" />
        </Form.Item>
        <Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
          <Input.Password aria-label="试点密码" autoComplete="current-password" placeholder="试点密码" />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={busy}>登录</Button>
      </Form> : <>
        <Space wrap>
          <Typography.Text>{pilot.username}</Typography.Text>
          <Button size="small" disabled={busy} onClick={() => void refresh().catch(report)}>刷新执行状态</Button>
          <Button size="small" onClick={() => void act('logout', {})} disabled={busy}>退出试点账号</Button>
          {pilot.canStart && (!status || status === 'failed' || status === 'completed') &&
            <Button type="primary" onClick={() => void act('runs', { revision: pilot.revision, requestId: crypto.randomUUID() })} loading={busy}>提交后台验证</Button>}
          {pilot.canRetry && currentRun?.status === 'recovery_required' &&
            <Button onClick={() => void act('retry', { runId: currentRun.runId, attempt: currentRun.attempt })} loading={busy}>重试执行</Button>}
        </Space>
        {currentRun ? <>
          <Space wrap>
            <Tag>{statuses[currentRun.status]}</Tag>
            <Typography.Text>执行尝试 {currentRun.attempt}</Typography.Text>
            <Typography.Text code copyable>{currentRun.candidateCommit ?? currentRun.baseCommit}</Typography.Text>
          </Space>
          {currentRun.summary && <Typography.Text>{currentRun.summary}</Typography.Text>}
        </> : <Typography.Text type="secondary">尚无执行记录。</Typography.Text>}
      </>}
    </Space>
  </Card>;
}

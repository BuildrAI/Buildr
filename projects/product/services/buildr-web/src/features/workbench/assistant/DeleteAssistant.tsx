import { useState } from 'react';
import { Alert, App, Button, Checkbox, Input, Modal } from 'antd';
import { api } from '../../../api';
import { problem } from './api';
import { instancesPath } from './instance';
import type { Retirement } from './retirement';

type Impact = {
  native: number;
  nativePending: boolean;
  id: string;
  state: 'preview';
  ticket: string;
  extras: string[];
  active: number;
  goals: number;
  tasks: number;
  discussions: number;
  messages: number;
  conversations: number;
  retained: number;
  plans: number;
  runs: number;
  attachments: number;
  receipts: number;
};
export function DeleteAssistant({
  id,
  name,
  resume = false,
  retire,
}: {
  id: string;
  name: string;
  resume?: boolean;
  retire: (item: Retirement) => void;
}) {
  const url = `${instancesPath}/${id}/deletion`;
  const [impact, show] = useState<Impact>();
  const [busy, wait] = useState(false);
  const [typed, type] = useState('');
  const [native, setNative] = useState(false);
  const [extras, approve] = useState(false);
  const { message } = App.useApp();
  const allowed = impact && !impact.active && name === typed && (!impact.extras.length || extras);
  async function run(confirm = false) {
    if (busy || (confirm && !allowed)) return;
    wait(true);
    try {
      const body = confirm
        ? { action: 'confirm', name, confirmation: typed, ticket: impact!.ticket, extras: impact!.extras, native }
        : { action: 'preview', name };
      const result = (await api(url, {
        method: 'POST',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      })) as Impact | Retirement;
      if (result.id !== id) throw Error('助手身份不匹配。');
      if (!confirm && result.state === 'preview') {
        show(result);
        setNative(false);
        type('');
        approve(false);
      } else if (confirm && result.state === 'deleted') {
        show(undefined);
        retire(result);
      } else throw Error('删除结果无法核实。');
    } catch (error) {
      show(undefined);
      const check = (await api(url, { signal: AbortSignal.timeout(8000) }).catch(() => null)) as Retirement | null;
      if (check?.id === id && (check.state === 'deleted' || check.state === 'pending')) {
        retire(check);
        if (check.state === 'pending') message.warning('清理未完成，助手已冻结。请从列表继续清理。' + problem(error));
      } else message.error((!check && confirm ? '删除结果待核对，请刷新列表。' : '') + problem(error));
    } finally {
      wait(false);
    }
  }
  const button = (
    <Button danger loading={busy && !impact} onClick={() => void run()}>
      {resume ? `继续清理 · ${name}` : '删除助手'}
    </Button>
  );
  return (
    <>
      {resume ? (
        button
      ) : (
        <section className="bot-danger">
          <strong>危险操作</strong>
          <p>永久删除此助手和专属记录。请先查看影响范围，此操作不可撤销。</p>
          {button}
        </section>
      )}
      <Modal
        title={resume ? '继续清理助手' : '删除助手'}
        open={!!impact}
        centered
        destroyOnHidden
        onCancel={() => {
          if (!busy) show(undefined);
        }}
        closable={!busy}
        maskClosable={false}
        footer={
          <>
            <Button disabled={busy} onClick={() => show(undefined)}>
              取消
            </Button>
            <Button disabled={busy} onClick={() => void run()}>
              重新预览
            </Button>
            <Button type="primary" danger loading={busy} disabled={!allowed} onClick={() => void run(true)}>
              永久删除
            </Button>
          </>
        }
      >
        {impact && (
          <div className="bot-delete-preview">
            <p>
              将永久清理 <strong>{name}</strong>（{id.slice(0, 8)}）的专属数据，包括归档、失败、已取消及未完成的记录。
            </p>
            <dl>
              {Object.entries({
                目标: impact.goals,
                任务: impact.tasks,
                讨论: impact.discussions,
                主聊及事件: impact.messages,
                执行及讨论会话: impact.conversations,
                回执: impact.receipts,
                计划: impact.plans,
                计划运行: impact.runs,
                附件: impact.attachments,
              }).map(([label, n]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{n}</dd>
                </div>
              ))}
            </dl>
            <p>
              同时清理配置、私有工作目录、草稿与队列。仅解除外部关联，保留工作空间、工程任务和证据、代码、原件、账号、独立及共享会话（保留关联会话{' '}
              {impact.retained} 个）。
            </p>
            <p>
              默认保留原生历史。共享、占用或归属不明的历史不会删除。不承诺销毁物理磁盘、备份或第三方副本。其他客户端重连后清理，尚未确认清除。
            </p>
            {impact.nativePending && (
              <Alert type="warning" message="上次原生历史清理未确认。勾选后重新核实；不勾选则保留剩余历史。" />
            )}
            {!!impact.native && (
              <Checkbox checked={native} onChange={(e) => setNative(e.target.checked)}>
                一并永久删除已核实独占的 {impact.native} 项原生历史
              </Checkbox>
            )}
            {!!impact.extras.length && (
              <>
                <strong>私有目录还有以下内容，请先移出需保留的成果：</strong>
                <ul>
                  {impact.extras.map((file) => (
                    <li key={file}>{file}</li>
                  ))}
                </ul>
                <Checkbox checked={extras} onChange={(e) => approve(e.target.checked)}>
                  我确认一并永久删除上述额外内容
                </Checkbox>
              </>
            )}
            {impact.active ? (
              <Alert
                type="warning"
                message={`仍有 ${impact.active} 项执行或占用未解除。不会自动取消，请安全结束后重新预览。`}
              />
            ) : (
              <label>
                输入助手名称「{name}」以确认删除
                <Input
                  aria-label="确认助手名称"
                  value={typed}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(e) => type(e.target.value)}
                />
              </label>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

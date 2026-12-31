import { useState, type FormEvent } from 'react';
import { Alert, Button, Input } from 'antd';
import { ACTION_LABELS, useAgentActionFeedback } from '../../../components/AgentActionFeedback';
import { DrawerShell } from '../../../components/DrawerShell';
import { workspaceApi } from '../api/workspace-api';
import '../../workbench/plans/plans.css';

type Props = { onBack: () => void; standalone?: boolean };

export function WorkspaceAgentAction({ onBack, standalone }: Props) {
  const { generatePrompt, updateInput, promptResult, preparing, error } = useAgentActionFeedback(onBack);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [targetPath, setTargetPath] = useState('');
  const submitWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    if (preparing || !name.trim() || !description.trim()) return;
    await generatePrompt(async () => (await workspaceApi.workspaceCreatePrompt({ name, description, targetPath })).prompt, ACTION_LABELS.workspace);
  };
  const footer = <div className="plans-footer">
    <Button onClick={onBack} disabled={preparing}>{standalone ? '取消' : '返回'}</Button>
    <Button type="primary" htmlType="submit" form="agent-action-form" loading={preparing}
      disabled={!name.trim() || !description.trim()}>生成工作空间指令</Button>
  </div>;
  const content = <div className="plans-form">
    {!standalone && <h3>创建工作空间</h3>}
    <div className="plan-summary">生成指令后，复制给智能体执行。仅生成或复制指令不会创建工作空间。</div>
    {error && <Alert id="agent-action-error" type="error" message={error} />}
    <form id="agent-action-form" className="plans-form" onSubmit={submitWorkspace}>
      <label>工作空间名称
        <Input id="action-name" autoComplete="off" required value={name} onChange={event => updateInput(() => setName(event.target.value))} />
      </label>
      <label>目标位置（可选）
        <Input id="action-target" autoComplete="off" placeholder="不确定时留空，由智能体询问" value={targetPath} onChange={event => updateInput(() => setTargetPath(event.target.value))} />
      </label>
      <label>说明
        <Input.TextArea id="action-description" rows={4} required value={description} onChange={event => updateInput(() => setDescription(event.target.value))} />
      </label>
    </form>
    {promptResult(ACTION_LABELS.workspace)}
  </div>;
  return standalone ? <DrawerShell open title="让智能体创建工作空间" width="min(510px, 100vw)" onClose={onBack}
    closeDisabled={preparing} maskClosable={!preparing} keyboard={!preparing} footer={footer}>{content}</DrawerShell>
    : <>{content}{footer}</>;
}

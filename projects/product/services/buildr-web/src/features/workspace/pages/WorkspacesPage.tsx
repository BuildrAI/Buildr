import { useCallback, useContext, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { App, Button } from 'antd';
import { PlusOutlined, ReloadOutlined, RobotOutlined } from '@ant-design/icons';
import { WorkEnvironmentVisibleContext } from '../../../app/work-environment-visibility';
import { useAppShell } from '../../../app/AppShellContext';
import { useCindyEmbed, withCindyEmbed } from '../../../app/cindy-embed';
import { workspaceHomePath } from '../../../lib/labels';
import { workspacePreparationApi, type WorkspacePreparation } from '../api/workspace-preparation-api';
import type { WorkspaceResponse } from '../api/workspace-api';
import { AddWorkspaceDialog } from '../components/AddWorkspaceDialog';
import { WorkspaceSettingsDrawer } from '../components/WorkspaceSettingsDrawer';
import { WorkspaceAgentAction } from '../components/WorkspaceAgentAction';
import { WorkspaceDetails } from '../components/WorkspaceDetails';
import { WorkspacesCatalogView, type WorkspaceEntry } from '../components/WorkspacesCatalogView';
import { useWorkspaceCatalog } from './useWorkspaceCatalog';

export type Management = {
  directAdd?: boolean;
  onLeave(): void;
  onSaved(id: string, data: WorkspaceResponse): void;
};

export function WorkspacesPage({ management }: { management?: Management }) {
  const { message: notifications } = App.useApp();
  const [incoming, setIncoming] = useState<WorkspacePreparation | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(!!management?.directAdd);
  const [preparation, setPreparation] = useState<WorkspacePreparation | null>(null);
  const [agent, showAgent] = useState(false);
  const [details, inspect] = useState<WorkspaceEntry>();
  const [editing, edit] = useState<string>();
  const [added, setAdded] = useState(0);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const cindyEmbed = useCindyEmbed();
  const visible = useContext(WorkEnvironmentVisibleContext);
  const stayOnCatalog = !!management || !visible || searchParams.get('catalog') === '1';
  const { openAgentAction, setBreadcrumbParts, openWorkspaceSettings, workspaceRegistryRevision, refreshWorkspaceRegistry } = useAppShell();
  const onOpenWorkspace = useCallback((workspaceId: string, replace: boolean) => {
    navigate(withCindyEmbed(workspaceHomePath(workspaceId), cindyEmbed), { replace });
  }, [navigate, cindyEmbed]);
  const onRecoveryPrompt = useCallback((prompt: string) => {
    openAgentAction('workspace-recovery', { prompt });
  }, [openAgentAction]);
  const onPreparationStart = useCallback((value: WorkspacePreparation) => {
    setPreparation(null);
    setIncoming(value);
    setOpening(value.workspaceId);
    setAddOpen(true);
  }, []);
  const { registry, message, removing, refreshing, failure, setFailure, refresh, remove, readRegistry } = useWorkspaceCatalog({
    stayOnCatalog, onOpenWorkspace, onRecoveryPrompt, onPreparationStart,
    workspaceRegistryRevision, onRegistryChanged: refreshWorkspaceRegistry,
  });
  useEffect(() => {
    if (!management) setBreadcrumbParts(['工作空间']);
  }, [management, setBreadcrumbParts]);

  const openPreparedWorkspace = async (entry: WorkspaceEntry) => {
    if (!entry.workspace?.id || opening) return;
    setIncoming(null);
    setPreparation(null);
    setOpening(entry.workspace.id);
    setFailure('');
    try {
      const next = await workspacePreparationApi.open(entry.workspace.id);
      if ('ready' in next) {
        onOpenWorkspace(next.workspaceId, false);
        setOpening(null);
      } else onPreparationStart(next);
    } catch (error) {
      setOpening(null);
      setFailure(error instanceof Error ? error.message : '工作空间暂时无法打开。');
    }
  };
  const inProgress = preparation?.status === 'preparing';
  const resume = inProgress || preparation?.status === 'failed';
  const disabled = !!removing || refreshing;
  const controls = <>
    <Button type="text" aria-label="刷新工作空间" title="刷新工作空间" icon={<ReloadOutlined />} loading={refreshing}
      disabled={!!removing} onClick={() => void refresh()} />
    <Button id={management ? undefined : registry?.workspaces.length ? 'create-workspace-agent' : 'empty-create-workspace'} type="text"
      title="让智能体创建" aria-label="让智能体创建" icon={<RobotOutlined />} onClick={() => showAgent(true)}>
      <span className="wm-agent-label">让智能体创建</span>
    </Button>
    <Button id={management ? undefined : registry?.workspaces.length ? 'add-workspace' : 'empty-add-workspace'} type="primary" icon={<PlusOutlined />}
      aria-label="添加工作空间" title="添加工作空间" disabled={disabled || !registry} onClick={() => {
        setOpening(null);
        setIncoming(null);
        setAddOpen(true);
      }}><span className="plans-create-label">添加工作空间</span></Button>
  </>;
  const settings = management ? edit : openWorkspaceSettings;
  return <>
    <WorkspacesCatalogView key={added} entries={registry?.workspaces ?? null} toolbar={controls}
      description={!management && '工作空间是你和智能体共同工作的顶层目录。登记仅保存本机入口，不移动目录或修改源资产。'}
      message={resume ? <Button type="text" onClick={() => { setIncoming(preparation); setAddOpen(true); }}>
        {inProgress ? '查看准备进度' : '继续准备'}</Button> : message}
      error={failure} removing={removing} refreshing={refreshing} onRetry={() => void refresh()}
      onOpen={management ? undefined : openPreparedWorkspace} onDetails={inspect} onSettings={settings} />
    {agent && <WorkspaceAgentAction standalone onBack={() => showAgent(false)} />}
    {details && !editing && <WorkspaceDetails entry={details} removing={!!removing} readRegistry={readRegistry}
      remove={remove} edit={id => { if (!management) inspect(undefined); settings(id); }} close={() => inspect(undefined)} />}
    {management && editing && <WorkspaceSettingsDrawer editing open workspaceId={editing} onClose={() => edit(undefined)}
      onSaved={(id, data) => { inspect(undefined); management.onSaved(id, data); }} />}
    <AddWorkspaceDialog incoming={incoming} open={addOpen} onProgress={setPreparation} onClose={() => {
      if (!inProgress) setOpening(null);
      setIncoming(null);
      setAddOpen(false);
      if (management?.directAdd && !inProgress) management.onLeave();
    }} onSettled={value => {
      refreshWorkspaceRegistry();
      if (value.status === 'ready' || !addOpen) setOpening(null);
      if (value.status === 'ready') {
        if (opening && opening === value.workspaceId) onOpenWorkspace(opening, false);
        else { setAdded(n => n + 1); void notifications.success(`已添加「${value.name}」`); }
      }
    }} />
  </>;
}

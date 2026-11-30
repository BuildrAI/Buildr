import { useEffect, useState } from 'react';
import { Alert, Button, Descriptions, Empty, List, Space, Spin, Tabs, Tag } from 'antd';
import { ExpandOutlined } from '@ant-design/icons';
import { DrawerShell } from '../../../components/DrawerShell';
import { FileSystemActions } from '../../../components/FileSystemActions';
import { MarkdownReader } from '../../../components/MarkdownReader';
import {
  agentAssetsApi,
  type EffectiveSkillDetail,
  type EffectiveSkillFile,
  type EffectiveSkillSummary,
} from '../api/agent-assets-api';
import {
  effectiveSkillOwnershipLabel,
  effectiveSkillScopeLabel,
  effectiveSkillStatusLabel,
  resolveSkillLink,
} from '../skill-presentation';

type Props = {
  open: boolean;
  entryId: string | null;
  summary?: EffectiveSkillSummary;
  onClose: () => void;
  onOpenManifestSkill?: (id: string) => void;
};

const statusColor = (status: EffectiveSkillSummary['status']) =>
  status === 'conflict' ? 'warning' : status === 'modified' ? 'processing' : 'success';

export function EffectiveSkillDetailDrawer({
  open,
  entryId,
  summary,
  onClose,
  onOpenManifestSkill,
}: Props) {
  const [detail, setDetail] = useState<EffectiveSkillDetail | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState('说明');
  const [wide, setWide] = useState(false);
  const [filePath, setFilePath] = useState('SKILL.md');
  const [file, setFile] = useState<EffectiveSkillFile | null>(null);
  const [fileError, setFileError] = useState('');
  const [history, setHistory] = useState<string[]>([]);

  useEffect(() => {
    setTab('说明');
    setFilePath('SKILL.md');
    setHistory([]);
    setDetail(null);
    setFile(null);
    setError('');
    setFileError('');
  }, [entryId, open]);

  useEffect(() => {
    if (!open || !entryId) return;
    const controller = new AbortController();
    setDetail(null);
    setError('');
    void agentAssetsApi
      .effectiveSkillDetail(entryId, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setDetail(data);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [open, entryId, retry]);

  const reading = Boolean(open && entryId && (tab === '说明' || (tab === '附属文件' && filePath !== '')));

  useEffect(() => {
    if (!reading || !entryId || !filePath) return;
    const controller = new AbortController();
    setFile(null);
    setFileError('');
    void agentAssetsApi
      .effectiveSkillFile(entryId, filePath, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setFile(data);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setFileError(err.message);
      });
    return () => controller.abort();
  }, [reading, entryId, filePath, retry]);

  const active = detail?.skill || summary;

  const openFile = (path: string, remember = true) => {
    if (remember) setHistory((value) => [...value, filePath]);
    setFilePath(path);
    setTab('附属文件');
  };

  const onLink = (href: string) => {
    const resolved = resolveSkillLink(filePath, href);
    if (resolved === filePath) return;
    if (resolved) openFile(resolved);
    else setFileError('该引用不在当前技能目录内，无法在这里打开。');
  };

  const goBack = () => {
    const previous = history.at(-1);
    setHistory((value) => value.slice(0, -1));
    if (previous) {
      setFilePath(previous);
      setTab(previous === 'SKILL.md' ? '说明' : '附属文件');
    } else {
      setFilePath('');
    }
  };

  return (
    <DrawerShell
      open={open}
      eyebrow="实际生效技能 · 只读查看"
      title={active?.title || '技能详情'}
      sub={active ? `${active.id} · ${effectiveSkillScopeLabel(active.scope)} · ${active.runtimeRoots.join(' / ')}` : ''}
      width={wide ? 'min(1100px, 100vw)' : 'min(720px, 100vw)'}
      rootClassName="skills-detail-drawer"
      closeAriaLabel="关闭实际生效技能详情"
      onClose={onClose}
      extra={
        <Button
          type="text"
          icon={<ExpandOutlined />}
          aria-label={wide ? '收起阅读' : '展开阅读'}
          onClick={() => setWide(!wide)}
        />
      }
      footer={
        <div className="skills-action-footer">
          <span className="page-copy skills-readonly-note">
            实际生效视图为只读视图，不会直接编辑或删除外部及用户目录中的技能。
          </span>
          <Button onClick={onClose}>关闭</Button>
        </div>
      }
    >
      <Tabs
        activeKey={tab}
        onChange={(value) => {
          setTab(value);
          setFilePath(value === '说明' ? 'SKILL.md' : '');
          setHistory([]);
          setFileError('');
        }}
        items={['说明', '附属文件', '位置与归属'].map((label) => ({ key: label, label }))}
      />

      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={<Button size="small" onClick={() => setRetry((value) => value + 1)}>重试</Button>}
        />
      )}

      {reading ? (
        <>
          {active && (detail?.issue || active.contentIssue) && (
            <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={detail?.issue || active.contentIssue} />
          )}
          {fileError ? (
            <Alert
              type="warning"
              showIcon
              message={fileError}
              action={<Button size="small" onClick={() => setRetry((value) => value + 1)}>重试</Button>}
            />
          ) : !file ? (
            <div className="skills-loading"><Spin aria-label="正在读取技能文件" /></div>
          ) : file.format === 'text' ? (
            <>
              <div className="skills-file-toolbar">
                <Space>
                  {tab === '附属文件' && (
                    <Button type="text" onClick={goBack}>← 返回</Button>
                  )}
                  <span>{filePath}</span>
                </Space>
                {active && (
                  <FileSystemActions
                    path={active.locationPath}
                    onOpen={() => agentAssetsApi.openEffectiveSkill(active.entryId)}
                  />
                )}
              </div>
              <pre className="skills-source">{file.content}</pre>
            </>
          ) : (
            <MarkdownReader
              key={file.path}
              path={file.path}
              content={file.readingContent}
              source={file.content}
              toolbarStart={
                <Space wrap>
                  {tab === '附属文件' && (
                    <Button type="text" onClick={goBack}>← 返回</Button>
                  )}
                  <span>{filePath}</span>
                  {active && (
                    <FileSystemActions
                      path={active.locationPath}
                      onOpen={() => agentAssetsApi.openEffectiveSkill(active.entryId)}
                    />
                  )}
                </Space>
              }
              options={{
                allowRelativeLinks: true,
                allowParentRelativeLinks: true,
                onRelativeLinkClick: onLink,
              }}
            />
          )}
        </>
      ) : tab === '附属文件' ? (
        <>
          {detail?.issue && <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={detail.issue} />}
          {detail?.truncated && (
            <Alert type="info" showIcon style={{ marginBottom: 12 }} message="文件列表已达到展示上限，部分内容未列出。" />
          )}
          <List
            loading={!detail && !error}
            dataSource={detail?.files.filter((entry) => entry.path !== 'SKILL.md') || []}
            locale={{ emptyText: <Empty description="没有可列出的附属文件" /> }}
            renderItem={(entry) => (
              <List.Item>
                <Button
                  className="skills-file-button"
                  type="text"
                  disabled={!entry.readable}
                  onClick={() => openFile(entry.path, false)}
                >
                  <span>{entry.path}</span>
                  <small>{entry.readable ? `${Math.max(1, Math.ceil(entry.size / 1024))} KB　查看 ›` : entry.reason}</small>
                </Button>
              </List.Item>
            )}
          />
        </>
      ) : active ? (
        <>
          <div className="skills-owner-note">
            <Space wrap size={8}>
              <strong>{effectiveSkillOwnershipLabel(active.ownership)}</strong>
              <Tag color={statusColor(active.status)}>{effectiveSkillStatusLabel(active.status)}</Tag>
              <Tag>{effectiveSkillScopeLabel(active.scope)}</Tag>
            </Space>
            <p>
              {active.ownership === 'buildr-managed'
                ? '该运行入口包含 Buildr 投射回执，由工作空间源资产生成。'
                : '该技能来自工作空间或用户目录的外部安装，当前以只读方式展示，不会直接修改磁盘文件。'}
            </p>
          </div>
          {active.statusReason && (
            <Alert
              type={active.status === 'conflict' ? 'warning' : 'info'}
              showIcon
              style={{ marginBottom: 16 }}
              message={active.statusReason}
            />
          )}
          {active.contentIssue && (
            <Alert type="warning" showIcon style={{ marginBottom: 16 }} message={active.contentIssue} />
          )}
          <Descriptions
            column={1}
            size="small"
            items={[
              { key: 'id', label: '技能标识', children: active.id },
              { key: 'scope', label: '生效范围', children: effectiveSkillScopeLabel(active.scope) },
              { key: 'roots', label: '生效入口', children: active.runtimeRoots.join(' · ') },
              {
                key: 'location',
                label: '入口路径',
                children: (
                  <Space direction="vertical" size={4}>
                    <code>{active.locationPath}</code>
                    <FileSystemActions
                      path={active.locationPath}
                      onOpen={() => agentAssetsApi.openEffectiveSkill(active.entryId)}
                    />
                  </Space>
                ),
              },
              {
                key: 'resolved',
                label: active.isSymlink ? '软链接目标' : '真实路径',
                children: <code>{active.resolvedPath}</code>,
              },
              {
                key: 'ownership',
                label: '来源归属',
                children: active.sourceWorkspaceId
                  ? `${effectiveSkillOwnershipLabel(active.ownership)}（来源工作空间：${active.sourceWorkspaceId}）`
                  : effectiveSkillOwnershipLabel(active.ownership),
              },
              {
                key: 'manifest',
                label: '工作空间清单',
                children: active.registeredInWorkspace ? (
                  <Space size={8}>
                    <span>已登记在当前工作空间清单</span>
                    {onOpenManifestSkill && (
                      <Button type="link" size="small" style={{ padding: 0 }} onClick={() => onOpenManifestSkill(active.id)}>
                        查看清单详情
                      </Button>
                    )}
                  </Space>
                ) : (
                  '未登记在当前工作空间清单'
                ),
              },
            ]}
          />
        </>
      ) : null}
    </DrawerShell>
  );
}

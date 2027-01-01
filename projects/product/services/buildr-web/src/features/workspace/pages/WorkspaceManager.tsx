import { useEffect } from 'react';
import { WorkspacesPage, type Management } from './WorkspacesPage';

export function WorkspaceManager(props: Management & {guiding?:boolean}) {
  const { onLeave } = props;
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      if (document.querySelector('.ant-drawer-open, .ant-modal-mask, .ant-dropdown:not(.ant-dropdown-hidden), .ac-nav-backdrop')) return;
      onLeave();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [onLeave]);
  return <main className="plans-page workspace-manager" aria-label="工作空间管理">
    {props.guiding&&<p>✓ 连接模型　→　<strong>② 创建工作空间</strong>　→　③ 开始使用</p>}
    <WorkspacesPage management={props} />
  </main>;
}

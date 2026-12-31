import { useEffect } from 'react';
import { WorkspacesPage, type Management } from './WorkspacesPage';

export function WorkspaceManager(props: Management) {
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
    <WorkspacesPage management={props} />
  </main>;
}

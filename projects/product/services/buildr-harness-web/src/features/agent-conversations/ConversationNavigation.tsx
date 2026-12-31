import {useEffect, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button} from 'antd';
import {PlusOutlined, SettingOutlined} from '@ant-design/icons';
import type {HarnessConversationHost} from '../../integration/ConversationHost';
import {useAgentConversations} from './AgentConversationsContext';
import {ConversationHistory, type ConversationWorkspace} from './ConversationHistory';
import {ConversationActivity} from './ConversationActivity';
import {AccountQuotaButton} from './AccountQuotaButton';

type Props = {
  navigation: NonNullable<HarnessConversationHost['navigation']>;
  surface: HarnessConversationHost['workSurface'];
  workspaces: ConversationWorkspace[];
  width: number;
  fits: boolean;
  divider: ReactNode;
};

/** One navigation tree stays on the left even when the thread moves to the right. */
export function ConversationNavigation({navigation, surface, workspaces, width, fits, divider}: Props) {
  const context = useAgentConversations();
  const [reminders, setReminders] = useState(false);
  const {full, view, setView, settings} = context;
  const {workbenchExpanded, setWorkbenchExpanded} = navigation;
  const expanded = full ? view === 'history' : workbenchExpanded;
  const floating = expanded && !fits;
  const setExpanded = (next: boolean) => {
    if (full) setView(next ? 'history' : 'conversation');
    else setWorkbenchExpanded(next);
  };
  useEffect(() => {
    // Commands from outside the panel may still explicitly request the history.
    if (!full && view === 'history') {
      setWorkbenchExpanded(true);
      setView('conversation');
    }
  }, [full, view, setView, setWorkbenchExpanded]);
  useEffect(() => { if (settings || expanded) setReminders(false); }, [settings, expanded]);
  const leaveOverlay = () => { if (floating) setExpanded(false); };
  const newChat = () => {
    context.newConversation({preserveHistoryView: full && expanded && fits});
    leaveOverlay();
    requestAnimationFrame(() => document.getElementById('agent-conversation-input')?.focus());
  };
  const toggle = navigation.toggle && createPortal(
    <ConversationActivity workspaces={workspaces} open={reminders} onOpenChange={setReminders}
      sidebar={{expanded, toggle: () => setExpanded(!expanded), show: () => setExpanded(true)}}/>, navigation.toggle);
  return <>{toggle}{navigation.sidebar && createPortal(<>
    {floating && <button type="button" className="ac-nav-backdrop" aria-label="关闭临时侧栏" onClick={leaveOverlay}/>}
    <aside className="ac-product-navigation" id="product-navigation" aria-label="侧栏" data-expanded={expanded} data-floating={floating}
      style={{width: expanded ? width : 52}} onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && floating) {
          event.preventDefault(); leaveOverlay(); navigation.toggle?.querySelector('button')?.focus();
        }
      }}>
      {expanded && navigation.modeMenu}
      <Button type="text" className="ac-new-conversation" aria-label="新聊天" title="新聊天（普通对话）" icon={<PlusOutlined/>} onClick={newChat}>
        {expanded && '新聊天'}
      </Button>
      {expanded && navigation.workspaceEntry}
      {expanded ? <ConversationHistory workspaces={workspaces} defaultWorkspaceId={null} keepHistoryOpen
        onNavigate={leaveOverlay} hiddenBySettings={settings}/>
        : surface?.renderEntries?.(() => surface.open(), true)}
      <footer>
        <AccountQuotaButton dedicated showLabel={expanded} onClick={() => context.openQuotaSettings?.()}/>
        <Button type="text" className="ac-account-settings" id="agent-focus-settings-entry" title="设置" aria-label="设置"
          icon={<SettingOutlined/>} onClick={() => context.setSettings(true)}>{expanded && '设置'}</Button>
      </footer>
    </aside>
    {expanded && fits && divider}
  </>, navigation.sidebar)}</>;
}

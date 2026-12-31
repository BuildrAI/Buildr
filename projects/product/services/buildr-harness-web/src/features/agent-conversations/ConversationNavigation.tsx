import {useEffect, useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button} from 'antd';
import {FormOutlined, PlusOutlined, SettingOutlined} from '@ant-design/icons';
import type {HarnessConversationHost} from '../../integration/ConversationHost';
import {usePanePeek} from '../../components/usePanePeek';
import {useAgentConversations} from './AgentConversationsContext';
import {ConversationHistory, type ConversationWorkspace} from './ConversationHistory';
import {ConversationActivity} from './ConversationActivity';
import {ActivityBadge} from './ConversationActivityEntry';
import {activityReminder} from './conversation-activity';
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
  const button = useRef<HTMLButtonElement>(null);
  const {full, view, setView, settings} = context;
  const {workbenchExpanded, setWorkbenchExpanded} = navigation;
  const pinned = full ? view === 'history' : workbenchExpanded;
  const pane = useRef<HTMLElement>(null);
  const peek = usePanePeek({enabled: !pinned && !settings && !navigation.covered,
    paneRef: pane, railRef: button});
  const expanded = pinned || peek.open;
  const floating = peek.open || (pinned && !fits);
  const {close} = peek;
  useEffect(() => { close(); }, [full, close]);
  const setExpanded = (next: boolean) => {
    close();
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
  useEffect(() => { setReminders(false); }, [settings, full, expanded, navigation.covered]);
  useEffect(() => {
    if (!peek.open) return;
    const escape = (event: KeyboardEvent) => {
      // Hover does not take focus from the composer. Escape can still dismiss it.
      if (event.key !== 'Escape' || event.defaultPrevented || reminders || pane.current?.contains(event.target as Node)) return;
      if (event.target instanceof Element && event.target.closest('.ant-dropdown, .ant-popover, .ant-modal, .ant-drawer')) return;
      close();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [peek.open, reminders, close]);
  const leaveOverlay = () => {
    if (peek.open) close();
    else if (floating) setExpanded(false);
  };
  const newChat = () => {
    context.newConversation({preserveHistoryView: full && pinned && fits});
    leaveOverlay();
    requestAnimationFrame(() => document.getElementById('agent-conversation-input')?.focus());
  };
  const toggle = navigation.toggle && createPortal(
    <Button ref={button} type="text" aria-label={pinned ? '收起侧栏' : '展开侧栏'}
      className={'ac-conversation-icon ac-all-conversations' + (pinned ? ' is-active' : '') + (context.activityError ? ' is-stale' : '')}
      aria-description={activityReminder(context.activityCounts, Boolean(context.activityError))}
      aria-expanded={expanded} aria-pressed={pinned} aria-controls="product-navigation"
      onPointerEnter={event => peek.enter('toggle', event.pointerType, event.currentTarget)}
      onPointerLeave={event => peek.exit('toggle', event.pointerType)}
      onClick={event => {
        if (event.detail > 0) event.currentTarget.blur();
        setExpanded(!pinned);
      }}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="3" width="16" height="14" rx="3"/><path d="M8 3v14"/>
      </svg>
      <ActivityBadge counts={context.activityCounts}/>
    </Button>, navigation.toggle);
  return <>{toggle}{navigation.sidebar && createPortal(<>
    {floating && !peek.open && <button type="button" className="ac-nav-backdrop" aria-label="关闭临时侧栏" onClick={leaveOverlay}/>}
    <aside ref={pane} data-preview={peek.open} className="ac-product-navigation" id="product-navigation" aria-label="侧栏" data-expanded={expanded} data-floating={floating}
      onPointerEnter={event => { if (peek.open) peek.enter('sidebar', event.pointerType); }}
      onPointerLeave={event => peek.exit('sidebar', event.pointerType)}
      style={{width: expanded ? width : undefined}} onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && floating && !reminders) {
          event.preventDefault(); leaveOverlay(); button.current?.focus();
        }
      }}>
      {expanded && <div className="ac-navigation-heading">
        {navigation.modeMenu}
        <ConversationActivity workspaces={workspaces} open={reminders} onOpenChange={setReminders}
          sidebar={{show: () => setExpanded(true), navigate: leaveOverlay}}/>
      </div>}
      <Button type="text" className="ac-new-conversation" aria-label="新聊天" title="新聊天（普通对话）" icon={expanded ? <PlusOutlined/> : <FormOutlined/>} onClick={newChat}>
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
    {pinned && fits && divider}
  </>, navigation.sidebar)}</>;
}

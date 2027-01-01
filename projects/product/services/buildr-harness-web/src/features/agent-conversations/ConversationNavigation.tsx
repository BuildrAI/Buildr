import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button} from 'antd';
import {FormOutlined, SettingOutlined} from '@ant-design/icons';
import type {HarnessConversationHost} from '../../integration/ConversationHost';
import {useAgentConversations} from './AgentConversationsContext';
import {ConversationHistory, type ConversationWorkspace} from './ConversationHistory';
import {ActivityBadge} from './ConversationActivityEntry';
import {activityReminder} from './conversation-activity';
import {AccountQuotaPreview} from './AccountQuotaPreview';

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
  const {full, view, setView, settings} = context;
  const [overlay, setOverlay] = useState(false);
  // Only a deliberate toggle animates. Dragging, restoring a page or crossing
  // the overlay breakpoint must not chase a previous width transition.
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => { setMoving(false); }, [full, fits, width, navigation.covered]);
  const button = useRef<HTMLButtonElement>(null);
  const {workbenchExpanded, setWorkbenchExpanded} = navigation;
  const pinned = full ? view === 'history' : workbenchExpanded;
  // Only an explicit click opens an overlay. Resizing must not cover the thread
  // or overwrite either mode's saved desktop preference.
  const floating = !fits && overlay && !navigation.covered;
  const expanded = fits ? pinned : floating;
  const label = expanded ? '收起侧栏' : '展开侧栏';
  useEffect(() => { setOverlay(false); }, [full, fits, navigation.covered]);
  const setExpanded = (next: boolean) => {
    if (!fits) setOverlay(next);
    else {
      setMoving(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (full) setView(next ? 'history' : 'conversation');
      else setWorkbenchExpanded(next);
    }
  };
  useEffect(() => {
    // Commands from outside the panel may still explicitly request the history.
    if (!full && view === 'history') {
      setWorkbenchExpanded(true);
      setView('conversation');
    }
  }, [full, view, setView, setWorkbenchExpanded]);
  useEffect(() => {
    if (!floating) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('.ant-dropdown, .ant-popover, .ant-modal, .ant-drawer, .ant-select-open')) return;
      setOverlay(false);
      button.current?.focus();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [floating]);
  const leaveOverlay = () => setOverlay(false);
  const enterConversation = () => {
    navigation.page?.leave();
    leaveOverlay();
  };
  const newChat = () => {
    context.newConversation({preserveHistoryView: full && pinned});
    enterConversation();
    requestAnimationFrame(() => document.getElementById('agent-conversation-input')?.focus());
  };
  const toggle = navigation.toggle && createPortal(
    <Button ref={button} type="text" aria-label={label} title={label}
      className={'ac-conversation-icon ac-all-conversations' + (expanded ? ' is-active' : '') + (context.activityError ? ' is-stale' : '')}
      aria-description={activityReminder(context.activityCounts, Boolean(context.activityError))}
      aria-expanded={expanded} aria-pressed={expanded} aria-controls="product-navigation"
      onClick={event => {
        if (event.detail > 0) event.currentTarget.blur();
        setExpanded(!expanded);
      }}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="3" width="16" height="14" rx="3"/><path d="M8 3v14"/>
      </svg>
      {!expanded && <ActivityBadge counts={context.activityCounts}/>}
    </Button>, navigation.toggle);
  return <>{toggle}{navigation.sidebar && createPortal(<>
    {floating && <button type="button" className="ac-nav-backdrop" aria-label="关闭临时侧栏" onClick={leaveOverlay}/>}
    <div className="ac-navigation-track" data-moving={moving || undefined}
      style={{width: pinned && fits ? width : 'var(--nav-rail)'}}
      onTransitionEnd={event => {
        if (event.target === event.currentTarget && event.propertyName === 'width') setMoving(false);
      }}>
      <aside className="ac-product-navigation" id="product-navigation" aria-label="侧栏" data-expanded={expanded} data-floating={floating}
        style={{width: expanded ? width : undefined}}>
        {expanded && <div className="ac-navigation-heading">{navigation.modeMenu}</div>}
        <Button type="text" className="ac-new-conversation" aria-label="新聊天" title="新聊天（普通对话）" icon={<FormOutlined/>} onClick={newChat}>
          {expanded && '新聊天'}
        </Button>
        {expanded && navigation.workspaceEntry}
        {navigation.page?.renderEntry(expanded, leaveOverlay)}
        {expanded ? <ConversationHistory workspaces={workspaces} defaultWorkspaceId={null} keepHistoryOpen
          onNavigate={enterConversation} hiddenBySettings={settings}/>
          : surface?.renderEntries?.(() => { enterConversation(); surface.open(); }, true)}
        <footer>
          <AccountQuotaPreview showLabel={expanded}/>
          <Button type="text" className="ac-account-settings" id="agent-focus-settings-entry" title="设置" aria-label="设置"
            icon={<SettingOutlined/>} onClick={() => context.setSettings(true)}>{expanded && '设置'}</Button>
        </footer>
      </aside>
    </div>
    {pinned && fits && divider}
  </>, navigation.sidebar)}</>;
}

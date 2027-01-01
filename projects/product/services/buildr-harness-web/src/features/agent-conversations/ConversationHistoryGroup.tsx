import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { Alert, Button } from 'antd';
import { FolderOutlined, LoadingOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons';
import { useAgentConversations } from './AgentConversationsContext.tsx';
import { useConversationHistoryPage } from './useConversationHistoryPage.ts';
import { HISTORY_GROUP_LIMIT, readCollapsedHistoryGroups, subscribeCollapsedHistoryGroups, writeCollapsedHistoryGroups } from './conversation-history-groups.ts';
import { advanceWorkspaceSeenHold, applyConfirmedSeenActivity, invalidateWorkspaceHistoryCache, pinHeldConversationRow, type WorkspaceSeenHoldState } from './conversation-seen-hold.ts';
import { collapseConversationHistory, createConversationHistoryCache } from './conversation-history-page.ts';
import { foldConversationHistory, type ConversationHistoryBranch } from './conversation-children.ts';
import type { ConversationSummary } from './types.ts';

type Props = {
  workspaceId: string; name: string; query: string; hidden: boolean; excludeAssistantManaged: boolean; agent?: string; model?: string; draftConversationIds?: readonly string[]; activeViewingId?: string | null;
  headerProps?: ButtonHTMLAttributes<HTMLButtonElement>; className: string; onDragOver: HTMLAttributes<HTMLElement>['onDragOver']; onDrop: HTMLAttributes<HTMLElement>['onDrop'];
  selectedId?: string;
  renderRow(row: ConversationSummary, depth: number, branch?: ConversationHistoryBranch, toggle?: () => void): ReactNode;
  onNew?():void;
  onResult?(workspaceId:string,result:{total?:number;busy:boolean;error:boolean}):void;
};
export function ConversationHistoryGroup({workspaceId, name, query, hidden, excludeAssistantManaged, agent, model, draftConversationIds, activeViewingId, selectedId, headerProps, renderRow, onResult, onNew, ...section}: Props) {
  const {api,historyCache:retainedCache,activityTick,activityWorkspaceTicks,seenActivities,conversation,activityRows} = useAgentConversations();
  const [localCache]=useState(createConversationHistoryCache),historyCache=retainedCache??localCache;
  const [expanded, setExpanded] = useState(()=>!historyCache?.collapsed.has(workspaceId)&&!readCollapsedHistoryGroups().includes(workspaceId)), dragged = useRef(false), contentId = useId();
  useEffect(()=>subscribeCollapsedHistoryGroups(collapsed=>{
    const isCollapsed=collapsed.includes(workspaceId);
    if(isCollapsed)historyCache?.collapsed.add(workspaceId);else historyCache?.collapsed.delete(workspaceId);
    setExpanded(!isCollapsed);
  }),[historyCache,workspaceId]);
  const [openBranches,setOpenBranches]=useState<ReadonlySet<string>>(()=>new Set());
  const toggleBranch=(id:string)=>setOpenBranches(previous=>{
    const next=new Set(previous);
    if(next.has(id))next.delete(id);else next.add(id);
    return next;
  });
  const rawVersion=activityWorkspaceTicks?'workspace:'+(activityWorkspaceTicks[workspaceId]??0):'global:'+activityTick;
  const holdRef=useRef<WorkspaceSeenHoldState|null>(null);
  const displayedRef=useRef<{rows:readonly ConversationSummary[];version?:number|string}>({rows:[]});
  const held=advanceWorkspaceSeenHold({previous:holdRef.current,activeViewingId:activeViewingId??null,workspaceId,rawVersion,displayedRows:displayedRef.current.rows,displayedVersion:displayedRef.current.version,activityRows,seenActivities,activeConversation:conversation});
  if(held.invalidateCache)invalidateWorkspaceHistoryCache(historyCache,workspaceId);
  holdRef.current=held.hold;
  useEffect(()=>()=>{if(holdRef.current?.refreshedDuringHold)invalidateWorkspaceHistoryCache(historyCache,workspaceId);},[historyCache,workspaceId]);
  const {page, busy, error, retry, retryLabel, loadMore} = useConversationHistoryPage(api, {workspaceId, query, hidden, excludeAssistantManaged: excludeAssistantManaged || undefined, agent, model, draftConversationIds}, HISTORY_GROUP_LIMIT, true,historyCache,held.effectiveVersion);
  useEffect(()=>{onResult?.(workspaceId,{total:page?.total,busy,error:Boolean(error)});},[onResult,workspaceId,page?.total,busy,error]);
  const rows = page?.conversations ?? [];
  displayedRef.current={rows,version:page?held.effectiveVersion:undefined};
  const total = page?.total ?? rows.length;
  // The group already knows how many rows exist, so a reset window can show the
  // entry immediately; only the continuation cursor still needs the fresh read.
  const more = Boolean(page && (page.nextCursor || total > rows.length));
  const pinned=pinHeldConversationRow(rows,holdRef.current);
  if(pinned.displaced&&holdRef.current)holdRef.current={...holdRef.current,refreshedDuringHold:true};
  const visible = pinned.rows.map(row=>applyConfirmedSeenActivity(row,seenActivities,conversation,activityRows));
  if (page && !total && !error && (!onNew || query || agent || model)) return null;
  return <section {...section} data-history-workspace={workspaceId} aria-label={name} aria-busy={busy}>
    <h3 className={onNew?'ac-workspace-group-actions':undefined}><button {...headerProps} type="button" className="ac-history-group-toggle" aria-label={name} aria-expanded={expanded} aria-controls={contentId}
      onPointerDown={event=>{dragged.current=false;headerProps?.onPointerDown?.(event);}}
      onDragStart={event=>{dragged.current=true;headerProps?.onDragStart?.(event);}}
      onKeyDown={event=>{if(event.key==='Enter'||event.key===' ')dragged.current=false;headerProps?.onKeyDown?.(event);}}
      onClick={()=>{if(dragged.current){dragged.current=false;return;}const nextCollapsed=new Set([...readCollapsedHistoryGroups(),...(historyCache?.collapsed??[])]);if(expanded){nextCollapsed.add(workspaceId);if(historyCache)collapseConversationHistory(historyCache,workspaceId);}else{nextCollapsed.delete(workspaceId);historyCache?.collapsed.delete(workspaceId);}writeCollapsedHistoryGroups(nextCollapsed);setExpanded(!expanded);}}>
      {onNew&&<FolderOutlined aria-hidden="true" className="ac-history-group-icon"/>}
      <span className="ac-history-group-name" title={name}>{name}</span>
      <small className={busy&&!page?'is-loading':undefined} aria-label={busy&&!page?'正在加载对话数量':undefined}>{page ? total : busy ? <LoadingOutlined spin aria-hidden="true"/> : '…'}</small>
      <RightOutlined aria-hidden="true" className="ac-history-group-chevron" rotate={expanded?90:0}/>
    </button>{onNew&&<Button type="text" size="small" className="ac-history-group-add" icon={<PlusOutlined aria-hidden/>} aria-label={`在${name}新建对话`} title={`在「${name}」新建对话`} onClick={onNew}/>}</h3>
    {expanded&&<div id={contentId}>
      <div className="ac-history-list">{foldConversationHistory(visible,openBranches,selectedId,Boolean(query.trim())).map(({row,depth,branch})=>renderRow(row,depth,branch,branch&&!branch.forced?()=>toggleBranch(row.id):undefined))}</div>
      {error && <Alert type="warning" showIcon message={error} action={<Button size="small" onClick={retry}>{retryLabel}</Button>}/>}
      {more&&<div className="ac-history-group-actions"><Button type="text" size="small" className="ac-history-expand" disabled={busy||!page?.nextCursor} loading={busy} onClick={loadMore}>加载更多</Button></div>}
    </div>}
  </section>;
}

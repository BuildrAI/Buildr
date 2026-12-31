import { AgentConversationsViewProvider, useAgentConversations } from './AgentConversationsContext';
import { ConversationPanel, type OpeningFormatter } from './ConversationPanel';
import { useChildConversation } from './useChildConversation';
import type { ConversationWorkspace } from './ConversationHistory';

const ignore = () => {};
/** An independent selection; opening it must never navigate the parent thread. */
export function EmbeddedConversation({workspaceId,id,revision,visible,close,workspaces,formatOpening}: {
  formatOpening?: OpeningFormatter;
  workspaceId:string; id:string; revision:string; visible:boolean; close():void; workspaces:ConversationWorkspace[];
}) {
  const value = useChildConversation(useAgentConversations(), {workspaceId,id,revision}, visible, close, ignore);
  return <AgentConversationsViewProvider value={value}>
    <ConversationPanel embedded formatOpening={formatOpening} defaultWorkspaceId={workspaceId} workspaces={workspaces}/>
  </AgentConversationsViewProvider>;
}

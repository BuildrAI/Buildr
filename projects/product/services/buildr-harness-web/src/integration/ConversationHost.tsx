import {Component, createContext, useContext, type ReactNode} from 'react';
import type {ConversationChoice} from '../features/agent-conversations/conversation-options';
import type {ConversationView} from '../features/agent-conversations/types';

export type HarnessThreePaneHost = {
  workspaceOpen: boolean;
  canSplitHistory: boolean;
  panelWidth?: number;
  historyWidth: number;
  historyMinWidth: number;
  historyMaxWidth: number;
  defaultHistoryWidth: number;
  onResizeHistory(width: number, commit: boolean): void;
  onHistoryDragChange?(dragging: boolean): void;
};

/** Trusted first-party composition, not a plugin permission boundary. */
export type HarnessConversationHost = {
  diagramRendererPath?: string;
  /** The product supplies page regions, never a second conversation or settings store. */
  navigation?: {
    openModels?(target:{accountId?:string;connectionId?:string;components?:boolean}):void;
    modelDestination?:{accountId?:string;connectionId?:string;components?:boolean};
    firstSetup?: boolean;
    models?: HTMLElement | null;
    modelsHeaderActions?: HTMLElement | null;
    onModelsReady?(usable:boolean,configured:boolean):void;
    settings: HTMLElement | null;
    about?: ReactNode;
    sidebar: HTMLElement | null;
    toggle: HTMLElement | null;
    covered?: boolean;
    modeMenu: ReactNode;
    workspaceEntry: ReactNode;
    /** A host page can take the place of the thread without discarding it. */
    page?: {
      active: boolean;
      leave(): void;
      renderEntry(expanded: boolean, closeOverlay: () => void): ReactNode;
    };
    /** Minimum space for the work region or the current dock, outside the navigation. */
    reservedWidth: number;
    workbenchExpanded: boolean;
    setWorkbenchExpanded(value: boolean): void;
    onSettingsChange(open: boolean): void;
  };
  /** A host-owned pinned workspace may display the existing live thread alongside it. */
  workSurface?: {
    /** Explicit opt-in: the host keeps its live surface when the conversation is docked. */
    displayInSidebar?: boolean;
    entry: ReactNode;
    historyDisclosure?: {expanded: boolean; toggle(): void};
    renderEntries?(open: () => void, compact?: boolean): ReactNode;
    content: ReactNode; active: boolean; open(): void; dismiss(): void;
    /** Resolve an explicit target for this managed turn, without sending or replacing its content. */
    resolveTurn?(conversation: ConversationView, input: {text:string; model:string; account:string; identity:string;
      connection:string; tier?:string; effort?:string}): Promise<undefined | {model:string; modelAccountId:string;
        modelAccountIdentity:string; connectionId:string; serviceTier?:string; reasoningEffort?:string}>;
    /** Effective next-turn model choice for a managed historical task (latest of config vs manual). */
    taskModelPreference?(conversation: ConversationView): {
      choice: ConversationChoice; source: 'config' | 'manual'; seq: number; updatedAt: number;
    } | undefined;
    /** Persist an explicit task-local manual model selection for a managed historical task. */
    selectTaskModel?(conversation: ConversationView, choice: ConversationChoice): Promise<void> | void;
    separate(workspaceId: string, conversationId: string): boolean;
    /** A managed thread may supply its own navigation instead of the ordinary title. */
    thread?: { workspaceId: string; conversationId: string; primaryWidth?: number; heading?: ReactNode };
    /** Optional DOM container inside the host workbench where the live conversation renders. */
    threadSlot?: HTMLElement | null;
  };
  /** Optional work context, owned by the environment; no reserved task-sized space. */
  renderContext?(conversation: ConversationView, apply: (value: ConversationView, observedRevision?: string) => void): ReactNode;
  /** The assembled host interprets its own objects; ordinary files use HarnessDirectoryFiles. */
  openObject?(reference: string, scopePath: string): void;
  modeSwitchInHost?: boolean;
  /** Whether the host can grow the chat to accommodate a pinned history pane. */
  canReserveHistory?: boolean;
  requestLayout?(action: 'collapse' | 'full', full?: boolean): void;
  onWidthChange?(width: number): void;
  /** True when standalone Harness Web owns the viewport without an assembled work environment. */
  standalone?: boolean;
  /** Optional three-pane layout coordination provided when a resizable work environment is open. */
  threePane?: HarnessThreePaneHost;
};

const Host = createContext<HarnessConversationHost>({});
export const useConversationHost = () => useContext(Host);
export function ConversationHostProvider({host, children}: {host: HarnessConversationHost; children: ReactNode}) {
  return <Host.Provider value={host}>{children}</Host.Provider>;
}

class ContextBoundary extends Component<{children: ReactNode}, {failed: boolean}> {
  state = {failed: false};
  static getDerivedStateFromError() {return {failed: true};}
  render() {
    return this.state.failed ? <span role="status">工作上下文暂不可用</span> : this.props.children;
  }
}
type ContextProps = {conversation: ConversationView; apply(value: ConversationView, observedRevision?: string): void};
function ContextContent({conversation, apply}: ContextProps) {
  const host = useConversationHost();
  return <>{host.renderContext?.(conversation, apply)}</>;
}
/** A faulty environment control must not unmount observation or stop controls. */
export function ConversationContextSlot(props: ContextProps) {
  return <ContextBoundary key={props.conversation.workspaceId + ':' + props.conversation.id}><ContextContent {...props}/></ContextBoundary>;
}

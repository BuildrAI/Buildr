import type {HarnessConversationHost} from '../../../buildr-harness-web/src/conversation';
import {createContext, type ReactNode} from 'react';
import type {AssistantWorkbenchTab} from '../features/workbench/assistant/assistant-view-state';

/** The shell only knows how to arrange the current assistant, never how to run its jobs. */
export type AssistantDock = {
  name: string;
  active: boolean;
  tab?: AssistantWorkbenchTab;
  discussion: boolean;
  threadScope?: string;
  waiting: number;
  questions?: number;
  ratioKey: string;
  select(tab: AssistantWorkbenchTab): void;
  hide(): void;
};

export const AssistantWorkArea = createContext<{
  navigation?: HarnessConversationHost['navigation'];
  workspaceId?: string | null;
  target: HTMLElement | null;
  open: boolean;
  assistantTabSelected: boolean;
  register(dock: AssistantDock | null): void;
  reveal(): void;
  headerAction: ReactNode;
} | null>(null);

export type ModalAsyncTaskKind = 'login' | 'executor-install' | 'magpie-prepare' | 'saving' | 'testing';

export interface ModalAsyncTask {
  kind: ModalAsyncTaskKind;
  label: string;
  description: string;
  canBackground: boolean;
  canCancel: boolean;
  cancelLabel?: string;
  onCancel?: () => void | Promise<void>;
}

export type ModalCloseResolution = 'close' | 'confirm-dirty' | 'confirm-async';

/**
 * Resolves what should happen when a user attempts to dismiss a model management modal
 * via mask click, Escape key, close button (×), or cancel/back navigation.
 *
 * Rules:
 * - Clean state with no active async operation -> close immediately.
 * - Active async operation -> always confirm with explicit status and valid actions.
 * - Unsaved diff (current != original) -> always confirm continue vs discard.
 */
export function resolveModalClose(dirty: boolean, asyncTask: ModalAsyncTask | null | undefined): ModalCloseResolution {
  if (asyncTask) return 'confirm-async';
  if (dirty) return 'confirm-dirty';
  return 'close';
}

export interface CustomEndpointDraftSnapshot {
  label: string;
  protocol: string;
  baseUrl: string;
  modelsPath: string;
  useApiKey: boolean;
  apiKey: string;
}

export function isCustomEndpointDirty(
  current: CustomEndpointDraftSnapshot,
  initial: Omit<CustomEndpointDraftSnapshot, 'apiKey'>,
): boolean {
  return current.label.trim() !== initial.label.trim()
    || current.protocol !== initial.protocol
    || current.baseUrl.trim() !== initial.baseUrl.trim()
    || current.modelsPath.trim() !== initial.modelsPath.trim()
    || current.useApiKey !== initial.useApiKey
    || current.apiKey.trim().length > 0;
}

export interface ModelSettingsDraftSnapshot {
  preferredExecutor: string | null;
  contextDraft: string;
}

export function isModelSettingsDirty(
  current: ModelSettingsDraftSnapshot,
  initial: ModelSettingsDraftSnapshot,
): boolean {
  return current.preferredExecutor !== initial.preferredExecutor
    || current.contextDraft.trim() !== initial.contextDraft.trim();
}

export function normalizeUrlInput(value: string | undefined): string {
  return (value ?? '').trim().replace(/\/+$/, '');
}

export function hasStringListChanged(current: readonly string[], initial: readonly string[]): boolean {
  if (current.length !== initial.length) return true;
  const a = [...current].sort();
  const b = [...initial].sort();
  return a.some((item, index) => item !== b[index]);
}

import type { Combo, Model, ModelSelectionPreference } from './api';
import type { ConversationChoice } from '../../../../../buildr-harness-web/src/conversation';

// A catalog selection is not permission to send. Resolve routes only on the new row.
export function chooseAssistantModel(model: Model, current?: Combo, requested?: string): Combo | undefined {
  if (requested && !model.executors.some(route => route.id === requested)) return;
  const connection = requested ?? model.executors[0]?.id;
  return current?.model === model.id && current.identity === model.identity
    ? { ...current, connection }
    : { model: model.id, identity: model.identity, serviceTier: model.defaultServiceTier, connection };
}

export function assistantModelIssue(model: Model, execution: boolean) {
  if (model.routeIssue) return model.routeIssue;
  if (execution) return model.executors.length ? undefined : '没有可用的执行器。';
  return model.issue || (!model.chat ? '此模型暂不可用于主聊。' : undefined);
}

export function availableEfforts(model: Model, choice: Combo) {
  const tier = model.serviceTiers?.find(item => item.id === (choice.serviceTier ?? model.defaultServiceTier));
  return tier?.reasoningEfforts ?? model.efforts ?? [];
}

export function mainChoice(model: Model, choice: Combo, first: boolean, previous?: Combo): Combo {
  const supported = new Set(availableEfforts(model, choice).map(item => item.id));
  if (first) return { ...choice, effort: supported.has('low') ? 'low' : undefined,
    decisionEffort: supported.has('medium') ? 'medium' : undefined };
  const decision = previous?.decisionEffort;
  if (!decision) return choice;
  return { ...choice, decisionEffort: supported.has(decision) ? decision : undefined };
}

// Only the resolved Combo travels with a request. An absent discussion effort follows the task.
export type Options = { assistant?: Combo; executor?: Combo; discussionEffort?: string };
export function parseOptions(raw?: string | null): Options {
  try {
    const { assistant, executor, discussionEffort } = JSON.parse(raw || '{}');
    return { assistant, executor, discussionEffort: typeof discussionEffort === 'string' && discussionEffort ? discussionEffort : undefined };
  } catch {
    return {};
  }
}

// Profiles saved before explicit task selection inherited the model, not the chat effort.
function implicitExecutor(model?: Model): Combo | undefined {
  const connection = model?.executors[0]?.id;
  if (model && connection) return { model: model.id, identity: model.identity, serviceTier: model.defaultServiceTier, connection };
}

export function withExecutor(options: Options, model: Model, executor: Combo): Options {
  const supported = new Set(availableEfforts(model, executor).map(item => item.id));
  // A saved chat choice is still an existing profile if its old model is no longer usable.
  if (!options.executor && !options.assistant) {
    return {
      ...options,
      executor: supported.has('xhigh') ? { ...executor, effort: 'xhigh' } : executor,
      discussionEffort: supported.has('high') ? 'high' : undefined,
    };
  }
  const effort = options.discussionEffort;
  return { ...options, executor, discussionEffort: effort && supported.has(effort) ? effort : undefined };
}

export function withAssistant(options: Options, model: Model, assistant: Combo): Options {
  const executor = !options.executor && model.chat && implicitExecutor(model);
  return { ...(executor ? withExecutor(options, model, executor) : options), assistant };
}

export function initialOptions(saved: Options, models: Model[], v2: boolean, recent?: {
  modelAccountId?: string; modelAccountIdentity?: string; model?: string; connectionId: string;
} | null, strictRoute = false): Options {
  const { assistant } = saved;
  if (assistant) {
    if (saved.executor) return saved;
    const match = models.find(m => m.chat && m.id === assistant.model && m.identity === assistant.identity);
    return { ...saved, executor: implicitExecutor(match) };
  }
  if (!recent?.modelAccountId || !recent.modelAccountIdentity) return saved;
  const match = models.find(m => m.chat && m.accountId === recent.modelAccountId &&
    m.identity === recent.modelAccountIdentity && m.modelId === recent.model);
  if (!match) return saved;
  const exact = match.executors.find(e => e.id === recent.connectionId);
  if (strictRoute && !exact) return saved;
  const connection = exact ?? match.executors[0];
  const options = withAssistant(saved, match, mainChoice(match, { model: match.id, identity: match.identity, connection: connection?.id }, v2));
  if (!saved.executor && options.executor && connection) options.executor = {...options.executor,connection:connection.id};
  return options;
}

export function discussionChoice({ executor, discussionEffort }: Options, temporary?: Combo): Combo | undefined {
  if (temporary) return temporary;
  return executor && discussionEffort ? { ...executor, effort: discussionEffort } : executor;
}

export function resolveTaskModelPreference(
  executor?: ModelSelectionPreference,
  manual?: ModelSelectionPreference,
): { source: 'config' | 'manual'; preference: ModelSelectionPreference } | undefined {
  if (!executor && !manual) return undefined;
  if (executor && !manual) return { source: 'config', preference: executor };
  if (manual && !executor) return { source: 'manual', preference: manual };
  if (manual!.seq !== executor!.seq) {
    return manual!.seq > executor!.seq
      ? { source: 'manual', preference: manual! }
      : { source: 'config', preference: executor! };
  }
  return manual!.updatedAt >= executor!.updatedAt
    ? { source: 'manual', preference: manual! }
    : { source: 'config', preference: executor! };
}

export function pickNewerModelPreference(
  current?: ModelSelectionPreference,
  incoming?: ModelSelectionPreference,
): ModelSelectionPreference | undefined {
  if (!current) return incoming;
  if (!incoming) return current;
  if (incoming.seq !== current.seq) return incoming.seq > current.seq ? incoming : current;
  return incoming.updatedAt >= current.updatedAt ? incoming : current;
}

export function selectionToConversationChoice(selection: Combo, models: readonly Model[]): ConversationChoice | undefined {
  if (!selection.connection) return undefined;
  const matched = models.find(m => m.id === selection.model && m.identity === selection.identity);
  if (matched) {
    return {
      connectionId: selection.connection,
      model: matched.modelId,
      modelAccountId: matched.accountId,
      modelAccountIdentity: matched.identity,
      ...(selection.serviceTier ? { serviceTier: selection.serviceTier } : {}),
      ...(selection.effort ? { reasoningEffort: selection.effort } : {}),
    };
  }
  const split = selection.model.indexOf('::');
  if (split <= 0) return undefined;
  return {
    connectionId: selection.connection,
    modelAccountId: selection.model.slice(0, split),
    model: selection.model.slice(split + 2),
    modelAccountIdentity: selection.identity,
    ...(selection.serviceTier ? { serviceTier: selection.serviceTier } : {}),
    ...(selection.effort ? { reasoningEffort: selection.effort } : {}),
  };
}

export function conversationChoiceToSelection(choice: ConversationChoice, models: readonly Model[]): Combo | undefined {
  if (!choice.connectionId || !choice.model) return undefined;
  const accountId = choice.modelAccountId ?? `native-${choice.connectionId}`;
  const matched = models.find(
    m => m.accountId === accountId && m.modelId === choice.model && (!choice.modelAccountIdentity || m.identity === choice.modelAccountIdentity),
  );
  const identity = matched?.identity ?? choice.modelAccountIdentity;
  if (!identity) return undefined;
  return {
    model: matched?.id ?? `${accountId}::${choice.model}`,
    identity,
    connection: choice.connectionId,
    ...(choice.serviceTier ? { serviceTier: choice.serviceTier } : {}),
    ...(choice.reasoningEffort ? { effort: choice.reasoningEffort } : {}),
  };
}

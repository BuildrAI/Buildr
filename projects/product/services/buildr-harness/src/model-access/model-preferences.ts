import { createHash } from 'node:crypto';
import {ModelAccessError,type ModelOffering,type ModelPreference} from './contracts.ts';

/** Native capabilities only. Each turn still needs one authorized gateway route. */
export function restrictedCatalog(models: ModelOffering[], selected: ModelOffering) {
  const alias = (item: ModelOffering) => 'buildr-' + createHash('sha256').update(JSON.stringify([
    item.id, item.contextWindow, !!item.images, item.defaultReasoningEffort, item.reasoningEfforts?.map(e=>e.id).sort(),
  ])).digest('hex').slice(0,32);
  const entries = new Map<string,ModelOffering>();
  for (const model of models) {
    if (model.enabled === false) continue;
    for (const tier of model.serviceTiers?.length ? model.serviceTiers : [undefined]) {
      const value = selectedOffering(model,tier?.id);
      const id = alias(value);
      entries.set(id,{...value,id});
    }
  }
  const route = alias(selected);
  entries.set(route,{...selected,id:route});
  return {route, turnCatalog:[...entries.values()]};
}

/** Stable private configuration identity, independent of a live gateway or account refresh. */
export function modelLeaseIdentity(accountId:string,accountIdentity:string,modelId:string,conversationId:string,agentId:string,configuration:string):string {
  return createHash('sha256').update(JSON.stringify([accountId,accountIdentity,modelId,conversationId,agentId,configuration])).digest('hex');
}

/** Undefined on legacy rows falls back to contextWindow; null deliberately does not. */
export function modelContextLimit(model:ModelOffering):number|null|undefined {
  return model.reportedContextWindow===undefined ? model.contextWindow : model.reportedContextWindow;
}

export function effectiveModel(model:ModelOffering,preference:ModelPreference|undefined):ModelOffering {
  const reported=modelContextLimit(model);
  const requested=preference?.contextWindow;
  return {...model,enabled:preference?.enabled??false,reportedContextWindow:reported,defaultContextWindow:model.contextWindow,
    contextWindowOverride:requested,contextWindow:requested===undefined?model.contextWindow:Math.min(requested,reported??requested),
    ...(preference?.preferredExecutor?{preferredExecutor:preference.preferredExecutor}:{})};
}
export function selectedOffering(model:ModelOffering,tierId?:string):ModelOffering {
  const id=tierId??model.defaultServiceTier;
  const tier=id?model.serviceTiers?.find(tier=>tier.id===id):undefined;
  if(id&&!tier)throw new ModelAccessError('model_tier_unavailable','所选模型服务档位不存在，请重新选择。');
  if(!tier)return model;
  return {...model,defaultServiceTier:id,reasoningEfforts:tier.reasoningEfforts,defaultReasoningEffort:tier.defaultReasoningEffort,
    contextWindow:(tier.contextWindow??model.contextWindow)===undefined?model.contextWindowOverride:Math.min(model.contextWindowOverride??tier.contextWindow??model.contextWindow!,tier.contextWindow??model.reportedContextWindow??model.contextWindow!)};
}
export function modelConfiguration(model:ModelOffering,tier?:string):string {
  const selected=selectedOffering(model,tier);
  return JSON.stringify([selected.defaultServiceTier??'',selected.contextWindow??null]);
}

/** A gateway alias is pinned to its original configuration. Only the requested
 * speed may vary, never the native window or the executor's effort catalog. */
export function compatibleLeaseConfigurations(model: ModelOffering, tier?: string): string[] {
  const selected = selectedOffering(model, tier);
  const capabilities = (value: ModelOffering) => JSON.stringify([
    value.contextWindow, value.defaultReasoningEffort, value.reasoningEfforts?.map(item => item.id).sort(),
  ]);
  const expected = capabilities(selected);
  return [modelConfiguration(model, tier), ...(model.serviceTiers ?? [])
    .filter(item => item.id !== selected.defaultServiceTier && capabilities(selectedOffering(model, item.id)) === expected)
    .map(item => modelConfiguration(model, item.id))];
}

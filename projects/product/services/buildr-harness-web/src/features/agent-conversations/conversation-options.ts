import {modelRoutes} from '../../lib/model-routes.ts';
import {modelPickerReasoning,sortReasoningEfforts,modelSourceName,executionAgentName,tierReasoningEffort,magpieUpstreamProvider,magpieSourceGroupLabel,type ModelPickerGroup} from '../../lib/model-picker.ts';
export {reasoningEffortLabel,reasoningEffortRank,sortReasoningEfforts,modelSourceName,executionAgentName,nextServiceTier,tierReasoningEffort} from '../../lib/model-picker.ts';
import type {ConnectionView, ConversationRun, SendDraft, CatalogModel} from './types.ts';

type CompatibilityTarget = Pick<ConnectionView,'id'|'label'|'modelPolicy'>|string|undefined;
type CompatibilityModel = Pick<CatalogModel,'provider'|'sharing'|'inference'|'executorCompatibility'>;

/**
 * Evaluate static compatibility between an executor connection and a catalog model.
 * Server `executorCompatibility` is authoritative; when absent on older snapshots,
 * fall back to `connection.modelPolicy` if present, otherwise treat as compatible
 * and defer enforcement to server-side send validation.
 */
export function catalogModelCompatibility(connection:CompatibilityTarget,item:CompatibilityModel):{compatible:boolean;reasonCode?:string;reason?:string} {
  const connectionId=typeof connection==='string'?connection:connection?.id;
  if(!connectionId)return {compatible:true};
  const declared=item.executorCompatibility?.find(entry=>entry.connectionId===connectionId);
  if(declared)return declared;
  if(typeof connection==='object'&&connection?.modelPolicy){
    const native=connection.modelPolicy.native;
    const isNative=Boolean(native?.sourceProviders.includes(item.provider));
    if(item.sharing?.kind==='executor-exclusive'&&!item.sharing.executors.includes(connectionId)){
      return {compatible:false,reasonCode:'agent_model_source_unsupported',reason:item.sharing.reason};
    }
    if(isNative&&native?.binding==='gateway-lease'&&item.inference==='none')return {compatible:false};
    if(!isNative&&native?.exclusive){
      const label=connection.label||connectionId;
      return {compatible:false,reasonCode:'agent_model_source_unsupported',reason:`${label} Agent 暂不支持选择其他供应商的模型，请改用 ${label} 原生模型。`};
    }
    if(!isNative&&(item.inference==='none'||!connection.modelPolicy.gateway)){
      return {compatible:false,reasonCode:'agent_model_source_unsupported',reason:`${connection.label||connectionId} 不支持通过模型网关接入此来源。`};
    }
  }
  return {compatible:true};
}

export function modelHarnesses(connections:ConnectionView[], model:CompatibilityModel & Pick<CatalogModel,'available'|'enabled'> & {modelId?:string}) {
  if(!model.available||model.enabled===false)return [];
  return modelRoutes(model,connections.filter(c=>c.enabled&&c.configPath&&c.capabilities?.text!==false&&c.sendGate?.state!=='paused'&&
    (model.sharing?.kind!=='executor-exclusive'||model.sharing.executors.includes(c.id))&&
    catalogModelCompatibility(c,model).compatible));
}

export function magpieModelLabel(label:string):string { return label.endsWith(' · Magpie')?label:label+' · Magpie'; }

/** Custom suppliers show the user-given name; built-in sources prefer server presentation. */
export function catalogSourceName(source:Pick<CatalogModel,'provider'|'accountLabel'|'presentation'>):string {
  return source.provider==='custom'?(source.accountLabel||'自定义供应商'):(source.presentation?.quotaLabel||source.presentation?.sourceLabel||modelSourceName(source.provider));
}

/** Disabled choices keep their actual model name; compatibility is not a name suffix. */
export function catalogConversationOption(connection:CompatibilityTarget,item:CatalogModel) {
  const compatibility=catalogModelCompatibility(connection,item);
  return {value:'shared:'+item.accountId+'::'+item.modelId,
    label:item.provider==='magpie'?magpieModelLabel(item.label):item.creditFactor!==undefined?`${item.label} · ${item.creditFactor.toFixed(2)}x`:item.label,
    disabled:!item.available||!compatibility.compatible,
    ...(!compatibility.compatible&&compatibility.reason?{title:compatibility.reason}:{})};
}

/** Group conversation models by source account, splitting Magpie models by upstream provider. */
export function conversationModelGroups(connection:CompatibilityTarget,candidates:readonly CatalogModel[]):ModelPickerGroup[] {
  const nonMagpieNameCount=new Map<string,Set<string>>();
  for(const item of candidates){
    if(item.provider==='magpie')continue;
    const name=catalogSourceName(item);
    const ids=nonMagpieNameCount.get(name)??new Set<string>();
    ids.add(item.accountId);
    nonMagpieNameCount.set(name,ids);
  }
  const groups=new Map<string,ModelPickerGroup>();
  for(const item of candidates){
    let id=item.accountId;
    let label='';
    if(item.provider==='magpie'){
      const upstream=magpieUpstreamProvider(item);
      id=upstream?`${item.accountId}::${upstream.id}`:item.accountId;
      label=magpieSourceGroupLabel(upstream?.label);
    }else{
      const name=catalogSourceName(item);
      label=name+((nonMagpieNameCount.get(name)?.size??0)>1?' · '+item.accountLabel:'');
    }
    let group=groups.get(id);
    if(!group){
      group={id,label,options:[]};
      groups.set(id,group);
    }
    group.options.push(catalogConversationOption(connection,item));
  }
  return [...groups.values()];
}
export type ConversationChoice = Pick<SendDraft,'connectionId'|'model'|'reasoningEffort'|'serviceTier'|'modelAccountId'|'modelAccountRevision'|'modelAccountIdentity'>;
export type PermissionMode=NonNullable<SendDraft['permissionMode']>;
export const permissionModeLabels:Record<PermissionMode,string>={default:'默认权限','full-access':'完全访问'};

export function conversationPermissionKey(scope:{workspaceId:string;conversationId:string}|null,draftWorkspaceId:string):string {
  return scope?JSON.stringify([scope.workspaceId,scope.conversationId]):`new:${draftWorkspaceId||'unselected'}`;
}
export function conversationPermissionStorageKey(profile:string,scope:{workspaceId:string;conversationId:string}|null,draftWorkspaceId?:string):string|null {
  if(scope)return `buildr.agent-conversation.permission:${encodeURIComponent(profile)}:${encodeURIComponent(scope.workspaceId)}:${encodeURIComponent(scope.conversationId)}`;
  return draftWorkspaceId?`buildr.agent-conversation.permission:${encodeURIComponent(profile)}:${encodeURIComponent(draftWorkspaceId)}:new`:null;
}
export function readConversationPermission(key:string|null,storage:Pick<Storage,'getItem'>):PermissionMode|undefined {
  if(!key)return;
  try{const value=storage.getItem(key);return value==='default'||value==='full-access'?value:undefined;}catch{return;}
}
export function writeConversationPermission(key:string|null,value:PermissionMode,storage:Pick<Storage,'setItem'>):boolean {
  if(!key)return false;
  try{storage.setItem(key,value);return true;}catch{return false;}
}
export function selectedConversationPermission(selected:PermissionMode|undefined,run:ConversationRun|undefined,connection?:ConnectionView):PermissionMode {
  return selected??(run ? run.permissionMode??'default' : connection&&!supportsConversationPermission(connection,'full-access')?'default':'full-access');
}
export function supportsConversationPermission(connection:ConnectionView|undefined,mode:PermissionMode):boolean {
  return (connection?.capabilities.permissionModes||['default']).includes(mode);
}

export function selectedConversationModel(connection:Pick<ConnectionView,'models'>|undefined,modelId?:string) {
  return modelId?connection?.models.find(model=>model.id===modelId):connection?.models.find(model=>model.isDefault);
}

export function conversationReasoningOptions(connection:ConnectionView|undefined,modelId?:string) {
  const model=selectedConversationModel(connection,modelId);
  return sortReasoningEfforts(model?.reasoningEfforts||[]);
}

/** 只依据所选来源及档位判断能力，不借用同名原生模型。undefined 表示尚未观察到来源。 */
export function choiceReasoningOptions(choice:ConversationChoice,connection:ConnectionView|undefined,catalog:CatalogModel[]):ReadonlyArray<{id:string}>|undefined {
  const modelId=choice.model??selectedConversationModel(connection)?.id??connection?.models[0]?.id;
  const source=catalog.find(item=>item.accountId===(choice.modelAccountId??'native-'+choice.connectionId)&&item.modelId===modelId&&(!choice.modelAccountIdentity||item.accountIdentity===choice.modelAccountIdentity));
  if(choice.modelAccountId||source){
    if(!source)return;
    const tier=source.serviceTiers?.find(item=>item.id===(choice.serviceTier??source.defaultServiceTier));
    return tier?.reasoningEfforts??source.reasoningEfforts??[];
  }
  const model=selectedConversationModel(connection,modelId);
  return model?model.reasoningEfforts??[]:undefined;
}

/** 只修正下一次选择和发送，不修改历史运行记录。 */
/** Restore a legacy variant when the same source now exposes its series and depth. */
export function restoreModelSeriesChoice<T extends {model?:string;modelAccountId?:string;reasoningEffort?:string}>(choice:T,catalog:CatalogModel[]):T {
  if(!choice.modelAccountId||!choice.model||catalog.some(model=>model.accountId===choice.modelAccountId&&model.modelId===choice.model))return choice;
  const split=/^(.*)-(low|medium|high|xhigh)$/.exec(choice.model);
  if(!split||!catalog.some(model=>model.accountId===choice.modelAccountId&&model.modelId===split[1]
    &&model.reasoningEfforts?.some(depth=>depth.id===split[2])))return choice;
  return {...choice,model:split[1],reasoningEffort:choice.reasoningEffort??split[2]};
}

export function validConversationChoice(choice:ConversationChoice,connection:ConnectionView|undefined,catalog:CatalogModel[]):ConversationChoice {
  choice=restoreModelSeriesChoice(choice,catalog);
  if(choice.modelAccountId&&!catalog.some(item=>item.accountId===choice.modelAccountId&&item.modelId===choice.model&&item.available&&item.enabled!==false&&(!choice.modelAccountIdentity||item.accountIdentity===choice.modelAccountIdentity)))return {connectionId:choice.connectionId};
  const options=choiceReasoningOptions(choice,connection,catalog);
  return choice.reasoningEffort&&options&&!options.some(item=>item.id===choice.reasoningEffort)?{...choice,reasoningEffort:undefined}:choice;
}

export function conversationReasoningSelection(connection:ConnectionView|undefined,choice:ConversationChoice) {
  const model=selectedConversationModel(connection,choice.model);
  return modelPickerReasoning(model?.reasoningEfforts??[],choice.reasoningEffort,model?.defaultReasoningEffort);
}

export function resolveNativeExecutionAccountId(
  modelAccountId:string|undefined,
  connectionId:string|undefined,
  connections?:ReadonlyArray<Pick<ConnectionView,'id'|'modelPolicy'>>,
  catalog?:ReadonlyArray<Pick<CatalogModel,'accountId'>>,
):string|undefined {
  if(modelAccountId)return modelAccountId;
  if(!connectionId)return undefined;
  const connection=connections?.find(item=>item.id===connectionId);
  if(connection?.modelPolicy?.account==='source-required')return undefined;
  const candidate=connection?.modelPolicy?.native?.defaultSourceAccountId??`native-${connectionId}`;
  if(connection?.modelPolicy?.native?.defaultSourceAccountId)return candidate;
  if(catalog?.some(item=>item.accountId===candidate))return candidate;
  if(connection?.modelPolicy?.account==='native')return candidate;
  return undefined;
}

/**
 * 同一共享模型的兼容档位按轮切换，不更换执行目标。
 * 思考深度与权限都是单轮参数：原原生会话可以用新强度或新授权接收下一条要求，不构成换人交接。
 */
export function executionTargetChanges(
  run:Pick<ConversationRun,'model'|'modelAccountId'|'serviceTier'>|undefined,
  participantConnectionId:string|undefined,
  choice:Pick<ConversationChoice,'connectionId'|'model'|'modelAccountId'|'serviceTier'>,
  options?:{
    connections?:ReadonlyArray<Pick<ConnectionView,'id'|'models'|'modelPolicy'>>;
    catalog?:CatalogModel[];
    participantModel?:string;
    participantModelAccountId?:string;
  },
):{agentChanged:boolean;modelChanged:boolean;changed:boolean} {
  if(!run)return {agentChanged:false,modelChanged:false,changed:false};
  const catalog=options?.catalog??[];
  const connections=options?.connections;
  const runAccountId=resolveNativeExecutionAccountId(
    run.modelAccountId??options?.participantModelAccountId,
    participantConnectionId,
    connections,
    catalog,
  );
  const choiceAccountId=resolveNativeExecutionAccountId(
    choice.modelAccountId,
    choice.connectionId,
    connections,
    catalog,
  );
  const runConnection=connections?.find(item=>item.id===participantConnectionId);
  const rawRunModel=run.model??options?.participantModel??(!run.modelAccountId?selectedConversationModel(runConnection)?.id:undefined);
  const restoredRun=restoreModelSeriesChoice({model:rawRunModel,modelAccountId:runAccountId},catalog);
  const restoredChoice=restoreModelSeriesChoice({model:choice.model,modelAccountId:choiceAccountId},catalog);
  const runSource=catalog.find(item=>item.accountId===runAccountId&&item.modelId===restoredRun.model);
  const choiceSource=catalog.find(item=>item.accountId===choiceAccountId&&item.modelId===restoredChoice.model);
  const runTier=run.serviceTier??runSource?.defaultServiceTier;
  const choiceTier=choice.serviceTier??choiceSource?.defaultServiceTier;
  const tierCapabilities = (id?:string) => {
    const tier=runSource?.serviceTiers?.find(item=>item.id===id);
    if(!tier||!runSource)return;
    const window=tier.contextWindow??runSource.contextWindow;
    return JSON.stringify([window===undefined?runSource.contextWindowOverride:Math.min(runSource.contextWindowOverride??window,tier.contextWindow??runSource.reportedContextWindow??window),
      tier.defaultReasoningEffort,tier.reasoningEfforts?.map(item=>item.id).sort()]);
  };
  const compatibleTier=runSource && runSource===choiceSource && run.modelAccountId && runSource.inference!=='none' &&
    tierCapabilities(runTier)!==undefined && tierCapabilities(runTier)===tierCapabilities(choiceTier);
  const agentChanged=participantConnectionId!==choice.connectionId;
  const hasExplicitChoiceTarget=Boolean(restoredChoice.model)||(!options&&(choice.model!==undefined||choice.modelAccountId!==undefined||choice.serviceTier!==undefined));
  const modelChanged=hasExplicitChoiceTarget&&(
    restoredRun.model!==restoredChoice.model||
    runAccountId!==choiceAccountId||
    (runTier!==choiceTier&&!compatibleTier)
  );
  return {agentChanged,modelChanged,changed:agentChanged||modelChanged};
}

export function executionSelectionChanged(
  run:Pick<ConversationRun,'model'|'modelAccountId'|'serviceTier'>|undefined,
  participantConnectionId:string|undefined,
  choice:Pick<ConversationChoice,'connectionId'|'model'|'modelAccountId'|'serviceTier'>,
  options?:Parameters<typeof executionTargetChanges>[3],
):boolean {
  return executionTargetChanges(run,participantConnectionId,choice,options).changed;
}

/** 状态行表达执行身份（智能体与模型）；来源账号只保留在模型设置和发送预览。 */
export function conversationRunIdentity(run:ConversationRun,connection:ConnectionView|undefined,catalog:CatalogModel[]):string {
  const restored=restoreModelSeriesChoice(run,catalog);
  const shared=catalog.find(model=>model.accountId===restored.modelAccountId&&model.modelId===restored.model);
  const model=shared?catalogSourceName(shared)+' / '+shared.label:selectedConversationModel(connection,run.model)?.label||run.model;
  const agent=connection?.provider===run.provider&&connection.label?connection.label:executionAgentName(run.provider);
  return [agent,model].filter(Boolean).join(' · ');
}

export function conversationRunTier(run:ConversationRun,catalog:CatalogModel[]):string|undefined {
  if(!run.serviceTier)return;
  const restored=restoreModelSeriesChoice(run,catalog);
  const source=catalog.find(item=>item.accountId===restored.modelAccountId&&item.modelId===restored.model);
  return source?.serviceTiers?.find(item=>item.id===run.serviceTier)?.label||run.serviceTier;
}

/** A legacy native choice must bind its own catalog source before selecting a tier. */
export function conversationTierChoice(choice:ConversationChoice,source:CatalogModel,tierId:string|undefined):ConversationChoice {
 const tier=source.serviceTiers?.find(item=>item.id===tierId);
 return {...choice,model:source.modelId,modelAccountId:source.accountId,modelAccountIdentity:source.accountIdentity,modelAccountRevision:source.accountRevision,
   serviceTier:tierId,reasoningEffort:tierReasoningEffort(tier,source.reasoningEfforts,choice.reasoningEffort)};
}

/** Never select a different subscription without an explicit user choice. */
export function officialConversationChoice(connection:ConnectionView|undefined,catalog:CatalogModel[]):ConversationChoice {
 const connectionId=connection?.id??'';
 const own=catalog.filter(item=>item.accountId==='native-'+connectionId&&item.available&&item.enabled!==false);
 const source=own.find(item=>item.modelId===connection?.models.find(model=>model.isDefault)?.id)??own[0];
 return source?{connectionId,model:source.modelId,modelAccountId:source.accountId,modelAccountRevision:source.accountRevision,modelAccountIdentity:source.accountIdentity,serviceTier:source.defaultServiceTier}:{connectionId};
}

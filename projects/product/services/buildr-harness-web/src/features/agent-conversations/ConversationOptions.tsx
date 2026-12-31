import { UsageFooter } from './UsageFooter';
import {useOptionalAgentConversations} from './AgentConversationsContext.tsx';
import { useEffect } from 'react';
import {ModelPicker} from '../../components/ModelPicker.tsx';
import { Button, Popover, Progress } from 'antd';
import { type ConnectionView, type CatalogModel } from './types.ts';
import { contextReportWindow, contextUsedPercent, conversationUsageReport } from './conversation-state.ts';
import { ContextUsageSummary } from './ContextUsageSummary.tsx';
import {rememberReasoningEffort,restoreReasoningChoice} from './conversation-preferences.ts';
import {modelHarnesses,modelSourceName,nextServiceTier,conversationTierChoice,conversationReasoningSelection,selectedConversationModel,catalogSourceName,conversationModelGroups,magpieModelLabel,type ConversationChoice} from './conversation-options.ts';
import {isAcceleratedTier} from '../../lib/model-picker.ts';

type Props = {
  connections:ConnectionView[];
  modelCatalog?:CatalogModel[];
  value:ConversationChoice;
  disabled:boolean;
  onChange(value:ConversationChoice,remember?:boolean):void;
};

export function ConversationUsage({value, modelCatalog}: Pick<Props, 'value' | 'modelCatalog'>) {
  const context=useOptionalAgentConversations();
  const shared=modelCatalog??context?.modelCatalog??[];
  const nativeModelId=value.model;
  const selectedShared=shared.find(item=>item.accountId===(value.modelAccountId??'native-'+value.connectionId)&&item.modelId===nativeModelId);
  const cache=context?.conversation?.sessionCache;
  const percent=cache?.input ? 100*cache.cached/cache.input : null;
  const rate=percent===null ? '—' : percent>99.9 && percent<100 ? '>99.9%' : percent>0 && percent<0.1 ? '<0.1%' : `${Number(percent.toFixed(1))}%`;
  const usageReport=conversationUsageReport(context?.contextReport,context?.conversation);
  const tier=selectedShared?.serviceTiers?.find(tier=>tier.id===(value.serviceTier??selectedShared.defaultServiceTier));
  const configuredWindow=selectedShared?.contextWindowOverride===undefined?(tier?.contextWindow??selectedShared?.contextWindow):Math.min(selectedShared.contextWindowOverride,tier?.contextWindow??selectedShared.reportedContextWindow??selectedShared.contextWindowOverride);
  const reportWindow=usageReport?contextReportWindow(usageReport,shared):undefined;
  const usedPercent=contextUsedPercent(usageReport,reportWindow);
  const reportSource=usageReport&&shared.find(item=>item.accountId===usageReport.modelAccountId&&item.modelId===usageReport.model&&(!usageReport.modelAccountIdentity||item.accountIdentity===usageReport.modelAccountIdentity));
  const reportLabel=usageReport?(reportSource?catalogSourceName(reportSource)+' / '+reportSource.label:usageReport.model||usageReport.modelSourceLabel||modelSourceName(usageReport.provider??'')):undefined;
  const contextDetails = <ContextUsageSummary configuredWindow={configuredWindow} report={usageReport} reportWindow={reportWindow} reportLabel={reportLabel}/>;
  const cacheDetails = <div>
      <strong>原生会话缓存命中率 · {rate}</strong>
      {cache?.input ? <>
        <div>已报告输入：{cache.input.toLocaleString()} Token</div>
        <div>缓存命中：{cache.cached.toLocaleString()} Token</div>
        <div>未命中：{(cache.input-cache.cached).toLocaleString()} Token</div>
      </> : <div>暂无可用的缓存读数</div>}

    </div>;
  if (context?.conversation?.assistantManaged) return <UsageFooter cacheLabel={rate} cacheDetails={cacheDetails}
    contextPercent={usedPercent} contextDetails={contextDetails} />;
  return <>
    <Popover trigger={['hover','click']} placement="top" content={contextDetails}><Button type="text" size="small" className="ac-context-trigger" aria-label="上下文窗口与用量"><Progress type="circle" size={14} strokeWidth={15} percent={usedPercent??0} showInfo={false}/></Button></Popover>
    {context?.conversation && <Popover trigger={['hover','click']} placement="top" content={cacheDetails}><Button type="text" size="small" aria-label={`原生会话缓存命中率 ${rate}`} style={{fontVariantNumeric:'tabular-nums',paddingInline:3}}>缓存 {rate}</Button></Popover>}
  </>;
}

export function ConversationOptions({connections,modelCatalog,value,disabled,onChange}:Props) {
  const context=useOptionalAgentConversations();
  const shared=modelCatalog??context?.modelCatalog??[];
  const original=connections.find(item=>item.id===value.connectionId);
  const nativeModelId=value.model;
  const selectedShared=shared.find(item=>item.accountId===(value.modelAccountId??'native-'+value.connectionId)&&item.modelId===nativeModelId);
  const tier=selectedShared?.serviceTiers?.find(tier=>tier.id===(value.serviceTier??selectedShared.defaultServiceTier));
  const accelerated=isAcceleratedTier(selectedShared?.serviceTiers, tier?.id, selectedShared?.defaultServiceTier);
  const effectiveShared=selectedShared?{...selectedShared,reasoningEfforts:tier?.reasoningEfforts??selectedShared.reasoningEfforts,defaultReasoningEffort:tier?.defaultReasoningEffort??selectedShared.defaultReasoningEffort}:undefined;
  const candidates=shared.filter(item=>item.enabled!==false||item.accountId===value.modelAccountId&&item.modelId===value.model);
  const routes=new Map(candidates.map(item=>[item,modelHarnesses(connections,item)]));
  const groups=conversationModelGroups(undefined,candidates.map(item=>routes.get(item)?.length?item:{...item,available:false}));
  const selectModel=(source:CatalogModel,requested?:string)=>{
    const supported=routes.get(source);
    const target=requested?supported?.find(c=>c.id===requested):supported?.[0];
    if(!target)return;
    const same=source===selectedShared&&(!value.modelAccountIdentity||value.modelAccountIdentity===source.accountIdentity);
    const serviceTier=same&&source.serviceTiers?.some(t=>t.id===value.serviceTier)?value.serviceTier:source.defaultServiceTier;
    const next={connectionId:target.id,model:source.modelId,modelAccountId:source.accountId,modelAccountRevision:source.accountRevision,modelAccountIdentity:source.accountIdentity,serviceTier};
    onChange(restoreReasoningChoice(next,target,shared),true);
  };
  const byKey=new Map(candidates.map(item=>['shared:'+item.accountId+'::'+item.modelId,item]));
  const connection=original&&(!value.model||value.modelAccountId||effectiveShared)?{...original,models:effectiveShared?[{...effectiveShared,id:effectiveShared.modelId,isDefault:true}]:[]}:original;
  const model=selectedConversationModel(connection,value.model);
  useEffect(()=>{if(selectedShared&&value.modelAccountIdentity===selectedShared.accountIdentity&&value.modelAccountRevision!==selectedShared.accountRevision)onChange({...value,modelAccountRevision:selectedShared.accountRevision},false);},[selectedShared?.accountRevision,selectedShared?.accountIdentity,value.modelAccountIdentity,value.modelAccountRevision]);
  const defaultModel=selectedConversationModel(connection);
  const reasoning=conversationReasoningSelection(connection,value);
  const modelLabel=(selectedShared?(selectedShared.provider==='magpie'?magpieModelLabel(selectedShared.label):catalogSourceName(selectedShared)+' / '+selectedShared.label)+(selectedShared.enabled===false?'（已停用）':''):undefined)||model?.label||value.model||'请选择模型';
  const unavailable=disabled||(!original?.models.length&&!shared.some(item=>item.available));
  return <div className="ac-execution-options">
    {!context?.conversation?.assistantManaged && <ConversationUsage value={value} modelCatalog={shared} />}
    <ModelPicker selectedKey={selectedShared?'shared:'+selectedShared.accountId+'::'+selectedShared.modelId:value.modelAccountId?'shared:'+value.modelAccountId+'::'+value.model:value.model||''} modelLabel={modelLabel}
      summaryLabel={context?.conversation?.assistantManaged ? selectedShared?.label || model?.label || value.model : undefined}
      defaultLabel={value.model?defaultModel?.label:'请选择模型'} reasoning={reasoning} disabled={disabled} unavailable={unavailable}
      tierSwitchable={!!selectedShared?.serviceTiers&&selectedShared.serviceTiers.length>1} tierDisabled={disabled||selectedShared?.enabled===false||!selectedShared?.available} tierLabel={tier?.label} accelerated={accelerated}
      groups={groups}
      harness={{options:key=>{const item=byKey.get(key);return item?routes.get(item)??[]:[];},selected:value.connectionId,
        select:(key,id)=>{const item=byKey.get(key);if(item)selectModel(item,id);}}}
      onCycleTier={()=>{if(selectedShared){const next=nextServiceTier(selectedShared.serviceTiers,value.serviceTier,selectedShared.defaultServiceTier);onChange(conversationTierChoice(value,selectedShared,next),true);}}}
      onSelectModel={model=>{const source=byKey.get(model);if(source)selectModel(source);}}
      onSelectEffort={effort=>{rememberReasoningEffort({...value,model:nativeModelId,...(selectedShared?{modelAccountId:selectedShared.accountId,modelAccountIdentity:selectedShared.accountIdentity}:{})},effort);onChange({...value,reasoningEffort:effort},true);}}/>

  </div>;
}

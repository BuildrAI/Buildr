import {Button, Checkbox, Select, Tag} from 'antd';
import {PlusOutlined, ReloadOutlined, RightOutlined} from '@ant-design/icons';
import {sourceStatusLabel, type AccountSelection, type ModelSourceView} from './AccountModelManager.tsx';
import type {ConversationModelPreference,modelDefaults} from './conversation-preferences.ts';
import './models-overview.css';

type Props={
  sources: ModelSourceView[]; defaults: ReturnType<typeof modelDefaults>; current?: ConversationModelPreference|null;
  disabled:boolean; showDisabled:boolean; refreshing:boolean;
  onDefault(value:ConversationModelPreference):void; onSelect(value:AccountSelection):void;
  onAdd():void; onRefresh():void; onShowDisabled(value:boolean):void; onComponents():void;
};
export function ModelsOverview({sources,defaults,current,disabled,showDisabled,refreshing,onDefault,onSelect,onAdd,onRefresh,onShowDisabled,onComponents}:Props){
  const index=defaults.findIndex(({value})=>value.model===current?.model&&value.modelAccountId===current?.modelAccountId&&value.modelAccountIdentity===current?.modelAccountIdentity);
  const selected=defaults[index];
  const route=selected?.routes.find(item=>item.id===current?.connectionId);
  const hidden=sources.filter(s=>s.sourceEnabled===false).length;
  const rows=sources.filter(s=>showDisabled||s.sourceEnabled!==false).sort((a,b)=>Number(b.status==='ready')-Number(a.status==='ready'));
  const options=defaults.map((item,value)=>({value,label:item.label}));
  return <div className="models-overview">
    <section className="model-pair">
      <div><strong>默认模型</strong><Select aria-label="默认模型" showSearch optionFilterProp="label" options={options} disabled={disabled||!options.length}
        value={selected?index:undefined} placeholder={current?'原选择不可用，请重新选择':'连接供应商并启用模型'} onChange={key=>{
          const next=defaults[key];
          onDefault({...next.value,connectionId:next.routes.find(r=>r.id===route?.id)?.id??next.value.connectionId});
        }}/></div>
      <div><strong>运行组件（Harness）</strong><Select aria-label="运行组件" disabled={disabled||!selected} value={route?.id}
        placeholder={selected?'原组件不可用，请重选':'随模型匹配'} options={selected?.routes.map(r=>({value:r.id,label:r.label}))}
        onChange={connectionId=>{if(selected)onDefault({...selected.value,connectionId});}}/></div>
      <small>新对话和未单独配置的助手使用这组默认值。只列出支持当前模型的可用组件。</small>
    </section>
    <header><h3>供应商</h3>{hidden>0&&<Checkbox checked={showDisabled} onChange={e=>onShowDisabled(e.target.checked)}>显示已停用 ({hidden})</Checkbox>}
      <Button aria-label="刷新供应商" title="刷新供应商" icon={<ReloadOutlined/>} loading={refreshing} onClick={onRefresh}/>
      <Button aria-label="添加供应商" type="primary" icon={<PlusOutlined/>} disabled={disabled} onClick={onAdd}>添加供应商</Button></header>
    <div className="model-sources">{rows.map(s=>{
      const open=(tab:AccountSelection['tab'])=>onSelect({sourceId:s.id,tab});
      const enabled=s.models.filter(m=>m.enabled).length;
      const usable=defaults.filter(d=>d.value.modelAccountId===s.id).length;
      const off=s.sourceEnabled===false;
      const ready=!off&&s.status==='ready'&&!s.loginPending;
      const quota=s.windows.find(w=>w.remainingPercent!=null);
      return <div key={s.id} className="model-source-row" data-provider={s.provider}>
        <button className="model-source-name" onClick={()=>open('quota')}><span className={`amm-provider-mark is-${s.provider}`}>{s.providerLabel[0]}</span>
          <span><strong>{s.providerLabel}</strong><small>{[s.modeLabel||s.groupLabel,s.accountLabel!==s.providerLabel?s.accountLabel:s.planLabel].filter(t=>t&&t!=='—').join(' · ')}</small></span>
        </button>
        <span><Tag color={ready?'success':undefined}>{off?'已停用':s.loginPending?'登录中':sourceStatusLabel(s)}</Tag></span>
        <Button type="link" onClick={()=>open('models')}>{usable} 可用 · {enabled} 已启用</Button>
        <Button type="text" onClick={()=>open('quota')}>{quota?`${quota.label}剩余 ${quota.remainingPercent}%`:'账号与用量'}</Button>
        <Button type="text" aria-label={`管理 ${s.providerLabel}`} onClick={()=>open('quota')}>{ready||off?'管理':'接入'} <RightOutlined/></Button>
      </div>;
    })}</div>
    <Button type="text" onClick={onComponents}>高级设置 · 管理全部运行组件 <RightOutlined/></Button>
  </div>;
}

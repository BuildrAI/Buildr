import {useEffect,useRef,useState} from 'react';
import {AutoComplete,Button,Tooltip} from 'antd';
import {ReloadOutlined} from '@ant-design/icons';
import {contextWindowText,parseContextWindow} from './context-window.ts';
const PRESET_WINDOWS=[32000,64000,128000,200000,256000,500000,1000000];
export function ModelContextInput({label,value,override,reported,defaultWindow,disabled,onSave}:{label:string;value?:number;override?:number;reported?:number|null;defaultWindow?:number;disabled:boolean;onSave(value:number|null):void}){
 const skip=useRef(false),initial=contextWindowText(override??value);
 const [draft,setDraft]=useState(initial),[invalid,setInvalid]=useState(false);
 useEffect(()=>{setDraft(initial);setInvalid(false);},[initial]);
 const commit=(raw:string)=>{if(raw===initial)return;const tokens=parseContextWindow(raw);if(tokens===undefined||(tokens!==null&&tokens>(reported??10000000))){setInvalid(true);return;}setInvalid(false);onSave(tokens);};
 const limit=reported?`可配置上限 ${reported}（${contextWindowText(reported)}）`:undefined;
 const info=[defaultWindow===undefined?undefined:`目录默认 ${contextWindowText(defaultWindow)}`,limit??(reported===null?'上游未报告上限；手动配置不保证上游支持':'没有可用的上下文窗口上限信息'),override!==undefined&&value!==undefined&&override!==value?`当前生效 ${contextWindowText(value)}`:undefined].filter(Boolean).join(' · ');
 const options=PRESET_WINDOWS.filter(size=>!reported||size<=reported).map(size=>({value:contextWindowText(size),label:contextWindowText(size)}));
 return <div className="amm-context-editor" data-prototype-position="model-context"><Tooltip title={invalid?(limit?`请输入正整数或K，不能超过${limit}`:'请输入正整数或K'):info}><AutoComplete size="small" style={{flex:1,minWidth:0}} value={draft} options={options} disabled={disabled} placeholder="如 200K" status={invalid?'error':undefined} aria-label={`${label}上下文窗口`} onChange={next=>{setDraft(next);setInvalid(false);}} onSelect={selected=>{const next=String(selected);setDraft(next);setInvalid(false);commit(next);}} onBlur={()=>{if(skip.current){skip.current=false;return;}commit(draft);}} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();commit(draft);}else if(event.key==='Escape'){skip.current=true;setDraft(initial);setInvalid(false);}}}/></Tooltip>{override!==undefined&&<Tooltip title="恢复模型默认上下文窗口"><Button type="text" size="small" icon={<ReloadOutlined/>} aria-label={`恢复${label}上下文默认值`} disabled={disabled} onClick={()=>{setInvalid(false);onSave(null);}}/></Tooltip>}</div>;
}

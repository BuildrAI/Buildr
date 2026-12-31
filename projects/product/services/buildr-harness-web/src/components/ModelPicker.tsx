import {useLayoutEffect,useEffect,useRef,useState} from 'react';
import {Button,Input,Popover,Select,Slider} from 'antd';
import {ControlOutlined,CheckOutlined,DownOutlined,SearchOutlined,ThunderboltFilled,ThunderboltOutlined} from '@ant-design/icons';
import {filterModelGroups,reasoningEffortLabel,type ModelPickerGroup} from '../lib/model-picker.ts';
import './model-picker.css';

export type ModelPickerReasoning={options:{id:string;label:string}[];index:number;ordered:boolean;inherited:boolean;label:string};
type Props={
  selectedKey:string; modelLabel:string; summaryLabel?:string; defaultLabel?:string; groups:ModelPickerGroup[];
  reasoning:ModelPickerReasoning; disabled:boolean; unavailable:boolean;
  tierSwitchable:boolean; tierDisabled:boolean; tierLabel?:string; accelerated:boolean;
  harness?: {options(key:string): {id:string;label:string}[]; selected?:string; select(key:string,id:string):void};
  onOpen?():void; resetKey?:string; compact?:boolean; id?:string; popupPlacement?:'topRight'|'bottomLeft';
  onSelectModel(key:string):void; onSelectEffort(id:string):void; onCycleTier():void;
};

/** Controlled model UI only: callers own catalog, choice, preferences and business context. */
export function ModelPicker({onOpen,harness,selectedKey,modelLabel,summaryLabel,defaultLabel='默认模型',groups,reasoning,disabled,unavailable,tierSwitchable,tierDisabled,tierLabel,accelerated,resetKey,compact=false,id,popupPlacement='topRight',onSelectModel,onSelectEffort,onCycleTier}:Props){
  const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[modelListOpen,setModelListOpen]=useState(false);
  const [expanded,setExpanded]=useState<string>();
  useEffect(()=>{setExpanded(undefined);},[modelListOpen,query,resetKey]);
  const flyout=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const menu=flyout.current;
    const anchor=modelPopup.current?.querySelector<HTMLElement>('.ac-route-row button[aria-expanded=true]');
    if(!expanded||!menu||!anchor)return;
    menu.showPopover();
    const position=()=>{
      const rect=anchor.getBoundingClientRect();
      const list=modelPopup.current!.getBoundingClientRect();
      const {width,height}=menu.getBoundingClientRect();
      const x=list.right+12+width<=innerWidth-8?list.right+12:
        list.left-width-12>=8?list.left-width-12:innerWidth-width-8;
      const y=x<list.right&&x+width>list.left?(rect.bottom+height+12<=innerHeight?rect.bottom+4:rect.top-height-4):rect.top;
      menu.style.left=`${Math.max(8,x)}px`;
      menu.style.top=`${Math.max(8,Math.min(y,innerHeight-height-8))}px`;
    };
    position();
    const frame=requestAnimationFrame(position);
    const dismiss=(event:Event)=>{
      if(menu.contains(event.target as Node)||anchor.contains(event.target as Node))return;
      setExpanded(undefined);
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape')return;
      event.preventDefault();event.stopPropagation();setExpanded(undefined);anchor.focus({preventScroll:true});
    };
    document.addEventListener('pointerdown',dismiss,true);
    document.addEventListener('scroll',dismiss,true);
    document.addEventListener('keydown',escape,true);
    window.addEventListener('resize',position);
    return()=>{
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown',dismiss,true);
      document.removeEventListener('scroll',dismiss,true);
      document.removeEventListener('keydown',escape,true);
      window.removeEventListener('resize',position);
      if(menu.isConnected)menu.hidePopover();
    };
  },[expanded]);
  // Corner placements flip but do not shift by default; keep menus inside narrow viewports.
  const popupAlign={overflow:{adjustX:true,adjustY:true,shiftX:true}};
  const trigger=useRef<HTMLButtonElement>(null),controlsRef=useRef<HTMLDivElement>(null),modelPopup=useRef<HTMLDivElement>(null);
  const closeModelList=(nextQuery='')=>{setModelListOpen(false);setQuery(nextQuery);};
  const jumpToGroup=(id:string)=>{const root=modelPopup.current;const header=Array.from(root?.querySelectorAll<HTMLElement>('[data-model-source]')??[]).find(node=>node.dataset.modelSource===id)?.closest<HTMLElement>('.ant-select-item-group');const scroll=root?.querySelector<HTMLElement>('.rc-virtual-list-holder');const first=header?.nextElementSibling as HTMLElement|null;if(header&&scroll&&first)scroll.scrollTo({top:scroll.scrollTop+first.getBoundingClientRect().top-scroll.getBoundingClientRect().top-header.getBoundingClientRect().height,behavior:'auto'});};
  useEffect(()=>{setOpen(false);setModelListOpen(false);setQuery('');},[resetKey,disabled]);
  useEffect(()=>{if(!open){setModelListOpen(false);setQuery('');}},[open]);
  useEffect(()=>{
    if(!open)return;
    const outside=(event:PointerEvent)=>{
      const target=event.target as Node;
      if(trigger.current?.contains(target)||controlsRef.current?.contains(target)||modelPopup.current?.contains(target))return;
      setOpen(false);setModelListOpen(false);setQuery('');
    };
    document.addEventListener('pointerdown',outside);
    return()=>document.removeEventListener('pointerdown',outside);
  },[open]);
  useEffect(()=>{
    if(!open)return;
    const frame=requestAnimationFrame(()=>{
      const controls=controlsRef.current;
      if(!controls||controls.contains(document.activeElement)||modelPopup.current?.contains(document.activeElement))return;
      controls.querySelector<HTMLElement>('[role="slider"],[role="radio"]')?.focus();
    });
    return()=>cancelAnimationFrame(frame);
  },[open]);
  const selectEffort=(index:number)=>{const effort=reasoning.options[index];if(effort)onSelectEffort(effort.id);};
  const visibleGroups=filterModelGroups(groups,query);
  const harnessLabel=harness?.options(selectedKey).find(item=>item.id===harness.selected)?.label;
  const selectedLabel = (label: React.ReactNode) => harnessLabel ? (
    <span className="ac-selected-model">
      <span>{label}</span><small className="ac-harness-label" title={harnessLabel}>{harnessLabel}</small>
    </span>
  ) : label;
  const controls=<div ref={controlsRef} className="ac-model-controls" role="dialog" aria-label="模型与推理强度设置" onKeyDown={event=>{
    if(event.key==='Escape'){event.stopPropagation();setOpen(false);setModelListOpen(false);setQuery('');trigger.current?.focus();}
  }}>
    <div className="ac-model-top-row">{tierSwitchable?<Button type="text" size="small" className={'ac-tier-lightning'+(accelerated?' is-active':'')} disabled={tierDisabled} aria-label="切换服务档位" aria-pressed={accelerated} title={tierLabel||'切换服务档位'} onClick={onCycleTier}>{accelerated?<ThunderboltFilled/>:<ThunderboltOutlined/>}</Button>:<Button type="text" size="small" className="ac-tier-lightning" disabled aria-label="服务档位不可切换" title="该模型未提供可切换的快速档位"><ThunderboltOutlined/></Button>}<Select<string> className="ac-model-picker" aria-label="执行模型" title="模型" variant="borderless" size="small" suffixIcon={null}
      value={selectedKey} labelRender={({label})=>selectedKey?selectedLabel(label ?? summaryLabel ?? modelLabel):defaultLabel}
      disabled={unavailable} open={open&&modelListOpen&&!unavailable} onDropdownVisibleChange={next=>{setModelListOpen(next);if(!next)setQuery('');}}
      notFoundContent={<span className="ac-model-search-empty">{groups.length?'没有匹配的模型':'暂无可选模型'}</span>}
      popupMatchSelectWidth placement={popupPlacement} dropdownAlign={popupAlign} virtual={false} listHeight={248}
      popupRender={menu=><div ref={modelPopup}>
        <div className="ac-model-search"><Input size="small" allowClear prefix={<SearchOutlined aria-hidden="true"/>} placeholder="搜索模型" aria-label="搜索模型" autoComplete="off" value={query} onChange={event=>setQuery(event.target.value)}
          onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();closeModelList();controlsRef.current?.querySelector<HTMLElement>('.ac-model-picker [role="combobox"]')?.focus();}}}/></div>
        <nav className="ac-model-source-nav" aria-label="模型供应商快速定位">{visibleGroups.map(group=><Button key={group.id} size="small" type="text" onMouseDown={event=>{event.preventDefault();event.stopPropagation();}} onClick={event=>{event.stopPropagation();jumpToGroup(group.id);}}>{group.label}</Button>)}</nav>{menu}</div>}
      classNames={{popup:{root:'ac-panel-popup ac-choice-popup ac-model-list-popup'}}}
      options={visibleGroups.map(group=>({label:<span data-model-source={group.id}>{group.label}</span>,options:group.options}))}
      optionRender={({data})=>{
        const key=String(data.value);
        const routes=!data.disabled&&harness?.options(key);
        if(!routes||!routes.length||!harness)return data.label;
        const shown=expanded===key;
        return <div className="ac-route-option">
          <div className="ac-route-row"><span>{key===selectedKey ? selectedLabel(data.label) : data.label}</span>
            <button type="button" aria-label={`${data.label} 的 Harness`} title="选择 Harness" aria-expanded={shown}
              onMouseDown={e=>e.preventDefault()} onKeyDown={e=>{if(e.key!=='Escape')e.stopPropagation();}}
              onClick={e=>{e.stopPropagation();setExpanded(shown?undefined:key);}}><ControlOutlined/></button>
          </div>
          {shown&&<div ref={flyout} popover="manual" className="ac-row-routes" role="group" aria-label="Harness" onMouseDown={e=>e.preventDefault()}
            onKeyDown={e=>{if(e.key!=='Escape')e.stopPropagation();}} onClick={e=>e.stopPropagation()}>
            {routes.map((route,index)=><button type="button" key={route.id} aria-pressed={key===selectedKey&&route.id===harness.selected}
              onClick={()=>{harness.select(key,route.id);closeModelList();}}>{route.label}{index===0&&<small>默认</small>}
              {key===selectedKey&&route.id===harness.selected&&<CheckOutlined/>}</button>)}
          </div>}
        </div>;
      }}
      onSelect={key=>onSelectModel(key)}/></div>
    <div className="ac-effort-controls">
      {reasoning.ordered&&reasoning.index>=0?<div className="ac-depth-slider"><Slider min={0} max={reasoning.options.length-1} step={1} dots value={reasoning.index} disabled={disabled} ariaLabelForHandle="思考深度" ariaValueTextFormatterForHandle={index=>reasoningEffortLabel(reasoning.options[index]!)} tooltip={{open:false}} onChange={selectEffort}/><div className="ac-depth-labels">
        {reasoning.options.map((option,index)=><button type="button" key={option.id} tabIndex={-1}
          disabled={disabled} aria-pressed={index===reasoning.index} onClick={()=>selectEffort(index)}
          style={{left:`${index/(reasoning.options.length-1)*100}%`,width:`${100/(reasoning.options.length-1)}%`}}>
          {reasoningEffortLabel(option)}
        </button>)}
      </div></div>:reasoning.options.length?<div className="ac-effort-list" role="radiogroup" aria-label="思考深度" onKeyDown={event=>{if(!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(event.key)||disabled)return;event.preventDefault();const next=(Math.max(0,reasoning.index)+(event.key==='ArrowDown'||event.key==='ArrowRight'?1:-1)+reasoning.options.length)%reasoning.options.length;selectEffort(next);event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();}}>{reasoning.options.map((effort,index)=><Button key={effort.id} role="radio" tabIndex={index===Math.max(0,reasoning.index)?0:-1} aria-checked={index===reasoning.index} type="text" className={index===reasoning.index?'is-selected':''} disabled={disabled} onClick={()=>selectEffort(index)}><span>{reasoningEffortLabel(effort)}</span>{index===reasoning.index&&<CheckOutlined aria-hidden="true"/>}</Button>)}</div>:<p className="ac-effort-unavailable">此模型未提供可调节的推理强度</p>}
    </div>
  </div>;
  return <Popover rootClassName="ac-panel-popup ac-model-popover" trigger="click" placement={popupPlacement} align={popupAlign} destroyOnHidden open={open&&!unavailable} onOpenChange={next=>{if(next&&!unavailable)onOpen?.();setOpen(next&&!unavailable);if(!next){setModelListOpen(false);setQuery('');}}} content={controls}>
    <Button ref={trigger} id={id} type="text" size="small" className={compact?'execution-model-trigger':'ac-model-trigger'} aria-label={compact?'选择执行模型':'模型与推理强度'} aria-haspopup="dialog" aria-expanded={open&&!unavailable}
      title={modelLabel+(harnessLabel?` · ${harnessLabel}`:'')+(tierLabel?` · ${tierLabel}`:'')+(reasoning.options.length?` · ${reasoning.label}${reasoning.inherited?'（默认）':''}`:'')} disabled={unavailable}>
      {!compact&&!summaryLabel&&accelerated&&<ThunderboltFilled className="ac-tier-mark" aria-hidden="true"/>}
      {!compact&&<span className="ac-model-label">{summaryLabel || modelLabel}</span>}
      {!compact&&!summaryLabel&&harnessLabel&&<span className="ac-harness-label">{harnessLabel}</span>}
      {!compact&&!summaryLabel&&reasoning.options.length>0&&<span className="ac-model-effort">{reasoning.label}</span>}
      <DownOutlined/>
    </Button>
  </Popover>;
}

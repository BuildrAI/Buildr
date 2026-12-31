import { CloseOutlined, DownOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Dropdown, Input, type InputRef } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './task-search.css';

// Suspend stale reads as soon as typing starts. Changing the filter or leaving
// the list consumes the pending input immediately, without a second timer.
export function useSearchDelay(text: string, visible: boolean, scope: string) {
  const [applied, apply] = useState({ text: '', scope });
  const [composing, compose] = useState(false);
  const changed = text !== applied.text || scope !== applied.scope;
  const waiting = visible && scope === applied.scope && (composing || (!!text && changed));
  useEffect(() => {
    if (!visible) compose(false);
    if (!changed || (waiting && composing)) return;
    if (!waiting) return apply({ text, scope });
    const timer = window.setTimeout(() => apply({ text, scope }), 300);
    return () => window.clearTimeout(timer);
  }, [text, scope, visible, changed, waiting, composing]);
  return { waiting, compose, flush: () => apply({ text, scope }) };
}

// Reveal only the clipped edge. Neither a new count nor a manual horizontal
// scroll should pull a visible tab back to the start or scroll its ancestors.
export function useVisibleTab(selection: string, visible: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!visible || !bar) return;
    const reveal = () => {
      const tab = bar.querySelector('[aria-selected="true"], [aria-pressed="true"]');
      if (!tab || !bar.clientWidth) return;
      const { left, right } = bar.getBoundingClientRect();
      const bounds = tab.getBoundingClientRect();
      if (bounds.left < left) bar.scrollLeft -= left - bounds.left;
      else if (bounds.right > right) bar.scrollLeft += bounds.right - right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [selection, visible]);
  return ref;
}

type WorkspacePicker = { value: string; names: Record<string, string>; select(value: string): void };

export function InlineSearch({ name, query, change, compose, workspace }: {
  name: '目标' | '任务';
  query: string | null;
  change(value: string | null): void;
  compose(value: boolean): void;
  workspace?: WorkspacePicker;
}) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<InputRef>(null);
  const button = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const open = query !== null;
  const hasText = !!query?.trim();
  const action = `${hasText ? '清空' : '关闭'}${name}搜索`;
  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
    else if (restore.current) button.current?.focus({ preventScroll: true });
    restore.current = false;
  }, [open]);

  function collapse(restoreFocus: boolean) {
    restore.current = restoreFocus;
    compose(false);
    change(null);
  }
  const label = workspace?.value ? workspace.names[workspace.value] || '工作空间不可用' : '全部';
  const picker = workspace && <Dropdown trigger={['click']} placement="bottomRight"
    getPopupContainer={() => root.current!}
    popupRender={menu => <div onMouseDown={event => event.preventDefault()}>{menu}</div>}
    menu={{
      selectable: true, selectedKeys: [workspace.value],
      items: [{ key: '', label: '全部' }, ...Object.entries(workspace.names).map(([key, label]) => ({ key, label }))],
      onClick: ({ key }) => {
        workspace.select(key);
        input.current?.focus({ preventScroll: true });
      },
    }}>
    <Button type="text" size="small" className="bot-search-workspace" aria-haspopup="menu"
      aria-label={'任务列表工作空间：' + label} title={label} onMouseDown={event => event.preventDefault()}>
      <span>{label}</span><DownOutlined aria-hidden />
    </Button>
  </Dropdown>;

  return <div ref={root} className="bot-inline-search" onCompositionStart={() => compose(true)}
    onCompositionEnd={() => compose(false)} onBlur={event => {
      if (open && !hasText && !event.currentTarget.contains(event.relatedTarget)) collapse(false);
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
      event.stopPropagation();
      if (workspace?.value) workspace.select('');
      collapse(true);
    }}>
    {open ? <Input ref={input} className="bot-search-field" aria-label={`搜索${name}`}
      maxLength={name === '目标' ? 300 : undefined} placeholder={name === '目标' ? '搜索目标或预期结果' : '搜索任务'}
      prefix={<SearchOutlined />} value={query} onChange={event => change(event.target.value)}
      suffix={<>
        <Button type="text" size="small" title={action} aria-label={action} icon={<CloseOutlined />}
          onMouseDown={event => event.preventDefault()} onClick={() => {
            if (!hasText) return collapse(true);
            change('');
            input.current?.focus({ preventScroll: true });
          }} />
        {picker}
      </>} /> : <>
      <Button type="text" size="small" ref={button} title={`搜索${name}`} aria-label={`搜索${name}`}
        onClick={() => change('')} icon={<SearchOutlined className="ac-history-search-icon" />} />
      {!!workspace?.value && picker}
    </>}
  </div>;
}

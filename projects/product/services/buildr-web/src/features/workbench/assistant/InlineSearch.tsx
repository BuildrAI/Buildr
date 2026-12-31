import { CloseOutlined, SearchOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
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

export function InlineSearch({ name, onOpen, onClose, compose, children }: {
  compose(value: boolean): void;
  name: '目标' | '任务';
  onOpen(): void;
  onClose(): void;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const field = useId();
  const open = !!children;
  const label = open ? `关闭${name}搜索` : `搜索${name}`;
  function close() {
    compose(false);
    onClose();
    button.current?.focus();
  }
  return <div className="bot-inline-search" onCompositionStart={() => compose(true)}
    onCompositionEnd={() => compose(false)} onKeyDown={event => {
    if (open && event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.stopPropagation();
      close();
    }
  }}>
    {open && <div id={field} className="bot-search-field">{children}</div>}
    <Button type="text" size="small" ref={button} title={label} aria-label={label}
      aria-expanded={open} aria-controls={open ? field : undefined} onClick={open ? close : onOpen}
      icon={open ? <CloseOutlined /> : <SearchOutlined className="ac-history-search-icon" />} />
  </div>;
}

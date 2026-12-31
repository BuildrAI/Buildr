import { InfoCircleOutlined, RightOutlined } from '@ant-design/icons';
import { Button, Modal } from 'antd';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { copyText } from '../../lib/copyText.ts';
import { CopyButton } from '../../components/CopyButton.tsx';
import { MarkdownHost } from '../../components/MarkdownHost.tsx';
import { dispatchSectionsForReading, instructionForReading, parseDispatchContext, type DispatchContextSection, type ParsedDispatchContext } from './dispatch-context.ts';

export type PromptProps = {
  id: string;
  text: string;
  reading?: { body: string; note: string };
  images?: ReactNode;
  copyAction?: (text: string) => ReactNode;
  diagnostic?: ReactNode;
};

// No attachment resolver or file actions: quoted content is a snapshot, not
// permission to read a file from the execution workspace.
function DispatchText({ text }: { text: string }) {
  return <MarkdownHost markdown={text} className="ac-dispatch-markdown" options={{ headingOffset: 3 }} />;
}

function renderSection({ title, content }: DispatchContextSection, index: number) {
  return <section key={`${index}-${title}`} className="ac-dispatch-section">
    <h3>{title}</h3>
    <DispatchText text={content} />
  </section>;
}

function DispatchDetails({ dispatch, instruction }: { dispatch: ParsedDispatchContext; instruction: string }) {
  const [open, setOpen] = useState(false);
  const region = useRef<HTMLDivElement>(null);
  const { context, guidance } = useMemo(() => dispatchSectionsForReading(dispatch.sections), [dispatch]);
  const close = () => setOpen(false);
  const copyAll = async () => {
    const button = document.activeElement;
    const copied = await copyText(dispatch.raw);
    // CopyButton temporarily disables itself. Keep keyboard focus inside the dialog.
    if (copied && document.activeElement === button) region.current?.focus({ preventScroll: true });
    return copied;
  };
  return <>
    <div className="ac-dispatch-context-row">
      <button type="button" className="ac-dispatch-context-trigger" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <InfoCircleOutlined aria-hidden="true" />调度上下文 · {dispatch.kind}
      </button>
    </div>
    <Modal open={open} title={<span>调度上下文 <span className="ac-dispatch-kind">{dispatch.kind}</span></span>}
      onCancel={close} centered width={760} destroyOnHidden className="ac-dispatch-context-modal"
      footer={<div className="ac-dispatch-footer">
        <CopyButton type="text" size="middle" text={dispatch.raw} write={copyAll}>复制完整内容</CopyButton>
        <Button aria-label="关闭" onClick={close}>关闭</Button>
      </div>}>
      <div ref={region} className="ac-dispatch-sections" tabIndex={0} role="region" aria-label="调度内容">
        <section className="ac-dispatch-section is-instruction">
          <h3>本轮分工</h3>
          <DispatchText text={instruction} />
        </section>
        {context.map(renderSection)}
        {guidance.length > 0 && <details className="ac-dispatch-guidance" onToggle={({ currentTarget }) => {
          if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' });
        }}>
          <summary>Buildr 执行说明<RightOutlined aria-hidden="true" /></summary>
          {guidance.map(renderSection)}
        </details>}
      </div>
    </Modal>
  </>;
}

/** Both the turn head and a dispatch appended to a running turn use this view. */
export function ConversationPrompt({ text, reading, images, copyAction, diagnostic, inline }: PromptProps & { inline?: boolean }) {
  const dispatch = useMemo(() => reading ? undefined : parseDispatchContext(text), [text, reading]);
  const instruction = dispatch && instructionForReading(dispatch.instruction);
  const content = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node || expanded) return;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // Markdown and attachments can arrive after the outer box has hit its cap.
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [text, reading?.body, reading?.note, images, expanded]);
  if (inline && !dispatch) return <><div className="ac-user-bubble"><p>{text}</p>{images}{diagnostic}</div>{copyAction?.(text)}</>;
  return <>
    <div className={'ac-user-bubble' + (dispatch ? ' is-dispatch' : '')}>
      <div ref={content} className={'ac-turn-prompt-content' + (expanded ? ' is-expanded' : long ? ' is-clipped' : '')} tabIndex={expanded ? 0 : undefined}>
        <div className="ac-prompt-body">
          {instruction ? <DispatchText text={instruction} /> : text && <p>{reading?.body ?? text}</p>}
          {images}
          {reading && <p className="ac-prompt-note">{reading.note}</p>}
        </div>
      </div>
      {long && <button type="button" className="ac-turn-prompt-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起内容' : '展开内容'}</button>}
      {dispatch && instruction && <DispatchDetails dispatch={dispatch} instruction={instruction} />}
      {diagnostic}
    </div>
    {copyAction?.(dispatch?.instruction ?? text)}
  </>;
}

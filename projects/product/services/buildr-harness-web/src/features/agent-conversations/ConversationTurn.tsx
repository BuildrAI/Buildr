import { DownOutlined, RightOutlined } from '@ant-design/icons';
import { useRef, type ReactNode } from 'react';
import { ConversationExecutionIndicator } from './ConversationExecutionIndicator.tsx';
import { locateConversationContent } from './conversation-reading.ts';
import { ConversationPrompt, type PromptProps } from './ConversationPrompt.tsx';

type Props = {
  id: string;
  runId?: string;
  prompt?: PromptProps;
  identity?: string;
  executing?: boolean;
  startedAt?: string;
  showExecutionIndicator?: boolean;
  finishedAt?: string;
  processExpanded?: boolean;
  onToggleProcess?: () => void;
  onCollapseProcess?: () => void;
  collapseLabel?: string;
  summary?: ReactNode;
  children?: ReactNode;
};

/** Keeps the input and its assistant together while reading this part of the conversation. */
export function ConversationTurn({ id, runId, prompt, identity, executing = false, startedAt, showExecutionIndicator = true, finishedAt, processExpanded, onToggleProcess, onCollapseProcess, collapseLabel = '收起处理过程', summary, children }: Props) {
  const turn = useRef<HTMLElement>(null), body = useRef<HTMLDivElement>(null);
  const locateInput = () => { if (turn.current) locateConversationContent(turn.current, false); };
  const locateAssistant = () => {
    const target = body.current?.querySelector<HTMLElement>('.ac-message.is-assistant') || body.current;
    if (target) locateConversationContent(target);
  };
  /* While a run is still preparing there is nothing to identify yet; the row appears once it carries time, failures or controls. */
  const canToggleProcess = Boolean(onToggleProcess || onCollapseProcess);
  const showIdentity = Boolean(identity || canToggleProcess) && (!executing || Boolean(startedAt) || canToggleProcess);
  const identityExpanded = onToggleProcess ? Boolean(processExpanded) : true;
  const identityActionLabel = onToggleProcess ? (processExpanded ? '收起处理过程' : '展开处理过程') : onCollapseProcess ? collapseLabel : '定位助手内容';
  const handleIdentityClick = () => {
    if (onToggleProcess) { onToggleProcess(); if (processExpanded) requestAnimationFrame(locateInput); return; }
    if (onCollapseProcess) { onCollapseProcess(); requestAnimationFrame(locateInput); return; }
    locateAssistant();
  };
  return <section ref={turn} className={'ac-turn' + (executing ? ' is-executing' : '')} data-turn-id={id} data-run-id={runId} tabIndex={-1}>
    <div className="ac-turn-head">
      <div className="ac-turn-context">
        {prompt && <article className="ac-message is-user ac-turn-prompt" data-entry-id={prompt.id}>
          <ConversationPrompt key={prompt.id} {...prompt} />
        </article>}
      </div>
      {showIdentity && <div className="ac-turn-identity">
          {canToggleProcess ? <button type="button" className="ac-message-identity ac-turn-identity-link ac-turn-identity-toggle" aria-label={identityActionLabel} title={identityActionLabel} aria-expanded={identityExpanded} onClick={handleIdentityClick}>
            <span className="ac-turn-identity-name">{identity||'助手'}</span>
            {showExecutionIndicator && startedAt && <ConversationExecutionIndicator startedAt={startedAt} active={executing} finishedAt={finishedAt} />}
            {identityExpanded ? <DownOutlined className="ac-turn-identity-caret" /> : <RightOutlined className="ac-turn-identity-caret" />}
          </button> : <>
            <button type="button" className="ac-message-identity ac-turn-identity-link" aria-label={identityActionLabel} title={identityActionLabel} onClick={handleIdentityClick}>{identity||'助手'}</button>
            {showExecutionIndicator && startedAt && <ConversationExecutionIndicator startedAt={startedAt} active={executing} finishedAt={finishedAt} />}
          </>}
        </div>}
      {summary}
    </div>
    <div ref={body} className="ac-turn-content" tabIndex={-1}>{children}</div>
  </section>;
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'antd';
import { MarkdownHost } from '../../../components/MarkdownHost';
import { prepareWorkbenchMarkdown } from '../development-workbench-presentation';

const WORKBENCH_MARKDOWN_OPTIONS = { headingOffset: 3 } as const;

export function WorkbenchMarkdown({
  text,
  maxHeight,
  onLocalFile,
  className,
  expandLabel = '展开全部',
  collapseLabel = '收起',
}: {
  text: string;
  maxHeight?: number;
  onLocalFile?: (path: string) => void;
  className?: string;
  expandLabel?: string;
  collapseLabel?: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const markdown = useMemo(() => prepareWorkbenchMarkdown(text), [text]);

  const options = useMemo(() => onLocalFile ? {
    ...WORKBENCH_MARKDOWN_OPTIONS,
    allowAbsoluteFileLinks: true,
    blockedLinkDisplay: 'label' as const,
    onRelativeLinkClick: onLocalFile,
  } : WORKBENCH_MARKDOWN_OPTIONS, [onLocalFile]);

  useLayoutEffect(() => {
    setExpanded(false);
  }, [markdown]);

  useEffect(() => {
    if (!maxHeight) {
      setOverflowing(false);
      return;
    }
    const el = bodyRef.current;
    if (!el || expanded) return;
    const measure = () => {
      if (el.clientHeight > 0) {
        setOverflowing(el.scrollHeight > maxHeight + 16);
      }
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [markdown, maxHeight, expanded]);

  const clamped = Boolean(maxHeight && overflowing && !expanded);
  const regionClass = [
    'development-markdown-region',
    clamped ? 'is-clamped' : undefined,
    className,
  ].filter(Boolean).join(' ');

  return (
    <div className={regionClass}>
      <div
        ref={bodyRef}
        className="development-markdown-wrap"
        style={clamped && maxHeight ? { maxHeight } : undefined}
      >
        <MarkdownHost markdown={markdown} className="development-markdown" options={options} />
      </div>
      {maxHeight && (overflowing || expanded) && (
        <Button
          type="link"
          size="small"
          className="development-inline-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? collapseLabel : expandLabel}
        </Button>
      )}
    </div>
  );
}

import { useState } from 'react';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { briefLines, compactBrief } from './goal-brief';

export function GoalBrief({
  text,
  mode,
  omit,
  compact = false,
}: {
  text: string;
  mode?: Parameters<typeof briefLines>[1];
  omit?: string[];
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const facts = briefLines(text, mode, omit);
  const lines = compact && facts.length ? [compactBrief(facts)] : facts;
  const full =
    lines.join('') !== text.trim() ||
    lines.some((line) => line.length > 35) ||
    text.length > 100 ||
    /[\n`*\[]/.test(text);
  if (!full) return <div className="goal-brief">{text}</div>;
  return (
    <div className="goal-brief">
      {open ? (
        <WorkbenchMarkdown text={text} />
      ) : (
        lines.map((line) => (
          <div className="goal-fact" key={line}>
            {line}
          </div>
        ))
      )}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '收起原文' : '查看原文'}
      </button>
    </div>
  );
}

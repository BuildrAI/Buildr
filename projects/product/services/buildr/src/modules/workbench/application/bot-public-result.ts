import type { Answer } from '../domain/assistant-answer.ts';
import { readingRules, readReport } from './assistant-reading.ts';
import { renderUpdate } from './assistant-report.ts';

// An explicit public summary, not the raw verdict or a fragment of a worker's
// output. Do not ask the decision model to compose documents or repeat prose.
export const publicResultRules = `
先按最新有效要求区分必要缺口和额外发现。只有有效要求（含适用的默认推进目标和工作空间补充）或实现其必要效果所缺的结果才列入 missingRequired。执行建议、自拟验证、额外适配不自动成为要求；原要求已满足就交付，说明实际限制，不为旁支补办、阻塞或索要决定。若限制直接妨碍要求的效果，仍须补查或说明受阻，不以代码完成替代生效。用户已明确禁止的途径不是待选方案，不能据此要求重新授权；没有其他选择时说明限制，needsUser:false。
V2 公开答复：deliver、可归档或需用户决定的 wait 优先加 publish:"result"，summary 即直接给用户的独立可读的简明答复，可分段，不再另写一份。区分已有成果与尚未办妥的操作，工程收尾达标表述为待交付，工作台确认完成后才称已完成，禁止用归档或收档描述任务和目标，不预告发布或验收，不显示内部编号、调度或过程。只在确有价值时说下一步、推荐理由和需要用户决定或授权的具体事项；已有授权自主继续，不反问是否继续，建议不等于授权。
${readingRules}
决定附文才加 readings:[{"title":"主题","sourceTask":"本轮任务ID"}] 原样引用可公开的完整回执，或用 path 代替 sourceTask 引用本轮成果文件。不能附内部、敏感或过期内容。多方结果需要综合表达时省略 publish，将已核实结论、证据和限制写入 summary，由答复会话统一表达一次。不要在决定里写长文。已有反馈时只讲新增结果或更正，每项新增任务用 anchors:[{"task":"任务ID","anchor":"回执和摘要都包含的新增原话"}]，不能遗漏。
补办 follow 默认静默。若已取得用户可独立使用的重要成果且还有工作，例如两项修复中一项已验证可用，给一次 publish:"milestone"，summary 只说已核实进展和剩余工作，不宣布下一步已开始。仅剩同一成果的验证或疑点澄清时等核实后一起答复。仅定位文件、常规检查、排队和重复进展不播报。其他内部摘要不加 publish。`;

type Reference = { title?: unknown; path?: unknown; sourceTask?: unknown };
export function publicResult(
  reply: Answer | undefined,
  refs: unknown,
  paths: string[],
  sources: Map<string, string>,
  previous: string[],
  incremental: boolean,
  anchors: unknown,
) {
  if (!reply || previous.includes(reply.text)) return;
  if (incremental) {
    if (!sources.size || !Array.isArray(anchors)) return;
    // Use the same per-task evidence and repetition guards as the legacy
    // composer, without making the model emit its text twice.
    const items = anchors.map((a) => ({ task: a?.task, anchor: a?.anchor, text: reply.text }));
    if (!renderUpdate(JSON.stringify({ text: reply.text, items }), sources, previous, false)) return;
  }
  if (refs === undefined) return { reply, readings: undefined };
  if (
    !Array.isArray(refs) ||
    !refs.every(
      (r: Reference) =>
        r &&
        typeof r.title === 'string' &&
        Object.keys(r).every((k) => ['title', 'sourceTask', 'path'].includes(k)) &&
        (typeof r.sourceTask === 'string') !== (typeof r.path === 'string'),
    )
  )
    return;
  const parsed = readReport(JSON.stringify({ text: reply.text, readings: refs }), paths, false, sources);
  if ((parsed.readings?.length ?? 0) !== refs.length) return;
  return { reply, readings: parsed.readings };
}

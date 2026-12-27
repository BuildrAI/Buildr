// Extract complete source statements, never turn a message into a lifecycle transition.
const constraint =
  /尚未|未能|未[经做验测完确解通发部上]|不支持|不允许|不可|仅限|只读|仍需|阻塞|失败|异常|冲突|无法|缺少|待确认|需授权|未获|限制[:：]/;
const change =
  /已(?:完成|交付|修复|通过|更新|合并|核对|验证|部署|上线|取消|恢复|决定|确认|调整|新增|删除|解决|返回|改|保存|提交|发布|修正|生成|更正|接入|支持|停止|拒绝|整理)|通过了|发布成功|完成了|终止|退回|撤回|改为|更正|\d+\s*组.*通过/;
const decision = /需要你|请(?:你)?(?:确认|选择|决定|授权)|是否|[？?]$|待决策/;
const narration = /^(?:我会|我将|我先|接下来我|接下来会|让我先|好的[，。]|收到[，。]|正在准备)/;
const generic =
  /^(?:相关执行任务已交付，请核对证据后验收|已按要求(?:完成|处理)|正在处理|已完成|进行中|暂无|无|无下一步|下一步[:：]?暂无)[。！]?$/;
export const sameText = (a?: string, b?: string) =>
  !!a && !!b && a.trim().replace(/[。.]$/, '') === b.trim().replace(/[。.]$/, '');

type Mode = 'result' | 'requirement' | 'decision' | 'action';
export function briefLines(text: string, mode: Mode = 'result', omit: string[] = []) {
  const unique = new Set<string>();
  let fenced = false;
  let prefix = '';
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || /^\s*(\||>)/.test(raw)) continue;
    const line = raw
      .trim()
      .replace(/^([-+*]|\d+[.)、])\s+/, '')
      .replace(/\*\*/g, '')
      .trim();
    if (/^#{1,6}\s/.test(line) || /[:：]$/.test(line)) {
      prefix = line.replace(/^#+\s*|[:：]$/g, '') + '：';
      continue;
    }
    if (!line) continue;
    for (const part of line.split(/(?<=[。！？])|(?<=[.!?])\s+/)) {
      const value = part.trim();
      if (!value || generic.test(value) || omit.some((s) => sameText(value, s))) continue;
      if (mode === 'result' && narration.test(value) && !constraint.test(value)) continue;
      const statement = prefix + value;
      unique.add(statement);
    }
  }
  const lines = [...unique];
  if (!lines.length) return [];
  const important = lines.find((line) => constraint.test(line));
  const lead =
    mode === 'decision'
      ? lines.find((line) => decision.test(line))
      : mode === 'result'
        ? lines.find((line) => change.test(line) && !narration.test(line))
        : undefined;
  const response =
    mode === 'result' ? lines.slice().reverse().find((line) => /^\[(已决策|验收退回|退回补充)\]/.test(line)) : undefined;
  const first = response ?? lead ?? lines[0];
  const second =
    important && important !== first
      ? important
      : lines.find(
          (line) => line !== first && (mode !== 'result' || change.test(line) || decision.test(line)),
        );
  return second ? [first, second] : [first];
}

export function compactBrief(lines: string[]) {
  if (/^\[(已决策|验收退回|退回补充)\]/.test(lines[0] ?? '')) return lines[0];
  if (lines.length < 2 || !constraint.test(lines[1])) return lines[0];
  // Keep caveats visible even in a one-line list.
  return lines.join(' ').length <= 64 ? lines.join(' ') : lines[1];
}

export function keyEvents<T extends { id: string; text: string; role: string; task?: string }>(
  events: T[],
  source?: string,
) {
  const seen = new Set<string>();
  return events.filter((event) => {
    if (event.id === source) return true;
    const text = event.text.trim();
    if (event.role === 'user' && /^(好[的啊]?|谢谢|嗯|收到|明白了)[！。!]*$/.test(text)) return false;
    if (
      !text ||
      (event.role !== 'user' &&
        !briefLines(text).some((line) =>
          [constraint, change, decision].some((pattern) => pattern.test(line)),
        ))
    )
      return false;
    const key = JSON.stringify([event.task, event.role, text]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

import type { Reading } from '../domain/assistant.ts';

export const readingRules = `按用户阅读目的和已有知识自然表达，不按字数截断。气泡独立说清结论、关键依据、实际影响、风险、限制、未验证项和待决定问题，保留估计和条件。普通交流不折叠、不强制附文。完整方案、详细设计、复杂统计应提供聚焦综述和可直接阅读的材料，不让用户去任务中找。优先复用本批 receipt.files 中的真实成果，不附过程文件，不在正文重复链接。解释用位图用 after 指定紧邻的正文段落末尾原文（唯一短语）；信息密集的辅助图可加 dense:true，独立成果省略 after。大量图表精选代表并附完整报告。若本轮 receipt.final 已有完整方案、报告或长文，优先使用 {"title":"完整方案","sourceTask":"对应 task 的原值"} 引用原文，气泡只说重点，不要在 markdown 重写原文。既无文件又无完整原文时可将有独立阅读价值的详细内容忠实整理为 markdown，不能添加事实。仅有材料时用 JSON {"text":"气泡正文","readings":[{"title":"名称","path":"本轮原样绝对路径","after":"可选"},{"title":"完整方案","markdown":"详细正文"}]}；增量模式不能改变 items 和 conclusion，readings 放在同级。`;

export function readReport(raw: string, paths: string[], incremental = false, originals = new Map<string, string>()): { text: string; readings?: Reading[] } {
  const text = raw.trim();
  const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let data;
  try {
    data = JSON.parse(clean);
  } catch {
    if (/^\{\s*"(?:text|readings)"\s*:/.test(clean)) throw new Error('材料格式不完整');
    return { text };
  }
  if (!incremental && typeof data?.text !== 'string') {
    if (data?.readings) throw new Error('缺少正文');
    return { text };
  }
  const body = incremental ? text : data.text.trim();
  const allowed = new Set(paths),
    seen = new Set<string>();
  const readings: Reading[] = [];
  for (const row of Array.isArray(data?.readings) ? data.readings : []) {
    if (typeof row?.title !== 'string' || !row.title.trim()) continue;
    const title = row.title.trim();
    if (typeof row.sourceTask === 'string') {
      const markdown = originals.get(row.sourceTask);
      if (markdown?.trim() && !seen.has(markdown)) {
        readings.push({ title, markdown });
        seen.add(markdown);
      }
    } else if (typeof row.path === 'string') {
      const path = row.path;
      if (
        !allowed.has(path) ||
        seen.has(path) ||
        !/^(?:\/(?!\/)|[a-z]:\/)/i.test(path) ||
        /[\x00-\x1f\x7f\\]/.test(path) ||
        path.split('/').includes('..')
      )
        continue;
      seen.add(path);
      const after =
        typeof row.after === 'string' && /\.(png|jpe?g|webp|gif|avif|bmp|ico)$/i.test(path)
          ? row.after.trim()
          : undefined;
      readings.push({ title, path, after, ...(after && row.dense === true ? { dense: true } : {}) });
    } else if (
      typeof row.markdown === 'string' &&
      row.markdown.trim() &&
      !seen.has(row.markdown) &&
      row.markdown.trim() !== body
    ) {
      seen.add(row.markdown);
      readings.push({ title, markdown: row.markdown });
    }
  }
  return { text: body, ...(readings.length ? { readings } : {}) };
}

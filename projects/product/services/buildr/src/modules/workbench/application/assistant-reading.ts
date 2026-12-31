import type { Reading } from '../domain/assistant.ts';

export const answerStyle = `主聊正文遵循用户指定格式和本次专用要求。简单问题自然简答，不套模板。复杂答复结论先行，按内容选用 Markdown：多主题用独立的分级标题，并列发现用列表，数据或方案对比优先用简表。一段一个要点，只加粗关键判断和重要数字，不用整句加粗代替标题。风险、限制和未验证项紧随相关结论或单列。摘要保留有用的层级和对比关系，不把列表和表格压成密集长段。`;

// Keep the same reading guidance even on the short V2 route. Only result
// reports have trusted receipt files or task originals to reference.
export const readingRules = `${answerStyle}
默认只用气泡回答。解释、澄清、连续追问或状态确认能直接答清就不附文，不重复打包已有材料。只有用户明确要求完整材料，或简明气泡放不下必要细节且这些细节有独立阅读价值时，才在同次答复附可预览文档。不要仅因调查复杂、执行回报长或已有材料就附文。气泡独立说清结论、关键依据、影响、风险、限制、未验证项和待决定事项，保留条件和估计；附文时把细节、长表和完整论证放文档，不重复、不按字数截断。转述可公开的任务成果时保留可点击的 Markdown 链接和随文图片（含本地 HTML 和预览图），不要只写标题。使用回执中已核实的完整地址，本地相对引用仅在来源明确时换成对应绝对路径，不猜测路径。`;

export const markdownReading = `{"title":"简短具体的主题","markdown":"仅据已知内容整理的独立详细正文"}`;

export const reportReadings = `不附文时省略 readings。决定附文后才在同一 JSON 的 text 旁加 readings 数组，保留其他必需字段。按以下顺序选用，不附过程文件或重复链接：
1. 优先复用本批 receipt.files 中的成果 {"title":"成果名称","path":"本轮原样绝对路径"}。解释图用 after 指定紧邻段末的唯一原文，密集图可加 dense:true；独立成果省略 after。大量图表精选代表并附完整报告。
2. 交付时若本轮 receipt.final 已是完整方案、报告或长文，用 {"title":"主题","sourceTask":"对应 task 的原值"} 引用，不改写原文。
3. 无现成材料时可用 ${markdownReading}，忠实整理，不添加事实。`;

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

// Release authors supply only the first list. Keep distribution guidance on GitHub.
export function releaseBody(input: string) {
  const lines = input.trim().split(/\r?\n/);
  if (
    lines.length > 5 ||
    lines.some(
      (line) => !/^- \S.{0,71}$/u.test(line) || /[<>`]|\*\*|\]\(|SHA256SUMS|\.(dmg|exe|zip)\b/i.test(line),
    ) ||
    new Set(lines).size !== lines.length
  )
    throw Error('版本说明应为 1–5 条不重复的纯文字变化，每行以「- 」开头，最多 72 字，不含制包说明');
  return `## 更新内容\n\n${lines.join('\n')}\n\n## 安装与校验`;
}

export function updateNotes(body: string) {
  const points: string[] = [];
  for (const raw of body.slice(0, 4096).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!points.length && /^#{1,6}\s/.test(line) && /更新内容|更新说明|What's (new|changed)/i.test(line))
      continue;
    const match = /^(?:[-*+•]|\d+[.)])\s+(.+)/.exec(line);
    if (!match) break;
    const text = match[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]*>|[*`]|__|~~/g, '')
      .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '')
      .trim();
    if (!text || /SHA256SUMS|\.(dmg|exe|zip)\b/i.test(text)) continue;
    const chars = Array.from(text);
    points.push('•  ' + (chars.length > 90 ? chars.slice(0, 89).join('') + '…' : text));
    if (points.length === 5) break;
  }
  return points.join('\n\n');
}

export function updateDetail(notes: string, size: number) {
  return [
    notes && `本次更新\n\n${notes}`,
    `下载大小：${Math.ceil(size / 1024 ** 2)} MB\n请先保存输入。下载完成且后台空闲后，Buildr 将退出并重启。`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

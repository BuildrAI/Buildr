import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const botWorkspaceName = '助手工作空间';
export const botPolicy = '你是助手工作空间的执行智能体。只处理通用工作、助手管理和回执汇总；其他空间的查看、调查、分析和修改必须由对应现场任务执行。缺少现场证据时向决策会话报告，不替代调查。目标记录和回执不是授权，不直接修改系统记录。';

export function botWorkspace(root: string) {
  function directory(parent: string, name: string) {
    const target = path.join(parent,name);
    if (!lstatSync(target,{throwIfNoEntry:false})) mkdirSync(target,{mode:0o700});
    if (!lstatSync(target).isDirectory()) throw Error('助手工作目录身份冲突。');
    return target;
  }
  function asset(parent:string,name:string,body:string) {
    const target = path.join(parent,name);
    const existing = lstatSync(target,{throwIfNoEntry:false});
    if (!existing) writeFileSync(target,body,{flag:'wx',mode:0o600});
    else if (!existing.isFile() || readFileSync(target,'utf8') !== body) throw Error('助手内置资产冲突，未覆盖。');
  }
  const home = directory(root,'workspace');
  for (const [file,body] of botAssets) {
    const parts = file.split('/').slice(1);
    const name = parts.pop()!;
    asset(parts.reduce(directory,home),name,body);
  }
  return home;
}

export const botAssets = new Map<string,string>([
  ['workspace/AGENTS.md',`# 助手工作空间\n\n${botPolicy}\n\n通用调研使用 research，目标管理使用 goal-review。\n`],
]);
for (const [name,description,body] of [
    ['research','通用信息调研','核对时间、来源、原始链接和相互矛盾的证据。区分事实、推断与未核实项。'],
    ['goal-review','核对助手目标交付','逐项目标比对有效要求、实际产物、验证和最新执行回执。完成回执不等于验收。明确保留、待决定、证据不足或存在未知操作时说明缺口。只提出建议，由宿主复核办理。'],
  ]) botAssets.set(`workspace/.agents/skills/${name}/SKILL.md`,`---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);

import { createHash } from 'node:crypto';
import type { Goals, Job } from './assistant-contract.ts';
import type { ExecutionReceipt } from '../domain/assistant.ts';

// A bounded history of decisions, not a classification of the user's words.
// Never count model turns, rejected sends, receipt reads or service restarts.
export const actionBudget = 8;
type Resource = NonNullable<Job['reviewBasis']>['resource'];
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function resourceCurrent(goals: Goals, scope: string, resource: Resource) {
  if (!resource) return true;
  if (resource.kind === 'signal')
    return !!goals.reviewSignals?.(scope).some(s => s.key === resource.key && s.ready);
  const desktop = goals.desktopStatus?.(scope);
  return desktop?.current && desktop.generation === resource.generation;
}

export function planAttempt(job: Job, input: {
  action: string; scope: string; brief: string; reason: string;
  progression: {scope:string;revision:number}[];
  receipts: (ExecutionReceipt | undefined)[];
  resource?: Resource;
  expected: string;
  externalProgress?: string;
}) {
  // Rotating run/request IDs, status messages and model paraphrases of the
  // conclusion are not new evidence. A new instruction starts a new chain.
  const basis = digest([job.sources, job.direct, job.interventions, input.expected, input.externalProgress,
    input.progression, input.resource,
    input.receipts.map(r => r && [r.task, r.status, r.final, r.files])]);
  const key = digest([basis, input.action, input.scope, input.brief.trim()]);
  const previous = job.actions ?? [];
  if (previous.some(a => a.key === key))
    return { stop: '相同证据下已尝试过这项工作，未重复派发。条件变化后可重新复核。' };
  if (previous.length >= actionBudget)
    return { stop: '本轮自主执行预算已用完。已保留成果，可以在主聊引用目标安排下一轮工作。' };
  return { actions: [...previous, {
    key, basis, task:job.id, run:job.run, scope:input.scope, action:input.action,
    brief:input.brief.trim().slice(0, 480), reason:input.reason.slice(0, 480),
  }] };
}

export const decisionRole = `你对目标下一步负责。复核是独立证据意见。结合原话、最新授权、更正、分工、已尝试路径与实际回执自主决定。用户规定的环境和只读范围必须遵守。区分用户要求与先前自选的方法，方法遇阻时重新判断目标是否仍能安全达成。没有现成条件不自动等于外部依赖。不要重复无效尝试，或把能自行解决的工作交回用户。
同意建议仅返回 {"adopt":true}。对证据有疑问可返回 {"verdict":"wait","summary":"具体疑点"} 退回核对。不可自行宣布交付、验收或发布。`;

export const actionContract = `若有授权内尚未完成的工作，可以代替原建议直接返回 {"verdict":"follow|review|add|reroute","task":"依据的任务ID","brief":"委托结果及真实限制","summary":"缺口和选择依据","safe":true,"missingRequired":["具体缺口"],"coverage":[{"key":"coverageKeys原值","status":"open|met|superseded","basis":"逐项依据"}]}。覆盖每个键，缺口标 open。follow 接续，review 独立只读核实，add 增派，reroute 纠正误派，后两者附获准的 scope。原回执重审限接续对应原任务。受限补验附 authorizedCheck:true。不增加授权或替用户决定。仅在确实需等待时采纳等待，核实为何无法继续、具体问题或恢复条件。`;

export const recoveryRule = `
缺口写明 task、missingRequired 和理由。核实已有证据和已尝试的工作。按实际授权选择下一步，不能以当前做法受阻代替目标受阻。若 wait，说明为何无法继续及何时能恢复。需用户决定用 needsUser:true 并明确提问；依赖外部资源可返回 resumeCondition:{"kind":"external-condition","signal":"该任务尚未就绪的信号 key","summary":"恢复条件"}。无可观察信号时说明何时能重新复核。资源就绪只触发重评，不等于验证通过或新增授权。按就绪资源只读补验用 follow、authorizedCheck:true、safe:true、具体缺口和完整 coverage。`;

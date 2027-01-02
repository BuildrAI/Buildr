import { loadAssistantRule } from './assistant-rules.ts';
import type { Answer } from '../domain/assistant-answer.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import {
  RELEASE_NOTICE_MAX_ATTEMPTS,
  type ReleaseNoticeClaim,
  type ReleaseNoticeInclusion,
  type ReleaseNoticeOutcome,
} from '../persistence/release-notice-batch.ts';
import { choice, generate, type AssistantPort, type Goals } from './assistant-contract.ts';

export function releaseInclusionLabel(inclusion?: ReleaseNoticeInclusion): string | undefined {
  if (inclusion === 'excluded') return '未纳入本次版本';
  if (inclusion === 'partial') return '部分纳入本次版本';
  if (inclusion === 'included') return '已纳入但无法完成最终核对';
  if (inclusion === 'unknown') return '尚不能确认是否纳入';
  return undefined;
}

function humanInput(outcome:ReleaseNoticeOutcome | 'complete' | 'keep' | 'gap' | 'retry' | 'acceptance' | 'decision') {
  if (outcome==='decision') return '可在主聊直接回复决定。';
  if (outcome==='acceptance') return '可在右侧「目标」面板确认验收，或在主聊回复验收意见。';
  return '';
}

export function formatImmediateReleaseNotice(input: {
  title: string;
  tag: string;
  outcome: 'gap' | 'retry' | 'complete' | 'acceptance' | 'decision';
  summary: string;
  inclusion?: ReleaseNoticeInclusion;
  manual: boolean;
}): { text: string; informational: boolean } {
  const { title, tag, outcome, summary, inclusion, manual } = input;
  const advice = humanInput(outcome);
  if (outcome === 'decision') {
    const scopeText = inclusion ? `（${releaseInclusionLabel(inclusion)}）` : '';
    return {
      text: `需要你决定：「${title}」${tag}${scopeText}。卡点：${summary}。处理建议：${advice}`,
      informational: false,
    };
  }
  if (outcome === 'acceptance') {
    return {
      text: `需要你验收：「${title}」${tag}。${summary}。处理建议：${advice}`,
      informational: false,
    };
  }
  if (manual && outcome === 'complete') {
    return {
      text: `无需你处理。「${title}」${tag}已完成：${summary}`,
      informational: true,
    };
  }
  const status = manual
    ? '交付核查尚未完成最终确认'
    : (releaseInclusionLabel(inclusion) ?? '仍待交付');
  return {
    text: `无需你处理。「${title}」${tag}${status}。卡点：${summary}。仍待交付。`,
    informational: true,
  };
}

function isActionRequired(entry: { actionRequired?: boolean; outcome: ReleaseNoticeOutcome }): boolean {
  return entry.actionRequired ?? (entry.outcome === 'decision' || entry.outcome === 'acceptance');
}

function isAlreadyNotified(entry: { immediateNotified: boolean; sessionOutcome?: 'pending' | 'archived' | 'issue' }): boolean {
  return entry.immediateNotified && entry.sessionOutcome !== 'issue';
}

export function releaseSummaryPayload(claim: ReleaseNoticeClaim) {
  const pendingDeliveryGoals = claim.entries.filter((entry) => entry.delivery === 'ready').map((entry) => entry.title);
  const actionRequiredGoals = claim.entries.filter(isActionRequired).map((entry) => entry.title);
  const alreadyNotifiedTitles = claim.entries.filter(isAlreadyNotified).map((entry) => entry.title);
  const newActionRequired = claim.entries.some((entry) => isActionRequired(entry) && !isAlreadyNotified(entry));
  return {
    source: 'release_summary',
    release: {
      tag: claim.publication.tag,
      version: claim.publication.version,
      method: claim.publication.method,
      publishedAt: claim.publication.publishedAt,
      platforms: claim.publication.platforms,
    },
    timedOut: claim.timedOut,
    actionRequired: actionRequiredGoals.length > 0,
    actionRequiredGoals: actionRequiredGoals.length ? actionRequiredGoals : undefined,
    newActionRequired,
    alreadyReportedTitles: claim.alreadyReportedTitles.length ? claim.alreadyReportedTitles : undefined,
    alreadyNotifiedTitles: alreadyNotifiedTitles.length ? alreadyNotifiedTitles : undefined,
    pendingDeliveryGoals: pendingDeliveryGoals.length ? pendingDeliveryGoals : undefined,
    entries: claim.entries.map((entry) => {
      const notified = isAlreadyNotified(entry);
      return {
        title: entry.title,
        outcome: entry.outcome,
        goalStatus: entry.goalStatus,
        delivery: entry.delivery,
        attention: entry.attention,
        inclusion: entry.inclusion,
        inclusionMissing: !notified && entry.inclusionMissing?.length ? entry.inclusionMissing : undefined,
        actionRequired: isActionRequired(entry) || undefined,
        summary: notified ? undefined : entry.summary,
        gap: notified ? undefined : entry.gap,
        immediateNotified: entry.immediateNotified || undefined,
        sessionOutcome: entry.sessionOutcome,
        sessionIssue: entry.sessionIssue,
      };
    }),
    pendingGoals: claim.pendingGoals.length ? claim.pendingGoals.map((item) => item.title) : undefined,
  };
}

export function parseReleaseSummary(raw: string): string | undefined {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  if (!cleaned) return;
  try {
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    if (typeof parsed?.text === 'string' && parsed.text.trim() && Object.keys(parsed).every((k) => k === 'text')) {
      return parsed.text.trim().slice(0, 8000);
    }
    return;
  } catch {
    return;
  }
}

export function formatReleaseFallback(claim: ReleaseNoticeClaim): string {
  const hasNewAction = claim.entries.some((entry) => isActionRequired(entry) && !isAlreadyNotified(entry));
  const hasPriorAction = claim.entries.some((entry) => isActionRequired(entry) && isAlreadyNotified(entry));
  const parts: string[] = [];
  for (const entry of claim.entries) {
    if (isAlreadyNotified(entry)) {
      const shortStatus =
        entry.attention === 'acceptance'
          ? '待验收'
          : entry.attention === 'decision'
            ? '待决定'
            : entry.goalStatus === 'completed'
              ? '已完成'
              : '仍待交付';
      parts.push(`「${entry.title}」${shortStatus}（已即时提醒，不重复展开）`);
      continue;
    }
    const inclusionText = entry.goalStatus === 'completed' ? undefined : releaseInclusionLabel(entry.inclusion);
    const status =
      entry.goalStatus === 'completed'
        ? entry.delivery === 'keep'
          ? '已完成（保留目标）'
          : '已完成'
        : entry.attention === 'acceptance'
          ? '待验收'
          : entry.attention === 'decision'
            ? `待决定${inclusionText ? `（${inclusionText}）` : ''}`
            : `仍待交付${inclusionText ? `（${inclusionText}）` : ''}`;
    const detail = entry.gap || entry.summary;
    const advice = entry.goalStatus === 'completed' ? '' : humanInput(entry.outcome);
    const session = entry.sessionIssue ? `；后续会话归档未完成：${entry.sessionIssue}` : '';
    parts.push(`「${entry.title}」${status}${detail ? `：${detail}` : ''}${advice ? `；建议：${advice}` : ''}${session}`);
  }
  if (claim.pendingGoals.length) {
    parts.push(`仍在核查：${claim.pendingGoals.map((g) => `「${g.title}」`).join('、')}（无需你处理，完成后将更新）`);
  }
  const lead = hasNewAction
    ? '需要你处理部分新增事项。'
    : hasPriorAction
      ? '本条仅补充尚未播报的进度，无需你额外操作（上方已即时提醒的事项不再重复展开）。'
      : '无需你处理。';
  return `${lead}发版 ${claim.publication.tag} 核查汇总：${parts.join('；')}。`;
}

export async function flushReleaseNotices(
  store: AssistantStore,
  goals: Goals,
  port: AssistantPort,
  now = Date.now(),
): Promise<number> {
  if (port.draining?.() || port.lifetime?.aborted) return 0;
  let flushed = 0;
  const isGoalActiveReady = (goalId: string, scope: string, publicationIdentity: string) => {
    try {
      const goal = goals.read(goalId);
      const alreadyChecked =
        goal.deliveryPlan?.checked === publicationIdentity ||
        goal.deliveryFact?.publication?.identity === publicationIdentity;
      const inclusion = goals.deliveryEvidence.classifyGoalPublication?.(goal, scope, publicationIdentity);
      return (
        goal.status === 'active' &&
        goal.delivery === 'ready' &&
        !goal.attention &&
        !!goal.workspaceIds?.includes(scope) &&
        !alreadyChecked &&
        (inclusion === undefined || inclusion === 'included')
      );
    } catch {
      return false;
    }
  };
  const getGoalTitle = (goalId: string) => {
    try {
      return goals.read(goalId).title;
    } catch {
      return goalId;
    }
  };

  const visited = new Set<string>();
  for (;;) {
    if (port.draining?.() || port.lifetime?.aborted) break;
    const claim = store.claimReleaseNotice(now, isGoalActiveReady, getGoalTitle);
    if (!claim) break;
    if (visited.has(claim.batchKey)) {
      store.failReleaseNotice(claim.batchKey, claim.claimId, now, true);
      break;
    }
    visited.add(claim.batchKey);
    let message: Answer | { role: 'notice'; text: string; informational?: boolean } | undefined;
    try {
      const pick = store.currentAssistant(claim.assistant);
      const model = choice((await port.catalog()).models, pick, true);
      const prompt = `${loadAssistantRule('release-summary.md')}\n${JSON.stringify(releaseSummaryPayload(claim))}`;
      const channel = JSON.stringify(['release-notice', claim.batchKey]);
      const response = await generate(port, model, pick, 'answer', prompt, undefined, channel, 'answer', {
        incremental: false,
      });
      if (parseReleaseSummary(response.raw)) {
        message = response.reply();
      }
    } catch {
      if (port.draining?.() || port.lifetime?.aborted) {
        store.failReleaseNotice(claim.batchKey, claim.claimId, now, true);
        break;
      }
    }
    if (!message) {
      if (claim.attempts + 1 >= RELEASE_NOTICE_MAX_ATTEMPTS) {
        message = {
          role: 'notice',
          text: formatReleaseFallback(claim),
          informational: !claim.entries.some((entry) => isActionRequired(entry) && !isAlreadyNotified(entry)),
        };
      } else {
        store.failReleaseNotice(claim.batchKey, claim.claimId, now, false);
        continue;
      }
    }
    if (store.commitReleaseNotice(claim, message, isGoalActiveReady)) flushed += 1;
  }
  return flushed;
}

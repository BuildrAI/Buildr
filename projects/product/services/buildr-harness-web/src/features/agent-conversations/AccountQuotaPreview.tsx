import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Empty, Popover, Spin } from 'antd';
import { DashboardOutlined, ExportOutlined } from '@ant-design/icons';
import { useAgentConversations } from './AgentConversationsContext.tsx';
import {
  accountBillingLink,
  accountQuotaView,
  accountQuotaWarning,
  accountSourceName,
  compareSourceNames,
  formatQuotaPercent,
  groupQuotaWindows,
  magpieQuotaOverviewGroups,
  quotaOverviewAccounts,
  quotaOverviewSections,
  quotaResetCountdown,
  type GatewayQuotaSnapshot,
  type MagpieQuotaOverviewGroup,
} from './account-quota-view.ts';
import { useGoogleAccountRefresh } from './useGoogleAccountRefresh.ts';
import type { ModelAccount } from './types.ts';
import './account-quota-preview.css';

type Props = { showLabel?: boolean };
type MagpieQuotaState = { revision: string; status: 'loading' | 'ready' | 'failed'; snapshot?: GatewayQuotaSnapshot };
type OverviewEntry =
  | { kind: 'standard'; key: string; sortName: string; subSort: string; account: ModelAccount }
  | { kind: 'magpie-group'; key: string; sortName: string; subSort: string; account: ModelAccount; group: MagpieQuotaOverviewGroup; snapshot: GatewayQuotaSnapshot; staleError: boolean }
  | { kind: 'magpie-fallback'; key: string; sortName: string; subSort: string; account: ModelAccount; status: 'loading' | 'empty' | 'failed' };

export function AccountQuotaHeader({ account, summary }: { account: ModelAccount; summary?: string }) {
  const billing = account.provider === 'openai' ? accountBillingLink(account) : undefined;
  return <>
    <header>
      <strong>{accountSourceName(account)}</strong>
      {billing ? <a className="ac-account-quota-billing" href={billing.url} data-harness-web-link target="_blank" rel="noopener noreferrer">
        {billing.label}<ExportOutlined aria-hidden="true"/>
      </a> : summary && <span className="ac-account-quota-meta">{summary}</span>}
    </header>
    {billing && account.quota?.available && summary && <div className="ac-account-quota-meta">{summary}</div>}
  </>;
}

function QuotaRow({ label, value, resetsAt, credits }: { label: string; value: string; resetsAt?: string; credits?: string }) {
  const reset = quotaResetCountdown(resetsAt);
  return <div className="ac-account-quota-row">
    <span className="ac-account-quota-label">{label}
      {reset && resetsAt && <small title={new Date(resetsAt).toLocaleString()}>{reset}</small>}
    </span>
    <span className="ac-account-quota-value">{value}{credits && <small> · {credits}</small>}</span>
  </div>;
}

/** Fit whole providers into the fewest readable columns, including after a refresh. */
function QuotaOverview({ children }: { children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = list.current!;
    const viewport = body.parentElement!;
    const fit = () => {
      const limit = Math.max(1, Math.floor((document.documentElement.clientWidth - 16) / 360));
      for (let count = 1; count <= limit; count++) {
        body.style.setProperty('--quota-columns', String(count));
        if (viewport.scrollHeight <= viewport.clientHeight) break;
      }
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [children]);
  return <div className="ac-account-quota-overview" data-testid="account-quota-overview">
    <div className="ac-account-quota-list" ref={list}>{children}</div>
  </div>;
}

/** Shows the cached overview first, with a bounded Google-only refresh while visible. */
export function AccountQuotaPreview({ showLabel = false }: Props) {
  const { api, settings } = useAgentConversations();
  const [open, setOpen] = useState(false), [accounts, setAccounts] = useState<ModelAccount[]>([]);
  const [magpieQuotas, setMagpieQuotas] = useState<Record<string, MagpieQuotaState>>({});
  const [loaded, setLoaded] = useState(false), [error, setError] = useState('');
  const previewOpen = open && !settings;
  useEffect(() => {
    if (!open) return;
    if (settings) { setOpen(false); return; }
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [open, settings]);
  const refreshSnapshot = useRef<() => Promise<void>>(async () => {});
  const [googleRefreshFailed, setGoogleRefreshFailed] = useState(false);
  useGoogleAccountRefresh(previewOpen, api, () => { setGoogleRefreshFailed(false); void refreshSnapshot.current(); }, () => setGoogleRefreshFailed(true));
  useEffect(() => {
    if (!previewOpen) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const result = await api.modelAccounts(controller.signal);
        if (controller.signal.aborted) return;
        setAccounts(result.accounts);
        setError('');
        setLoaded(true);
        const magpieAccounts = quotaOverviewAccounts(result.accounts).filter(
          account => account.provider === 'magpie' && account.enabled && account.sourceEnabled !== false,
        );
        const activeIds = new Set(magpieAccounts.map(account => account.id));
        setMagpieQuotas(current => {
          const next: Record<string, MagpieQuotaState> = {};
          for (const [id, state] of Object.entries(current)) {
            if (activeIds.has(id)) next[id] = state;
          }
          for (const account of magpieAccounts) {
            if (!next[account.id]) next[account.id] = { revision: account.revision, status: 'loading' };
          }
          return next;
        });
        if (magpieAccounts.length && typeof api.modelGatewayQuota === 'function') {
          const reads = await Promise.allSettled(
            magpieAccounts.map(async account => ({
              id: account.id,
              revision: account.revision,
              snapshot: await api.modelGatewayQuota(account.id, account.revision, controller.signal),
            })),
          );
          if (!controller.signal.aborted) {
            setMagpieQuotas(current => {
              const next = { ...current };
              for (const [index, outcome] of reads.entries()) {
                const target = magpieAccounts[index]!;
                if (outcome.status === 'fulfilled') {
                  next[target.id] = { revision: outcome.value.revision, status: 'ready', snapshot: outcome.value.snapshot };
                } else {
                  const prior = next[target.id];
                  next[target.id] = { revision: target.revision, status: 'failed', ...(prior?.snapshot ? { snapshot: prior.snapshot } : {}) };
                }
              }
              return next;
            });
          }
        }
      } catch {
        if (!controller.signal.aborted) setError('更新失败，已保留上次额度');
      } finally { pending = false; if (!controller.signal.aborted) setLoaded(true); }
    };
    refreshSnapshot.current = refresh;
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [api, previewOpen]);

  const visible = quotaOverviewAccounts(accounts);
  const overviewEntries: OverviewEntry[] = [];
  for (const account of visible) {
    if (account.provider === 'magpie') {
      const state = magpieQuotas[account.id];
      if (state?.snapshot && state.snapshot.accounts.length > 0) {
        for (const group of magpieQuotaOverviewGroups(state.snapshot)) {
          overviewEntries.push({
            kind: 'magpie-group',
            key: `${account.id}::${group.provider}`,
            sortName: group.label,
            subSort: group.provider,
            account,
            group,
            snapshot: state.snapshot,
            staleError: state.status === 'failed',
          });
        }
      } else {
        const initialLoading = !state && account.enabled && account.sourceEnabled !== false && typeof api.modelGatewayQuota === 'function';
        const status = state?.status === 'loading' || initialLoading ? 'loading' : state?.status === 'ready' ? 'empty' : 'failed';
        overviewEntries.push({
          kind: 'magpie-fallback',
          key: account.id,
          sortName: accountSourceName(account),
          subSort: account.accountLabel || account.label,
          account,
          status,
        });
      }
      continue;
    }
    overviewEntries.push({
      kind: 'standard',
      key: account.id,
      sortName: accountSourceName(account),
      subSort: account.accountLabel || account.label,
      account,
    });
  }
  overviewEntries.sort((left, right) =>
    compareSourceNames(left.sortName, right.sortName)
    || compareSourceNames(left.subSort, right.subSort)
    || left.key.localeCompare(right.key),
  );

  const { standard, magpie } = quotaOverviewSections(overviewEntries);
  const renderEntry = (item: OverviewEntry) => {
    if (item.kind === 'magpie-group') {
      const { account, group, snapshot, staleError } = item;
      const single = group.accounts.length === 1;
      const singleAccount = single ? group.accounts[0]! : undefined;
      const singlePlan = singleAccount?.plan;
      const observed = singleAccount?.observedAt ?? snapshot.readAt;
      const observedText = observed ? new Date(observed).toLocaleString() : '尚未读取';
      return <section key={item.key} data-account-id={account.id} data-magpie-provider={group.provider} title={`额度最近更新：${observedText}`}>
        <header>
          <strong>{group.provider === 'magpie' && group.label === 'Magpie' ? '网关额度' : group.label}</strong>
          {singlePlan && <small className="ac-account-quota-meta" title={singlePlan}>{singlePlan}</small>}
        </header>
        {group.accounts.map((acc, index) => <div className="ac-account-quota-rows" key={index}>
          {!single && <strong className="ac-account-quota-group">{[`账号 ${index + 1}`, acc.plan].filter(Boolean).join(' · ')}</strong>}
          {acc.balance && <QuotaRow label="余额" value={acc.balance}/>}
          {acc.windows.map((window, windowIndex) => <QuotaRow key={windowIndex} label={window.label} resetsAt={window.resetsAt}
            value={window.remainingPercent === undefined ? '剩余未知' : `剩余 ${formatQuotaPercent(window.remainingPercent)}%`}/>)}
          {!acc.balance && !acc.windows.length && <QuotaRow label="暂无额度记录" value="未知"/>}
          {acc.unavailable && <small className="ac-account-quota-warning">上游读取未完成，所列值仅供参考</small>}
        </div>)}
        {staleError && <small className="ac-account-quota-warning">本次额度未能更新，显示上次观察</small>}
      </section>;
    }
    if (item.kind === 'magpie-fallback') {
      const text = item.status === 'loading' ? '正在读取额度…' : item.status === 'empty' ? '尚无额度记录' : '额度暂不可读取';
      return <section key={item.key} data-account-id={item.account.id}>
        <header><strong>{item.sortName === 'Magpie' ? '网关额度' : item.sortName}</strong>
          <span className="ac-account-quota-meta">{text}</span>
        </header>
      </section>;
    }
    const account = item.account;
    const view = accountQuotaView(account, Date.now(), true), warning = accountQuotaWarning(account);
    const summary = view.lines[0]?.kind === 'summary' ? view.lines[0].text : undefined;
    return <section key={account.id} data-account-id={account.id} title={`额度最近更新：${view.observedLabel}`}>
      <AccountQuotaHeader account={account} summary={summary}/>
      {!summary && groupQuotaWindows(view.lines).map(([title, lines]) => <div className="ac-account-quota-rows" key={title ?? 'windows'}>
        {title && <strong className="ac-account-quota-group">{title}</strong>}
        {lines.map((line, index) => <QuotaRow key={index} label={line.label ?? ''} resetsAt={line.resetsAt} credits={line.credits}
          value={line.percent === undefined ? line.text : `剩余 ${formatQuotaPercent(line.percent)}%`}/>)}
      </div>)}
      {warning && <small className="ac-account-quota-warning" title={account.quota?.diagnostic}>{warning}</small>}
    </section>;
  };

  const content = <QuotaOverview>
    {error && <Alert type="warning" showIcon message={error}/>}
    {googleRefreshFailed && <Alert type="warning" showIcon message="Google AI 刷新未完成，保留上次额度"/>}
    {!loaded && !error ? <Spin size="small"/> : !overviewEntries.length && !error ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚无已接入的供应商"/> : null}
    {standard.map(renderEntry)}
    {magpie.length > 0 && <div className="ac-account-quota-magpie" role="group" aria-label="Magpie">
      <strong className="ac-account-quota-magpie-title">Magpie</strong>
      {magpie.map(renderEntry)}
    </div>}
  </QuotaOverview>;
  return <Popover title="供应商额度" content={content} arrow={false} classNames={{ root: 'ac-quota-popover' }}
    placement="top" destroyOnHidden trigger="click" open={previewOpen} onOpenChange={next => setOpen(next && !settings)}>
    <button type="button" className="ac-quota-entry" aria-label="供应商额度" aria-expanded={previewOpen}>
      <DashboardOutlined aria-hidden="true"/>{showLabel && '额度'}
    </button>
  </Popover>;
}

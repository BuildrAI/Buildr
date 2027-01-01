import { moveBot, orderedBots, readOrder } from './bot-order';
import { DeleteAssistant } from './DeleteAssistant';
import { reconcileRetirement, type Retirement } from './retirement';
import type { DiscussionEntry } from './DiscussionDialog';
import { DiscussionLabel } from './DiscussionLabel';
import { assistantInitial, byHandoff, type DiscussionRow, sidebarDisclosure } from './assistant-view-state';
import { advance, type Progress } from './bot-unread';
import { useCallback, createContext, useContext, useId, useMemo, useEffect, useRef, useState, type ReactNode } from 'react';
import { App, Button, Input, Modal } from 'antd';
import { RightOutlined, RobotOutlined, PlusOutlined, ExclamationCircleOutlined } from '@ant-design/icons';
import './bot-list.css';
import { api } from '../../../api';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import { normalizeWorkbenchWorkspaceFilter } from '../development-workbench-workspace-filter';
import { assistantClient, type Job, problem } from './api';
import { assistantScope, instancesPath, validInstance } from './instance';

type Discussions = Record<string, DiscussionRow[]>;
type Directory = {
  disclosure: (section: string) => {expanded: boolean; toggle(): void};
  discussions: Discussions;
  setDiscussions: (entries: Discussions) => void;
  reading: string;
  setReading: (key: string) => void;
  dots: Map<string, Progress>;
  observe: (id: string, alert: number, read?: number) => void;
  order: string[];
  reorder(ids: string[]): void;
  ids: string[];
  setIds: (ids: string[]) => void;
  blocked: boolean;
  setBlocked: (value: boolean) => void;
};
const DirectoryContext = createContext<Directory | null>(null);
type Context = ReturnType<typeof assistantClient> & {
  retire(item:Retirement,announce?:boolean):void;
  goalWorkspace: string;
  selectGoalWorkspace(workspace: string): void;
  select(id: string, task?: string, entry?: DiscussionEntry): void;
  switching: boolean;
  target?: string;
  dialog?: DiscussionEntry;
  setDialog(entry?: DiscussionEntry): void;
};
const BotContext = createContext<Context | null>(null);
export function useBot() {
  const value = useContext(BotContext);
  if (!value) throw Error('没有绑定助手。');
  return value;
}
function profile() {
  return typeof document === 'undefined'
    ? 'local'
    : document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content') || 'local';
}
export function BotProvider({ children }: { children: ReactNode }) {
  // Keep the list filter above the assistant-keyed subtree, even without browser storage.
  const goalWorkspaceKey = 'buildr.assistant.goal-workspace:' + profile();
  const [goalWorkspace, setGoalWorkspace] = useState(() =>
    normalizeWorkbenchWorkspaceFilter(readOptionalPreference(goalWorkspaceKey)));
  const [dialog, setDialog] = useState<DiscussionEntry>();
  const [discussions, setDiscussions] = useState<Discussions>({});
  const [choices, remember] = useState(() => new Map<string, boolean>());
  function disclosure(section: string) {
    return sidebarDisclosure(profile(), section, choices, remember);
  }
  const orderKey = 'buildr.assistant.order:' + profile();
  const [order, setOrder] = useState(() => readOrder(readOptionalPreference(orderKey)));
  function reorder(next: string[]) {
    setOrder(next);
    writeOptionalPreference(orderKey, JSON.stringify(next));
  }
  const [ids, setIds] = useState<string[]>([]);
  const [blocked, setBlocked] = useState(false);
  const [reading, setReading] = useState('');
  const [dots, setDots] = useState(new Map<string, Progress>());
  const observe = useCallback((id: string, alert: number, read?: number) => {
    if (!validInstance(id) || !Number.isSafeInteger(alert) || alert < 0) return;
    const storageKey = 'buildr.assistant.dot:' + assistantScope(profile(), id).profile;
    const saved = readOptionalPreference(storageKey, () => sessionStorage);
    const baseline = saved && /^\d+$/.test(saved) ? Number(saved) : undefined;
    const now = Date.now();
    if (baseline === undefined || (read !== undefined && read > baseline))
      writeOptionalPreference(storageKey, String(read ?? alert), () => sessionStorage);
    setDots(current => {
      const old = current.get(id);
      const next = advance(old, alert, read ?? baseline, now);
      if (old && old.seen === next.seen && old.latest === next.latest) return current;
      return new Map(current).set(id, next);
    });
  }, []);
  const key = 'buildr.assistant.selected:' + profile();
  const [current, set] = useState<{id:string; switching:boolean; target?:string}>(() => {
    const id = readOptionalPreference(key, () => sessionStorage);
    return { id: validInstance(id) ? id : '', switching: false };
  });
  const {message} = App.useApp();
  const [retired] = useState(()=>new Map<string,string>());
  const retire = useCallback((item:Retirement,announce=true) => {
    const {id,state} = item;
    if (!validInstance(id) || !['pending','deleted'].includes(state)) return;
    if (retired.get(id)==='deleted' || retired.get(id)===state) return;
    retired.set(id,state);
    setIds(previous=>previous.filter(key=>key!==id));
    setDots(previous=>{const next=new Map(previous);next.delete(id);return next;});
    setReading(previous=>previous===id?'':previous);
    remember(previous=>{const next=new Map(previous);next.delete('bot:'+id);return next;});
    setDiscussions(previous=>{const next={...previous};delete next[id];return next;});
    set(previous=>previous.id===id?{id:'',switching:false}:previous);
    void reconcileRetirement(profile(),item).then(()=>{
      if(announce && state==='deleted') message.info('服务端专属数据已清理。其他客户端重连后清理，尚未确认清除。');
    },error=>{
      retired.delete(id);
      message.warning({key:'bot-cleanup-'+id,content:problem(error)});
    });
  },[message,retired]);
  useEffect(()=>{if(!current.id){setDialog(undefined);setBlocked(false);}},[current.id]);
  // A reconnected tab may never expand its sidebar. Only explicit tombstones,
  // not an empty or partially loaded directory, can authorize local eviction.
  useEffect(()=>{
    const controller = new AbortController();
    const sync = async () => {
      try {
        const result = await api(instancesPath+'?retirements=1',{headers:{'x-buildr-session':''},signal:controller.signal}) as {retirements?:Retirement[]};
        if (!controller.signal.aborted) for (const item of result.retirements ?? []) retire(item,false);
      } catch { /* The next connection or directory observation retries. */ }
    };
    void sync();
    window.addEventListener('online',sync);
    window.addEventListener('focus',sync);
    return ()=>{controller.abort();window.removeEventListener('online',sync);window.removeEventListener('focus',sync);};
  },[retire]);
  // Bind the client and its storage once. An in-flight callback always sees
  // its original owner, even when a different assistant is now selected.
  const context = useMemo(
    () => ({
      ...assistantClient(assistantScope(profile(), current.id)),
      retire,
      switching: current.switching,
      target: current.target,
      select(id: string, target?: string, entry?: DiscussionEntry) {
        if (id === current.id || !validInstance(id) || retired.has(id)) return;
        writeOptionalPreference(key, id, () => sessionStorage);
        setDialog(entry);
        set({ id, switching: true, target });
      },
    }),
    [current, key, retire, retired],
  );
  // Directory activity and shell layout changes don't change the message client.
  const bot = useMemo(() => ({
    ...context, dialog, setDialog, goalWorkspace,
    selectGoalWorkspace(workspace: string) {
      setGoalWorkspace(workspace);
      writeOptionalPreference(goalWorkspaceKey, workspace);
    },
  }), [context, dialog, goalWorkspace, goalWorkspaceKey]);
  return (
    <DirectoryContext.Provider value={{ order, reorder, disclosure, discussions, setDiscussions, ids, setIds, blocked, setBlocked, dots, observe, reading, setReading }}>
      <BotContext.Provider value={bot} key={current.id}>
        {children}
      </BotContext.Provider>
    </DirectoryContext.Provider>
  );
}
export function botLabel(id: string) {
  return (
    readOptionalPreference(assistantScope(profile(), id).prefs + ':name')?.trim() ||
    (id ? '助手 V2 · ' + id.slice(0, 6) : '助手')
  );
}
export function useHistoryDisclosure() {
  return useContext(DirectoryContext)!.disclosure('history');
}
export function useBotSwitchGuard() {
  return useContext(DirectoryContext)!.setBlocked;
}
export function useBotObserver() {
  const { observe, setReading } = useContext(DirectoryContext)!;
  return { observe, setReading };
}
async function readBots(signal?: AbortSignal) {
  const result = (await api(instancesPath + '?alerts=1&discussions=1&retirements=1', {
    headers: { 'x-buildr-session': '' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
  })) as { ids: string[]; retirements?:Retirement[]; discussions?: Discussions; alerts?: Record<string, number> };
  if (!Array.isArray(result.ids) || !result.ids.every(validInstance)) throw Error('助手列表无法核实。');
  return result;
}
export function BotPicker({
  compact = false, grouped, active, selected, currentDiscussions, navigate,
  name,
  waiting,
  open,
}: {
  compact?: boolean;
  grouped: boolean;
  selected?: string;
  currentDiscussions?: (DiscussionRow & {job: Job})[];
  navigate: (task?: string) => void;
  active: boolean;
  name: string;
  waiting: number;
  open: () => void;
}) {
  const bot = useBot();
  const { id, select, retire } = bot;
  const [pending,setPending] = useState<string[]>([]);
  const { order, reorder, disclosure, discussions, setDiscussions, ids, setIds, blocked, dots, observe, reading } = useContext(DirectoryContext)!;
  const rowsId = useId();
  const rowsRef = useRef<HTMLDivElement>(null);
  const group = grouped && !compact ? disclosure('assistants') : undefined;
  const collapsed = group?.expanded === false;
  const { message } = App.useApp();
  const [mounted] = useState(() => Date.now());
  const [draft, edit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const [loaded, setLoaded] = useState(ids.length > 0);
  const [revision, refresh] = useState(0);
  const inFlight = useRef(false);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const retry = () => refresh((n) => n + 1);
    window.addEventListener('focus', retry);
    window.addEventListener('online', retry);
    let timer: number;
    async function poll() {
      try {
        const { ids, alerts, discussions, retirements=[] } = await readBots(controller.signal);
        if (controller.signal.aborted) return;
        setIds(ids);
        setPending(retirements.filter(item=>item.state==='pending').map(item=>item.id));
        for(const item of retirements) retire(item,false);
        if (discussions) setDiscussions(discussions);
        for (const key of ids) {
          const seq = alerts?.[key];
          if (seq !== undefined) observe(key, seq);
        }
        setLoaded(true);
        setFailures(0);
      } catch {
        if (!controller.signal.aborted) setFailures(n => Math.min(3, n + 1));
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(poll, document.hidden ? 30000 : 5000);
      }
    }
    void poll();
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      window.removeEventListener('focus', retry);
      window.removeEventListener('online', retry);
    };
  }, [revision, setIds, observe, setDiscussions, retire]);
  useEffect(() => {
    const row = current.current;
    if (!collapsed && row?.parentElement) {
      const list = row.closest<HTMLElement>('.bot-directory-rows, .bot-shortcuts');
      if (!list) return;
      if (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = row.offsetTop;
    }
  }, [id, active, ids.length, compact, collapsed]);
  function enter(key: string, task?: string) {
    if (blocked && key !== id) return;
    open();
    if (key === id) {
      navigate(task);
    } else select(key, task);
  }
  async function create() {
    const label = draft?.trim();
    if (!label || blocked || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const next = crypto.randomUUID();
    try {
      const reply = (await api(instancesPath, {
        method: 'POST',
        body: JSON.stringify({ id: next }),
        signal: AbortSignal.timeout(10000),
      })) as { id: string };
      if (reply.id !== next) throw Error('创建回执不匹配。');
    } catch (error) {
      if (!(await readBots().then(result => result.ids).catch(() => [] as string[])).includes(next)) {
        message.error('未能确认创建结果，请核对助手列表。' + problem(error));
        refresh((n) => n + 1);
        inFlight.current = false;
        setBusy(false);
        edit(null);
        return;
      }
    }
    writeOptionalPreference(assistantScope(profile(), next).prefs + ':name', label);
    setIds([...new Set([...ids, next])]);
    enter(next);
  }
  const [drag, setDrag] = useState<{source: string; target?: string}>();
  const [overflowEdge, setOverflowEdge] = useState({ top: false, bottom: false });
  const syncOverflow = useCallback(() => {
    const el = rowsRef.current;
    if (!el || collapsed) {
      setOverflowEdge(prev => (prev.top || prev.bottom ? { top: false, bottom: false } : prev));
      return;
    }
    const top = el.scrollTop > 2;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 2;
    setOverflowEdge(prev => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, [collapsed]);
  useEffect(() => {
    if (compact) return;
    const el = rowsRef.current;
    if (!el) return;
    syncOverflow();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncOverflow);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return () => ro.disconnect();
  }, [compact, syncOverflow, ids.length, id]);
  const visible = orderedBots([...ids, id].filter(validInstance), order);
  const canDrag = loaded && !busy && !blocked && visible.length > 1;
  const rows = visible.map(key => ({
    key, title: key === id ? name : botLabel(key),
    since: key === reading ? undefined : dots.get(key)?.since,
  }));
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.title, (counts.get(row.title) ?? 0) + 1);
  if (compact) {
    const seen = new Map<string, number>();
    return <nav className="bot-shortcuts" aria-label="助手列表">
      {rows.map(({key, title, since}) => {
        const letter = assistantInitial(title);
        const ordinal = (seen.get(letter) ?? 0) + 1;
        seen.set(letter, ordinal);
        const label = counts.get(title)! > 1 ? `${title} · ${key.slice(0, 6)}` : title;
        const pending = key === id && waiting > 0;
        return <button key={key} ref={active && key === id ? current : null} type="button" title={label} aria-label={label + (pending ? `，${waiting} 待处理` : since !== undefined ? '，有新消息' : '')}
          aria-pressed={active && key === id} disabled={busy || (blocked && key !== id)} onClick={() => enter(key)}>
          {letter}{ordinal > 1 && <sub>{ordinal}</sub>}
          {(pending || since !== undefined) && <span className="bot-directory-dot" data-pending={pending}/>}
        </button>;
      })}
    </nav>;
  }
  return (
    <nav className="bot-directory" aria-label="助手列表">
      <div className="ac-history-groups-heading">
        {group ? <button type="button" className="bot-directory-disclosure" aria-expanded={group.expanded}
          aria-controls={rowsId} onClick={group.toggle}>
          助手
          {collapsed && (waiting > 0 || rows.some(row => row.since !== undefined)) &&
            <span role="img" className="bot-directory-dot" data-pending={waiting > 0}
              aria-label={waiting > 0 ? `${waiting} 待处理` : '有新消息'} />}
          <RightOutlined aria-hidden="true"/>
        </button> : <strong>助手</strong>}
        {loaded && failures >= 3 && (
          <Button type="text" size="small" className="bot-directory-retry"
            title="助手列表同步失败，点击重试" aria-label="助手列表同步失败，点击重试"
            icon={<ExclamationCircleOutlined />} onClick={() => refresh(n => n + 1)} />
        )}
        <Button
          type="text"
          size="small"
          aria-label="创建 V2 助手"
          title="创建 V2 助手"
          icon={<PlusOutlined />}
          disabled={blocked || busy}
          onClick={() => edit('')}
        />
      </div>
      <div
        ref={rowsRef}
        className="bot-directory-rows"
        id={rowsId}
        inert={collapsed}
        aria-hidden={collapsed}
        data-overflow-top={overflowEdge.top || undefined}
        data-overflow-bottom={overflowEdge.bottom || undefined}
        onScroll={syncOverflow}
      >
        {loaded && !rows.length && <Button type="link" disabled={blocked||busy} onClick={()=>edit('')}>创建助手</Button>}
        {pending.map(id=><DeleteAssistant key={id} id={id} resume name={botLabel(id)} retire={item=>{retire(item);refresh(n=>n+1);}}/>)}
        {rows.map(({ key, title, since }) => {
          const live = key === id ? currentDiscussions : undefined;
          const items: (DiscussionRow & {job?: Job})[] = live ?? [...(discussions[key] ?? [])].sort(byHandoff);
          const {expanded, toggle} = disclosure('bot:' + key);
          const currentTask = active && key === id && expanded ? selected : undefined;
          return <div className="bot-directory-group" key={key}>
          <div className="bot-directory-entry" data-drop={drag?.target === key
            ? visible.indexOf(drag.source) < visible.indexOf(key) ? 'after' : 'before'
            : undefined}>
          <button
            ref={active && key === id ? current : null}
            type="button"
            className="ac-pinned-surface"
            aria-pressed={active && key === id && !currentTask}
            disabled={busy || (blocked && key !== id)}
            title={title}
            draggable={canDrag}
            onDragStart={event => {
              if (!canDrag) return event.preventDefault();
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-buildr-assistant', key);
              setDrag({source: key});
            }}
            onDragOver={event => {
              if (!canDrag || !drag || drag.source === key || !visible.includes(drag.source)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              if (drag.target !== key) setDrag({...drag, target: key});
            }}
            onDragLeave={event => {
              if (drag?.target === key && !event.currentTarget.contains(event.relatedTarget as Node | null))
                setDrag({source: drag.source});
            }}
            onDrop={event => {
              if (!canDrag || !drag || event.dataTransfer.getData('application/x-buildr-assistant') !== drag.source) return;
              event.preventDefault();
              const next = moveBot(visible, drag.source, key);
              if (next !== visible) reorder(next);
              setDrag(undefined);
            }}
            onDragEnd={() => setDrag(undefined)}
            onClick={() => enter(key)}
          >
            <RobotOutlined />
            <span className="bot-directory-name">{title}</span>
            {counts.get(title)! > 1 && <small>{key.slice(0, 6)}</small>}
            <span className="bot-directory-status">
              {key === id && waiting > 0 && <small>{waiting} 待处理</small>}
              {since !== undefined && (
                <span role="img" aria-label="有新消息" className={'bot-directory-dot' +
                  (since >= mounted ? ' is-new' : '')} />
              )}
            </span>
          </button>
          <button type="button" className="bot-directory-toggle"
            title={expanded ? '收起深度讨论' : '展开深度讨论'}
            aria-label={`${title}的深度讨论`} aria-expanded={expanded} onClick={toggle}>
            <RightOutlined rotate={expanded ? 90 : 0}/>
          </button>
          </div>
          {expanded && items.map(item => <div key={item.id} className="bot-directory-discussion-row">
            <button type="button" className="ac-pinned-surface bot-directory-child bot-directory-discussion" title={item.title}
              aria-pressed={currentTask === item.id} disabled={busy || blocked}
              onClick={() => enter(key, item.id)}>
              <DiscussionLabel title={item.title} handedOff={item.handedOff} />
            </button>
          </div>)}
          {expanded && <button type="button" className="ac-pinned-surface bot-directory-child bot-directory-new"
            aria-pressed={currentTask === 'new'} disabled={busy || blocked}
            onClick={() => enter(key, 'new')}>
            <DiscussionLabel />
          </button>}
          </div>;
        })}
      </div>
      {!loaded && failures > 0 && (
        <Button size="small" type="link" onClick={() => refresh((n) => n + 1)}>
          助手列表加载失败，重试
        </Button>
      )}
      <Modal
        title="创建助手"
        centered
        open={draft !== null}
        onCancel={() => {
          if (!busy) edit(null);
        }}
        onOk={create}
        confirmLoading={busy}
        okText="创建"
        cancelText="取消"
        okButtonProps={{ disabled: blocked || !draft?.trim() }}
        destroyOnHidden
      >
        <label htmlFor="new-bot-name">助手名称</label>
        <Input
          id="new-bot-name"
          autoFocus
          maxLength={32}
          value={draft ?? ''}
          disabled={busy}
          placeholder="例如：游戏开发助手"
          onChange={(event) => edit(event.target.value)}
          onPressEnter={(event) => {
            if (!event.nativeEvent.isComposing) void create();
          }}
        />
      </Modal>
    </nav>
  );
}

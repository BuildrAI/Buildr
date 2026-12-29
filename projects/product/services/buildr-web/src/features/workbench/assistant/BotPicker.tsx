import { createContext, useContext, useMemo, useEffect, useRef, useState, type ReactNode } from 'react';
import { App, Button, Input, Modal } from 'antd';
import { RobotOutlined, PlusOutlined } from '@ant-design/icons';
import './bot-list.css';
import { api } from '../../../api';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import { assistantClient, problem } from './api';
import { assistantScope, instancesPath, validInstance } from './instance';

type Directory = {
  ids: string[];
  setIds: (ids: string[]) => void;
  blocked: boolean;
  setBlocked: (value: boolean) => void;
};
const DirectoryContext = createContext<Directory | null>(null);
type Context = ReturnType<typeof assistantClient> & { select: (id: string) => void; switching: boolean };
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
  const [ids, setIds] = useState<string[]>([]);
  const [blocked, setBlocked] = useState(false);
  const key = 'buildr.assistant.selected:' + profile();
  const [current, set] = useState(() => {
    const id = readOptionalPreference(key, () => sessionStorage);
    return { id: validInstance(id) ? id : '', switching: false };
  });
  // Bind the client and its storage once. An in-flight callback always sees
  // its original owner, even when a different assistant is now selected.
  const context = useMemo(
    () => ({
      ...assistantClient(assistantScope(profile(), current.id)),
      switching: current.switching,
      select(id: string) {
        if (id === current.id || (id && !validInstance(id))) return;
        writeOptionalPreference(key, id, () => sessionStorage);
        set({ id, switching: true });
      },
    }),
    [current, key],
  );
  return (
    <DirectoryContext.Provider value={{ ids, setIds, blocked, setBlocked }}>
      <BotContext.Provider value={context} key={current.id}>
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
export function useBotSwitchGuard() {
  return useContext(DirectoryContext)!.setBlocked;
}
async function readBots(signal?: AbortSignal) {
  const result = (await api(instancesPath, {
    headers: { 'x-buildr-session': '' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
  })) as { ids: string[] };
  if (!Array.isArray(result.ids) || !result.ids.every(validInstance)) throw Error('助手列表无法核实。');
  return result.ids;
}
export function BotPicker({
  active,
  name,
  waiting,
  open,
}: {
  active: boolean;
  name: string;
  waiting: number;
  open: () => void;
}) {
  const { id, select } = useBot();
  const { ids, setIds, blocked } = useContext(DirectoryContext)!;
  const { message } = App.useApp();
  const [draft, edit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const [revision, refresh] = useState(0);
  const inFlight = useRef(false);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const retry = () => refresh((n) => n + 1);
    window.addEventListener('focus', retry);
    window.addEventListener('online', retry);
    readBots(controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setIds(rows);
          fail(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => {
      controller.abort();
      window.removeEventListener('focus', retry);
      window.removeEventListener('online', retry);
    };
  }, [revision, setIds]);
  useEffect(() => {
    const row = current.current;
    if (row?.parentElement) {
      const list = row.parentElement;
      if (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = row.offsetTop;
    }
  }, [id, active, ids.length]);
  function enter(key: string) {
    if (blocked && key !== id) return;
    open();
    select(key);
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
      if (!(await readBots().catch(() => [] as string[])).includes(next)) {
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
  const rows = [...new Set(['', ...ids, id])].map((key) => ({ key, title: key === id ? name : botLabel(key) }));
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.title, (counts.get(row.title) ?? 0) + 1);
  return (
    <nav className="bot-directory" aria-label="助手列表">
      <div className="ac-history-groups-heading">
        <strong>助手</strong>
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
      <div className="bot-directory-rows">
        {rows.map(({ key, title }) => (
          <button
            key={key}
            ref={active && key === id ? current : null}
            type="button"
            className="ac-pinned-surface"
            aria-pressed={active && key === id}
            disabled={busy || (blocked && key !== id)}
            title={title}
            onClick={() => enter(key)}
          >
            <RobotOutlined />
            <span className="bot-directory-name">{title}</span>
            {!key ? <small>V1</small> : counts.get(title)! > 1 && <small>{key.slice(0, 6)}</small>}
            {key === id && waiting > 0 && <small>{waiting} 待处理</small>}
          </button>
        ))}
      </div>
      {failed && (
        <Button size="small" type="link" onClick={() => refresh((n) => n + 1)}>
          助手列表未更新，重试
        </Button>
      )}
      <Modal
        title="创建助手"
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

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { App, Button, Dropdown } from 'antd';
import { DownOutlined, PlusOutlined } from '@ant-design/icons';
import { api } from '../../../api';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import { assistantClient, problem } from './api';
import { assistantScope, instancesPath, validInstance } from './instance';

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
    <BotContext.Provider value={context} key={current.id}>
      {children}
    </BotContext.Provider>
  );
}
export function botLabel(id: string) {
  return (
    readOptionalPreference(assistantScope(profile(), id).prefs + ':name')?.trim() ||
    (id ? '助手 V2 · ' + id.slice(0, 6) : '助手')
  );
}
export function BotPicker({ disabled }: { disabled: boolean }) {
  const { id, select } = useBot();
  const { message } = App.useApp();
  const [ids, list] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const read = async () => {
    const result = (await api(instancesPath, {
      headers: { 'x-buildr-session': '' },
      signal: AbortSignal.timeout(10000),
    })) as { ids: string[] };
    if (!Array.isArray(result.ids) || !result.ids.every(validInstance)) throw Error('助手列表无法核实。');
    list(result.ids);
    return result.ids;
  };
  async function create() {
    if (busy) return;
    setBusy(true);
    const next = crypto.randomUUID();
    try {
      const reply = (await api(instancesPath, {
        method: 'POST',
        body: JSON.stringify({ id: next }),
        signal: AbortSignal.timeout(10000),
      })) as { id: string };
      if (reply.id !== next) throw Error('创建回执不匹配。');
      select(next);
    } catch (error) {
      if ((await read().catch(() => [] as string[])).includes(next)) select(next);
      else message.error('未能确认创建结果，请核对助手列表。' + problem(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dropdown
      trigger={['click']}
      disabled={disabled || busy}
      onOpenChange={(open) => {
        if (open) void read().catch((e) => message.error(problem(e)));
      }}
      menu={{
        selectedKeys: [id || 'original'],
        onClick: ({ key }) => (key === 'create' ? void create() : select(key === 'original' ? '' : key)),
        items: [
          { key: 'original', label: botLabel('') + ' · V1' },
          ...ids.map((key) => ({
            key,
            label:
              botLabel(key) +
              (readOptionalPreference(assistantScope(profile(), key).prefs + ':name')?.trim()
                ? ` · ${key.slice(0, 6)}`
                : ''),
          })),
          { type: 'divider' },
          { key: 'create', label: '创建 V2 助手', icon: <PlusOutlined /> },
        ],
      }}
    >
      <Button aria-label="切换助手" title="切换助手" size="small" type="text" loading={busy} icon={<DownOutlined />} />
    </Dropdown>
  );
}

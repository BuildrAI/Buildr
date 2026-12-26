import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Input, Modal, Popconfirm, Select } from 'antd';
import { ArrowUpOutlined, CloseOutlined, PaperClipOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons';
import { EngineeringEvidence } from './EngineeringEvidence';
import {
  HarnessModelPicker,
  readConversationModelPreference,
  reasoningEffortLabel,
  reasoningEffortRank,
  sortReasoningEfforts,
  HarnessRequestCard,
  type HarnessConversationHost,
} from '../../../../../buildr-harness-web/src/conversation';
import { readOptionalPreference, writeOptionalPreference } from '../../../lib/optional-preferences';
import type { useAgentConversations } from '../../harness-ui/AgentConversationsContext';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import { GoalPanel } from './GoalPanel';
import {
  get,
  post,
  phase,
  problem,
  type Binding,
  type Combo,
  type Goal,
  type Job,
  type Message,
  type Model,
  type State,
  type Workspace,
} from './api';
import './assistant.css';

const prefs =
  'buildr.assistant.choices:' +
  (typeof document === 'undefined'
    ? ''
    : document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content'));
type Options = { assistant?: Combo; executor?: Combo };
function readOptions(): Options {
  try {
    const { assistant, executor } = JSON.parse(readOptionalPreference(prefs) || '{}');
    return { assistant, executor };
  } catch {
    return {};
  }
}
function initialOptions(saved: Options, models: Model[]): Options {
  if (saved.assistant) return saved;
  const recent = readConversationModelPreference();
  if (!recent?.modelAccountId || !recent.modelAccountIdentity) return saved;
  const match = models.find(
    (m) =>
      m.chat &&
      m.accountId === recent.modelAccountId &&
      m.identity === recent.modelAccountIdentity &&
      m.modelId === recent.model,
  );
  return match ? { ...saved, assistant: { model: match.id, identity: match.identity } } : saved;
}
function ModelChoice({
  models,
  value,
  select,
  execution = false,
  busy,
}: {
  models: Model[];
  value?: Combo;
  select(v: Combo): void;
  execution?: boolean;
  busy: boolean;
}) {
  const model = models.find((m) => m.id === value?.model && m.identity === value.identity);
  const groups = new Map<
    string,
    { id: string; label: string; options: { label: string; value: string; disabled: boolean; title?: string }[] }
  >();
  for (const m of models) {
    if (execution && !m.executors.length) continue;
    if (!groups.has(m.accountId)) groups.set(m.accountId, { id: m.accountId, label: m.account, options: [] });
    const issue = execution ? undefined : m.issue;
    const capacity = m.window ? ` · ${m.window.toLocaleString()} tokens` : '';
    const description = m.name + (!execution && m.images ? ' · 可看图' : '') + capacity;
    groups.get(m.accountId)!.options.push({
      value: m.id,
      label: (issue ? '不可用 · ' : '') + description,
      disabled: !!issue,
      title: issue || description,
    });
  }
  const options = sortReasoningEfforts(model?.efforts ?? []);
  const ordered = options.length > 1 && options.every((o) => reasoningEffortRank(o.id) !== undefined);
  const effort = value?.effort ?? (execution ? model?.defaultEffort : ordered ? options[0]?.id : undefined);
  const index = options.findIndex((o) => o.id === effort);
  return (
    <>
      <HarnessModelPicker
        resetKey={model?.id || ''}
        selectedKey={model?.id || ''}
        modelLabel={model?.label || (execution ? '选择执行模型' : '选择主聊模型')}
        popupPlacement="bottomLeft"
        id={execution ? 'assistant-executor' : 'assistant-model'}
        defaultLabel="选择账号与模型"
        groups={[...groups.values()]}
        disabled={busy}
        unavailable={busy}
        tierSwitchable={false}
        tierDisabled
        accelerated={false}
        onCycleTier={() => {}}
        reasoning={{
          options,
          index,
          ordered,
          inherited: !value?.effort,
          label: index >= 0 ? reasoningEffortLabel(options[index]!) : '默认',
        }}
        onSelectModel={(id) => {
          const m = models.find((item) => item.id === id);
          if (!m || !(execution ? m.executors.length : m.chat)) return;
          select({ model: id, identity: m.identity, connection: execution ? m.executors[0]?.id : undefined });
        }}
        onSelectEffort={(effort) => {
          if (value && model) select({ ...value, effort });
        }}
      />
      {execution && model && value && (
        <Select
          aria-label="执行方"
          size="small"
          disabled={busy}
          value={value.connection}
          options={model.executors.map((e) => ({ value: e.id, label: e.label }))}
          onChange={(connection) => select({ ...value, connection })}
        />
      )}
    </>
  );
}

function Thumbnail({ file }: { file: File }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img src={src} alt="待发送图片" width={48} height={48} />;
}

function encoded(file: File) {
  if (file.size > 4 * 1024 * 1024) throw Error('附件请控制在 4 MiB 以内。');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('无法读取附件。'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}
const empty: State = { jobs: [], messages: [], earlier: false, pending: 0 };
type HostContext = ReturnType<typeof useAgentConversations>;
export function useAssistantSurface(
  workspaces: Workspace[],
  _current: string | null,
  host: HostContext,
): HarnessConversationHost['workSurface'] {
  const [active, activate] = useState(false),
    [opened, visit] = useState(false),
    [bindings, bind] = useState<Binding[]>([]);
  const [target, thread] = useState<{ workspaceId: string; conversationId: string }>(),
    [width, resize] = useState(46);
  const [state, set] = useState<State>(empty),
    [error, fail] = useState('');
  const visible = active && host.open && host.full;
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++generation.current;
    try {
      if (visible) {
        const next = await get<State>('assistant/state');
        if (generation.current !== seq) return;
        set(next);
        bind(
          next.jobs.flatMap((j) =>
            j.conversation ? [{ scope: j.scope, conversation: j.conversation, waiting: !!j.requests.length }] : [],
          ),
        );
      } else {
        const ids = await get<Binding[]>('assistant/bindings');
        if (generation.current !== seq) return;
        bind(ids);
      }
      fail('');
    } catch (e) {
      if (seq === generation.current) fail(problem(e));
    }
  }, [visible]);
  useEffect(() => {
    let disposed = false,
      timer: number;
    const poll = async () => {
      if (!document.hidden) await refresh();
      if (!disposed) timer = window.setTimeout(poll, visible ? 2000 : 15000);
    };
    void poll();
    return () => {
      disposed = true;
      generation.current++;
      clearTimeout(timer);
    };
  }, [refresh, visible]);
  const waiting = bindings.filter((b) => b.waiting).length;
  function openTask(job?: Job) {
    if (!job?.conversation) {
      thread(undefined);
      return;
    }
    thread({ workspaceId: job.scope, conversationId: job.conversation });
    void host.openConversation(job.scope, job.conversation);
  }
  return {
    entry: (
      <>
        <RobotOutlined />
        助手{waiting > 0 && <small>{waiting} 待处理</small>}
      </>
    ),
    active: visible,
    open() {
      host.setFull(true);
      activate(true);
      visit(true);
    },
    dismiss() {
      activate(false);
      thread(undefined);
    },
    separate: (workspace, id) => bindings.some((b) => b.scope === workspace && b.conversation === id),
    thread: target && { ...target, primaryWidth: width },
    content: opened && (
      <Assistant
        active={visible}
        workspaces={workspaces.filter((w) => w.id !== '@default')}
        state={state}
        error={error}
        exit={() => {
          activate(false);
          thread(undefined);
        }}
        threadId={target?.conversationId}
        open={openTask}
        refresh={refresh}
        resize={resize}
        width={width}
      />
    ),
  };
}
type Props = {
  exit(): void;
  active: boolean;
  workspaces: Workspace[];
  state: State;
  error: string;
  threadId?: string;
  open(job?: Job): void;
  refresh(): Promise<void>;
  width: number;
  resize(value: number): void;
};
function Assistant({ exit, active, workspaces, state, error, threadId, open, refresh, width, resize }: Props) {
  const [tab, switchTo] = useState<'goals' | 'tasks' | 'closed'>(() =>
      window.matchMedia('(max-width: 760px)').matches ? 'closed' : 'goals',
    ),
    [goal, choose] = useState<Goal>(),
    [selected, pick] = useState<string>();
  const [models, update] = useState<Model[]>([]),
    [options, configure] = useState<Options>(readOptions),
    [loaded, setLoaded] = useState(false),
    [catalogVersion, reloadCatalog] = useState(0),
    [settings, setSettings] = useState(false),
    [settingsReady, setSettingsReady] = useState(false),
    [viewGoal, inspectGoal] = useState<string>(),
    [review, setReview] = useState(false),
    [text, draft] = useState(''),
    [file, attach] = useState<File>(),
    [material, refer] = useState<string>();
  const [busy, lock] = useState(false),
    [issue, fail] = useState(''),
    [modelIssue, modelFail] = useState(''),
    [archive, history] = useState(false);
  const [older, prepend] = useState<Message[]>([]),
    [end, atStart] = useState(false),
    [source, readSource] = useState<{ text: string; id: string }[]>();
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    attempt = useRef<{ key: string; id: string } | undefined>(undefined),
    root = useRef<HTMLDivElement>(null);
  const [forwardFile, setForwardFile] = useState(false);
  const [continuing, resume] = useState<string>();
  const job = state.jobs.find((j) => j.id === continuing),
    names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));
  const assistant = models.find(
    (m) => m.chat && m.id === options.assistant?.model && m.identity === options.assistant.identity,
  );
  const defaultExecution = assistant?.executors[0];
  const executionChoice =
    options.executor ??
    (assistant && defaultExecution
      ? { model: assistant.id, identity: assistant.identity, connection: defaultExecution.id }
      : undefined);
  const executor = models.find(
    (m) =>
      m.id === executionChoice?.model &&
      m.identity === executionChoice.identity &&
      m.executors.some((e) => e.id === executionChoice?.connection),
  );
  const selectedModel = models.find(
    (m) => m.id === options.assistant?.model && m.identity === options.assistant.identity,
  );
  const chatError =
    selectedModel?.issue ||
    (loaded && !models.some((m) => m.chat)
      ? '没有可用于主聊的模型。请在账号设置启用可用模型。'
      : loaded && options.assistant && !selectedModel
        ? '原主聊模型不可用，请重新选择。'
        : '');
  const mimeType =
    file?.type || (/\.(txt|md|csv|json)$/i.test(file?.name || '') ? 'text/plain' : 'application/octet-stream');
  const image = mimeType.startsWith('image/');
  const readable = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'text/plain',
    'text/markdown',
    'application/json',
    'text/csv',
  ].includes(mimeType);
  const textBytes = new TextEncoder().encode(JSON.stringify(text)).byteLength;
  const tooLong = file && !image && assistant && file.size + textBytes + 256 > assistant.inputBudget;
  const readInChat = readable && !(image && !assistant?.images) && !tooLong;
  const mode = file && !forwardFile ? 'chat' : review ? 'review' : 'auto';
  const attachmentError = !file
    ? ''
    : file.size === 0
      ? '附件为空。'
      : file.size > 4 * 1024 * 1024
        ? '附件不能超过 4 MiB。'
        : mode !== 'chat'
          ? ''
          : !readable
            ? '主聊支持 PNG、JPEG、WebP 和文本。其他文件可勾选转交执行方。'
            : tooLong
              ? '文本超出本次主聊容量，请精简内容，或勾选转交原文件。'
              : image && assistant && !assistant.images
                ? '当前模型不能看图，请在下方选择支持图片的主聊模型。'
                : '';
  const suggestion =
    loaded && (!assistant || (image && !assistant.images))
      ? (models.find((m) => m.chat && (!image || m.images) && selectedModel && m.modelId === selectedModel.modelId) ??
        models.find((m) => m.chat && m.images) ??
        models.find((m) => m.chat && !image))
      : undefined;
  const acceptFiles = (files: FileList) => {
    if (!files.length || busy) return;
    if (files.length > 1 || file || material) {
      fail('一次只能发一份附件，请先移除已有附件。');
      return;
    }
    fail('');
    setForwardFile(false);
    attach(files[0]);
  };
  const saveOptions = (next: Options) => {
    configure(next);
    writeOptionalPreference(prefs, JSON.stringify(next));
  };
  const selectAssistant = (assistant: Combo) => {
    fail('');
    setForwardFile(false);
    saveOptions({ ...options, assistant });
  };
  const events = [...older.filter((e) => e.seq < (state.messages[0]?.seq ?? Infinity)), ...state.messages];
  const select = (item?: Goal) => {
    if (item?.id !== goal?.id) {
      pick(undefined);
      setReview(false);
      setForwardFile(false);
      resume(undefined);
      refer(undefined);
    }
    choose(item);
  };
  // Follow only revisions actually written by this goal's assistant jobs. Keep
  // a draft pinned to its original revision across unrelated manual edits.
  const projected = Math.max(
    0,
    ...state.jobs.filter((j) => j.goal === goal?.id).map((j) => j.closedRevision ?? j.goalRevision),
  );
  useEffect(() => {
    if (!active || !goal || goal.revision >= projected || material) return;
    const controller = new AbortController();
    void get<Goal>('tasks/' + goal.id, controller.signal)
      .then((next) => {
        if (
          !controller.signal.aborted &&
          next.revision === projected &&
          next.title === goal.title &&
          next.expected === goal.expected
        )
          choose(next);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(problem(e));
      });
    return () => controller.abort();
  }, [goal, projected, active, material]);
  const focus = (item: Job) => {
    pick(item.id);
    switchTo('tasks');
    history(!!item.archived);
    open();
  };
  const panel = (value: typeof tab) => {
    open();
    switchTo(value);
  };
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void get<{ models: Model[] }>('assistant/choices', controller.signal)
      .then((v) => {
        if (!controller.signal.aborted) {
          update(v.models);
          configure((previous) => initialOptions(previous, v.models));
          setLoaded(true);
          modelFail('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) modelFail(problem(e));
      });
    return () => controller.abort();
  }, [active, settings, catalogVersion]);
  useEffect(() => {
    const surface = root.current;
    if (!active || !surface || threadId) return;
    // Available width also depends on the history pane, not just the viewport.
    let narrow = false;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width;
      if (!width) return;
      if (width <= 680 && !narrow) switchTo('closed');
      narrow = width <= 680;
    });
    observer.observe(surface);
    surface.querySelector('textarea')?.focus();
    return () => observer.disconnect();
  }, [active, threadId]);
  useEffect(() => {
    if (active && follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [active, events.at(-1)?.seq, state.pending]);
  const perform = async (fn: () => Promise<void>) => {
    if (busy) return;
    lock(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      fail(problem(e));
    } finally {
      lock(false);
      await refresh();
    }
  };
  const submit = () =>
    perform(async () => {
      if (!text.trim() && !file) return;
      if (!loaded) throw Error(modelIssue || '模型正在加载，请稍后发送。');
      if (job && mode === 'auto' && (job.cancelled || job.archived || job.paused))
        throw Error('原任务已暂停或结束，请重新选择。');
      if (!assistant) {
        setSettings(true);
        throw Error(chatError || '请先选择主聊模型。');
      }
      if (continuing && !job) throw Error('未找到原执行任务，未改派。');
      if (!executor && (material || forwardFile || review) && !job) {
        setSettings(true);
        throw Error('请先配置新执行任务模型。');
      }
      if (attachmentError) throw Error(attachmentError);
      const body = {
        text: text.trim() ? text : '请解读这份附件。',
        readInChat: file && readInChat ? true : undefined,
        forwardFile: file && mode !== 'chat' && forwardFile ? true : undefined,
        mode,
        routing: 'task',
        scopes: [],
        goal: goal?.id,
        goalRevision: goal?.revision,
        material,
        assistant: options.assistant,
        executor: mode !== 'chat' && executor ? executionChoice : undefined,
        task: mode === 'auto' && job && goal?.id === job.goal ? job.id : undefined,
        file: file ? { name: file.name, mimeType, data: await encoded(file) } : undefined,
      };
      const key = JSON.stringify(body);
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      await post('messages', { ...body, id: attempt.current!.id });
      writeOptionalPreference(prefs, JSON.stringify(options));
      attempt.current = undefined;
      draft('');
      setReview(false);
      attach(undefined);
      setForwardFile(false);
      refer(undefined);
      follow.current = true;
      requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
    });
  const control = (item: Job, action: string, request?: string, answer?: unknown) =>
    perform(async () => {
      await post('control', { id: item.id, version: item.version, action, request, answer });
    });
  const earlier = () =>
    perform(async () => {
      const page = await get<State>('assistant/state?before=' + events[0]?.seq);
      follow.current = false;
      prepend((old) => [...page.messages, ...old]);
      atStart(!page.earlier);
    });
  const tasks = state.jobs.filter((j) => !!j.archived === archive).sort((a, b) => b.updated - a.updated);
  const split = (delta: number) => resize(Math.min(68, Math.max(32, delta)));
  const area = tab !== 'closed' && !threadId;
  const chooseJob = async (item: Job) => {
    const target = await get<Goal>('tasks/' + item.goal);
    select(target);
    setForwardFile(false);
    setReview(false);
    pick(item.id);
    resume(item.id);
    if ((root.current?.clientWidth ?? 0) <= 680) panel('closed');
  };
  return (
    <div
      className={'bot-work' + (threadId ? ' with-thread' : '') + (area ? ' with-panel' : '')}
      ref={root}
      aria-label="助手模式"
    >
      <section className="bot-main" style={area ? { flexBasis: `${width}%` } : undefined}>
        <header className="bot-bar">
          <Button type="text" size="small" onClick={exit}>
            直接对话
          </Button>
          <b>助手</b>
          <div className="bot-line">
            <Button
              type={tab === 'goals' && !threadId ? 'primary' : 'text'}
              size="small"
              onClick={() => panel('goals')}
            >
              目标
            </Button>
            <Button
              type={tab === 'tasks' && !threadId ? 'primary' : 'text'}
              size="small"
              onClick={() => panel('tasks')}
            >
              任务
            </Button>
            {(area || threadId) && (
              <Button
                type="text"
                size="small"
                aria-label="收起工作台"
                icon={<CloseOutlined />}
                onClick={() => panel('closed')}
              />
            )}
          </div>
        </header>
        <div
          className="bot-feed"
          ref={scroll}
          role="log"
          aria-label="助手消息"
          onScroll={(e) => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          {state.earlier && !end && (
            <Button type="link" onClick={earlier}>
              更早消息
            </Button>
          )}
          {!events.length && (
            <div className="bot-welcome">
              <RobotOutlined />
              <h2>想完成什么？</h2>
              <p>直接提问、粘贴截图，或告诉我想完成的工作。</p>
            </div>
          )}
          {events.map((event) => (
            <article key={event.id} className={'bot-message ' + event.role}>
              {event.task && (
                <button
                  className="bot-source"
                  onClick={() => {
                    const item = state.jobs.find((j) => j.id === event.task);
                    if (item) focus(item);
                  }}
                >
                  {state.jobs.find((j) => j.id === event.task)?.title || '查看执行任务'} ↗
                </button>
              )}
              {event.role === 'assistant' ? <WorkbenchMarkdown text={event.text} /> : <div>{event.text}</div>}
              {event.fileName && <small>附件：{event.fileName}</small>}
            </article>
          ))}
          {!!state.pending && (
            <p className="bot-muted" role="status">
              已收下 {state.pending} 条，正在处理…
            </p>
          )}
        </div>
        {state.jobs.some((j) => j.requests.length && !j.archived) && (
          <div className="bot-requests">
            {state.jobs
              .filter((j) => !j.archived)
              .flatMap((item) =>
                item.requests.map((request) => (
                  <div key={item.id + request.id}>
                    <button className="bot-source" onClick={() => open(item)}>
                      {names[item.scope]} · {item.title} ↗
                    </button>
                    <HarnessRequestCard
                      request={request}
                      provider={item.connection}
                      busy={busy || !!item.stopping}
                      onReply={(answer) => void control(item, 'reply', request.id, answer)}
                    />
                  </div>
                )),
              )}
          </div>
        )}
        {(error || issue || state.issue || modelIssue) && (
          <Alert type="warning" message={issue || error || state.issue || modelIssue} />
        )}
        <div
          className="bot-composer"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) e.preventDefault();
          }}
          onDrop={(e) => {
            if (e.dataTransfer.files.length) {
              e.preventDefault();
              e.stopPropagation();
              acceptFiles(e.dataTransfer.files);
            }
          }}
        >
          {(chatError || modelIssue) && (
            <div className="bot-line">
              {chatError && <small role="alert">{chatError}</small>}
              <Button type="link" size="small" onClick={() => reloadCatalog((v) => v + 1)}>
                刷新模型
              </Button>
            </div>
          )}
          {attachmentError && <small role="alert">{attachmentError}</small>}
          {suggestion && (
            <Button
              className="bot-quick-model"
              type="link"
              size="small"
              disabled={busy}
              onClick={() => selectAssistant({ model: suggestion.id, identity: suggestion.identity })}
            >
              使用 {suggestion.label}
              {suggestion.images ? ' · 可看图' : ''}
            </Button>
          )}
          {goal && (
            <div className="bot-line">
              <span>
                目标：{goal.title}
                {job && job.goal === goal.id && mode === 'auto' ? ' · 续办 ' + job.title : ''}
              </span>
              <Button
                size="small"
                type="text"
                onClick={() => {
                  inspectGoal(goal.id);
                  panel('goals');
                }}
              >
                查看目标
              </Button>
              <Button size="small" type="text" onClick={() => select()}>
                解除选定
              </Button>
            </div>
          )}
          {(file || material) && (
            <button
              className="bot-source"
              disabled={busy}
              onClick={() => {
                refer(undefined);
                attach(undefined);
                setForwardFile(false);
                fail('');
              }}
            >
              {file && image && readable && <Thumbnail file={file} />}
              {file?.name || goal?.materials?.find((m) => m.id === material)?.label} ×
            </button>
          )}
          <Input.TextArea
            aria-label="给助手发消息"
            variant="borderless"
            autoSize={{ minRows: 2, maxRows: 9 }}
            value={text}
            disabled={busy}
            onChange={(e) => draft(e.target.value)}
            placeholder="发消息或粘贴截图…"
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                e.stopPropagation();
                acceptFiles(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {file && (
            <Checkbox
              checked={forwardFile}
              disabled={busy}
              onChange={(e) => {
                setForwardFile(e.target.checked);
                fail('');
              }}
            >
              {readInChat ? '也转交给本次任务' : '仅转交给本次任务，主聊不读文件内容'}
            </Checkbox>
          )}
          {review && (
            <Button size="small" onClick={() => setReview(false)}>
              本次独立复核 · 取消
            </Button>
          )}
          <div className="bot-line bot-actions">
            <label title="添加附件，可粘贴或拖入截图" className="bot-file">
              <PaperClipOutlined />
              <input
                type="file"
                aria-label="添加附件"
                disabled={busy}
                accept="image/jpeg,image/png,image/webp,.md,.txt,.pdf,.csv,.json"
                onChange={(e) => {
                  if (e.target.files) acceptFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <Button
              type="text"
              size="small"
              id="assistant-settings"
              aria-label="模型设置"
              title="配置助手主聊和新执行任务"
              disabled={busy}
              icon={<SettingOutlined />}
              onClick={() => setSettings(true)}
            >
              {selectedModel?.label || (!loaded && !modelIssue ? '加载模型…' : '模型设置')}
            </Button>
            <Button
              type="primary"
              shape="circle"
              icon={<ArrowUpOutlined />}
              aria-label="发送给助手"
              disabled={!loaded || (!text.trim() && !file) || !!chatError || !!attachmentError}
              loading={busy}
              onClick={() => void submit()}
            />
          </div>
        </div>
      </section>
      {(threadId || area) && (
        <div
          role="separator"
          tabIndex={0}
          aria-label="调整助手与工作台宽度"
          aria-orientation="vertical"
          aria-valuenow={Math.round(width)}
          className="bot-resize"
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') split(width + (e.key === 'ArrowRight' ? 2 : -2));
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onDoubleClick={() => resize(46)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId) && root.current) {
              const rect = root.current.getBoundingClientRect();
              split(((e.clientX - rect.left) / rect.width) * (threadId ? width : 100));
            }
          }}
        />
      )}
      {area && (
        <aside className="bot-panel">
          <header className="bot-bar">
            <b>{tab === 'goals' ? '目标工作台' : '执行任务'}</b>
            {tab === 'tasks' && (
              <Button type="text" size="small" onClick={() => history(!archive)}>
                {archive ? '返回当前' : '查看归档'}
              </Button>
            )}
            <Button type="text" size="small" onClick={() => panel('closed')}>
              返回主聊
            </Button>
          </header>
          {tab === 'goals' ? (
            <GoalPanel
              id={viewGoal}
              inspect={inspectGoal}
              jobs={state.jobs}
              messages={events}
              focus={focus}
              open={open}
              workspaces={workspaces}
              target={(next, materialId, independent) => {
                select(next);
                resume(undefined);
                setReview(!!independent);
                setForwardFile(false);
                if (materialId) attach(undefined);
                refer(materialId);
                if ((root.current?.clientWidth ?? 0) <= 680) panel('closed');
                else root.current?.querySelector('textarea')?.focus();
              }}
              onUpdated={(next) => {
                if (next.id === goal?.id) select(['active', 'todo'].includes(next.status) ? next : undefined);
              }}
            />
          ) : (
            <div className="bot-goals">
              {!tasks.length && <p className="bot-muted">暂无执行任务</p>}
              {tasks.map((item) => (
                <div key={item.id} className="bot-task">
                  <button
                    className="bot-row"
                    aria-expanded={selected === item.id}
                    onClick={() => pick(selected === item.id ? undefined : item.id)}
                  >
                    <b>
                      {item.review ? '复核 · ' : ''}
                      {item.title}
                    </b>
                    <small>
                      {phase(item)} · {names[item.scope] || item.scope}
                    </small>
                    <span>{item.detail}</span>
                  </button>
                  {selected === item.id && (
                    <div className="bot-detail">
                      <small>
                        {item.connection} · {item.model}
                      </small>
                      <p>{item.detail}</p>
                      {item.idleReview && <Alert type="info" message="已静置满 24 小时，可复核是否归档。" />}
                      <div className="bot-line">
                        {item.conversation && (
                          <Button type="primary" onClick={() => open(item)}>
                            打开执行对话
                          </Button>
                        )}
                        <Button
                          onClick={() =>
                            void perform(async () => readSource(await get('assistant/sources?id=' + item.id)))
                          }
                        >
                          要求原文
                        </Button>
                        <Button
                          onClick={() =>
                            void perform(async () => {
                              inspectGoal(item.goal);
                              panel('goals');
                            })
                          }
                        >
                          所属目标
                        </Button>
                        {!item.archived && !item.cancelled && !item.stopping && (
                          <>
                            {item.conversation && (
                              <Button onClick={() => void perform(() => chooseJob(item))}>指定续办</Button>
                            )}
                            <Button onClick={() => void control(item, item.paused ? 'resume' : 'pause')}>
                              {item.paused ? '继续跟进' : '暂停跟进'}
                            </Button>
                            <Popconfirm
                              title="停止此执行对话的全部运行与排队输入？"
                              onConfirm={() => control(item, 'cancel')}
                            >
                              <Button danger>取消任务</Button>
                            </Popconfirm>
                          </>
                        )}
                        {!item.archived && ['blocked', 'cancelled', 'delivered'].includes(item.phase) && (
                          <Button onClick={() => void control(item, 'archive')}>归档记录</Button>
                        )}
                      </div>
                      {item.links.map((link) => (
                        <EngineeringEvidence
                          key={link.workspaceId + ':' + link.taskId}
                          {...link}
                          name={names[link.workspaceId] || link.workspaceId}
                        />
                      ))}
                      {item.result && (
                        <details>
                          <summary>执行方原始答复</summary>
                          <WorkbenchMarkdown text={item.result} />
                        </details>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </aside>
      )}
      <Modal
        title="模型设置"
        open={settings}
        afterOpenChange={setSettingsReady}
        footer={
          <Button type="primary" onClick={() => setSettings(false)}>
            完成
          </Button>
        }
        onCancel={() => setSettings(false)}
      >
        <div className="bot-model-settings">
          <section>
            <strong>助手主聊</strong>
            <p>负责聊天、安排任务和核对结果，不直接操作工作空间。</p>
            <ModelChoice busy={busy || !settingsReady} models={models} value={options.assistant} select={selectAssistant} />
            {chatError && <Alert type="warning" message={chatError} />}
          </section>
          <section>
            <strong>新执行任务</strong>
            <p>用于工作空间中的新对话。已开始的任务沿用原模型。</p>
            <div className="bot-execution bot-line">
              <ModelChoice
                execution
                busy={busy || !settingsReady}
                models={models}
                value={executionChoice}
                select={(next) => {
                  fail('');
                  setForwardFile(false);
                  saveOptions({ ...options, executor: next });
                }}
              />
            </div>
            {!options.executor && executor && <small>跟随主聊模型，单独选择后固定。</small>}
            {!executor && <Alert type="warning" message="尚无可用执行组合，仍可使用主聊。" />}
            {options.executor && (
              <Button type="link" size="small" onClick={() => saveOptions({ assistant: options.assistant })}>
                恢复跟随主聊
              </Button>
            )}
          </section>
          <Button type="text" onClick={() => reloadCatalog((i) => i + 1)}>
            刷新模型
          </Button>
        </div>
      </Modal>
      <Modal title="要求原文" open={!!source} footer={null} onCancel={() => readSource(undefined)}>
        {source?.map((item) => (
          <p key={item.id} style={{ whiteSpace: 'pre-wrap' }}>
            {item.text}
          </p>
        ))}
      </Modal>
    </div>
  );
}

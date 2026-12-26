import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Popconfirm, Select } from 'antd';
import { ArrowUpOutlined, CloseOutlined, PaperClipOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons';
import { EngineeringEvidence } from './EngineeringEvidence';
import { HarnessRequestCard, type HarnessConversationHost } from '../../../../../buildr-harness-web/src/conversation';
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
    return JSON.parse(readOptionalPreference(prefs) || '{}') || {};
  } catch {
    return {};
  }
}
function ModelChoice({
  models,
  label,
  value,
  execution,
  select,
}: {
  models: Model[];
  label: string;
  value?: Combo;
  execution?: boolean;
  select(v: Combo): void;
}) {
  const model = models.find((m) => m.id === value?.model && m.identity === value.identity);
  return (
    <div className="bot-form">
      <b>{label}</b>
      <Select
        aria-label={label}
        showSearch
        optionFilterProp="label"
        placeholder="选择模型与账号"
        value={model?.id}
        options={models
          .filter((m) => (execution ? m.executors.length : m.chat))
          .map((m) => ({ value: m.id, label: m.label }))}
        onChange={(id) => {
          const m = models.find((m) => m.id === id)!;
          select({ model: id, identity: m.identity, connection: execution ? m.executors[0]?.id : undefined });
        }}
      />
      {value && !model && <small>原选择已不可用，请重新选择。不会自动替换。</small>}
      {model && value && (
        <div className="bot-line">
          {execution && (
            <Select
              aria-label="执行方"
              value={value.connection}
              options={model.executors.map((c) => ({ label: c.label, value: c.id }))}
              onChange={(connection) => select({ ...value, connection })}
            />
          )}
          {!!model.efforts.length && (
            <Select
              aria-label={label + '推理强度'}
              placeholder="默认推理强度"
              allowClear
              value={value.effort}
              options={model.efforts.map((e) => ({ label: e.label, value: e.id }))}
              onChange={(effort) => select({ ...value, effort })}
            />
          )}
        </div>
      )}
    </div>
  );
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
  current: string | null,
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
        current={current}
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
  current: string | null;
  workspaces: Workspace[];
  state: State;
  error: string;
  threadId?: string;
  open(job?: Job): void;
  refresh(): Promise<void>;
  width: number;
  resize(value: number): void;
};
function Assistant({ exit, active, current, workspaces, state, error, threadId, open, refresh, width, resize }: Props) {
  const [tab, switchTo] = useState<'goals' | 'tasks' | 'closed'>('goals'),
    [goal, choose] = useState<Goal>(),
    [selected, pick] = useState<string>();
  const [models, update] = useState<Model[]>([]),
    [options, configure] = useState<Options>(readOptions),
    [settings, showSettings] = useState(false);
  const [scopes, scope] = useState<string[]>(() => workspaces.filter((w) => w.id === current).map((w) => w.id));
  const [mode, change] = useState<'chat' | 'auto' | 'review'>('chat'),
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
  const [continuing, resume] = useState<string>();
  const job = state.jobs.find((j) => j.id === continuing),
    names = Object.fromEntries(workspaces.map((w) => [w.id, w.name]));
  const assistant = models.find(
    (m) => m.chat && m.id === options.assistant?.model && m.identity === options.assistant.identity,
  );
  const executor = models.find(
    (m) =>
      m.id === options.executor?.model &&
      m.identity === options.executor.identity &&
      m.executors.some((e) => e.id === options.executor?.connection),
  );
  const events = [...older.filter((e) => e.seq < (state.messages[0]?.seq ?? Infinity)), ...state.messages];
  const select = (item?: Goal) => {
    if (item?.id !== goal?.id) {
      pick(undefined);
      resume(undefined);
      refer(undefined);
    }
    choose(item);
  };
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
          modelFail('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) modelFail(problem(e));
      });
    return () => controller.abort();
  }, [active, settings]);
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
      if (!text.trim()) return;
      if (job && mode === 'auto' && (job.cancelled || job.archived || job.paused))
        throw Error('原任务已暂停或结束，请重新选择。');
      if (!assistant || (mode !== 'chat' && !executor)) {
        showSettings(true);
        throw Error('请先选定可用的模型组合。');
      }
      if (mode !== 'chat' && !scopes.length) throw Error('请指定允许执行的工作空间。');
      const body = {
        text,
        mode,
        scopes,
        goal: goal?.id,
        goalRevision: goal?.revision,
        material,
        ...options,
        task:
          mode === 'auto' && job && goal?.id === job.goal && scopes.length === 1 && scopes[0] === job.scope
            ? job.id
            : undefined,
        file: file ? { name: file.name, mimeType: file.type || 'text/plain', data: await encoded(file) } : undefined,
      };
      const key = JSON.stringify(body);
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      await post('messages', { ...body, id: attempt.current!.id });
      attempt.current = undefined;
      draft('');
      attach(undefined);
      refer(undefined);
      follow.current = true;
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
  const tasks = state.jobs
    .filter((j) => !!j.archived === archive && (!goal || goal.id === j.goal))
    .sort((a, b) => b.updated - a.updated);
  const split = (delta: number) => resize(Math.min(68, Math.max(32, delta)));
  const area = tab !== 'closed' && !threadId;
  const chooseJob = async (item: Job) => {
    const target = await get<Goal>('tasks/' + item.goal);
    select(target);
    scope([item.scope]);
    pick(item.id);
    resume(item.id);
    change('auto');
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
            <Button type={tab === 'goals' && !threadId ? 'primary' : 'text'} size="small" onClick={() => panel('goals')}>
              目标
            </Button>
            <Button type={tab === 'tasks' && !threadId ? 'primary' : 'text'} size="small" onClick={() => panel('tasks')}>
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
              <p>先聊想法，或选好工作空间，把具体工作交给我。</p>
            </div>
          )}
          {events.map((event) => (
            <article key={event.id} className={'bot-message ' + event.role}>
              {event.task && (
                <button
                  className="bot-source"
                  onClick={() => {
                    const item = state.jobs.find((j) => j.id === event.task);
                    if (item) {
                      if (goal?.id !== item.goal) select();
                      focus(item);
                    }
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
        <div className="bot-composer">
          {goal && (
            <div className="bot-line">
              <span>
                目标：{goal.title}
                {job && job.goal === goal.id && mode === 'auto' && scopes.length === 1 && scopes[0] === job.scope
                  ? ' · 续办 ' + job.title
                  : ''}
              </span>
              <Button size="small" type="text" onClick={() => select()}>
                解除选定
              </Button>
            </div>
          )}
          {(file || material) && (
            <button
              className="bot-source"
              onClick={() => {
                refer(undefined);
                attach(undefined);
              }}
            >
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
            placeholder="告诉助手你的要求…"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {mode !== 'chat' && (
            <small>
              {mode === 'review' ? '新建独立复核对话，按只读要求执行。' : '仅在所选空间执行。'}{' '}
              本批原文会转交给执行方，使用默认权限。
            </small>
          )}
          {mode !== 'chat' && (
            <Select
              aria-label="执行工作空间"
              placeholder="仅在这些工作空间执行"
              mode="multiple"
              maxTagCount="responsive"
              value={scopes}
              onChange={(v) => {
                scope(v);
                resume(undefined);
                refer(undefined);
              }}
              options={workspaces.map((w) => ({ value: w.id, label: w.name }))}
            />
          )}
          <div className="bot-line bot-actions">
            <Select
              aria-label="助手工作方式"
              value={mode}
              variant="borderless"
              onChange={(v) => {
                change(v);
                if (v === 'chat') {
                  refer(undefined);
                  attach(undefined);
                }
              }}
              options={[
                { value: 'chat', label: '只讨论' },
                { value: 'auto', label: '允许执行' },
                { value: 'review', label: '独立复核' },
              ]}
            />
            <Button
              type="text"
              icon={<SettingOutlined />}
              aria-label="助手模型设置"
              title="选择助手与执行模型"
              onClick={() => showSettings(true)}
            >
              {assistant?.label || '选择模型'}
            </Button>
            {mode !== 'chat' && (
              <label title="转交附件" className="bot-file">
                <PaperClipOutlined />
                <input
                  type="file"
                  aria-label="转交附件"
                  accept="image/jpeg,image/png,image/webp,.md,.txt,.pdf,.csv,.json"
                  onChange={(e) => {
                    attach(e.target.files?.[0]);
                    refer(undefined);
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            <Button
              type="primary"
              shape="circle"
              icon={<ArrowUpOutlined />}
              aria-label="发送给助手"
              disabled={!text.trim()}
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
              goal={goal}
              select={select}
              jobs={state.jobs}
              focus={focus}
              workspaces={workspaces}
              attach={(id, space) => {
                attach(undefined);
                refer(id);
                scope([space]);
                change('auto');
              }}
            />
          ) : (
            <div className="bot-goals">
              {goal && (
                <Button type="link" onClick={() => select()}>
                  当前目标：{goal.title} · 清除筛选
                </Button>
              )}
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
                          onClick={() => void perform(async () => readSource(await get('assistant/sources?id=' + item.id)))}
                        >
                          要求原文
                        </Button>
                        <Button
                          onClick={() =>
                            void perform(async () => {
                              select(await get<Goal>('tasks/' + item.goal));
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
      <Modal title="要求原文" open={!!source} footer={null} onCancel={() => readSource(undefined)}>
        {source?.map((item) => (
          <p key={item.id} style={{ whiteSpace: 'pre-wrap' }}>
            {item.text}
          </p>
        ))}
      </Modal>
      <Modal title="助手模型设置" open={settings} footer={null} onCancel={() => showSettings(false)}>
        <div className="bot-form">
          <small>主聊与决策共用无工具模型，仅展示支持安全生成的账号。更改仅用于新消息；原任务沿用派发时的执行组合。</small>
          {!models.some((m) => m.chat) && (
            <Alert type="info" message="暂无可用的无工具模型，请在设置中连接支持网关推理的账号。" />
          )}
          <ModelChoice
            label="主聊与决策"
            value={options.assistant}
            models={models}
            select={(assistant) => {
              const next = { ...options, assistant };
              configure(next);
              writeOptionalPreference(prefs, JSON.stringify(next));
            }}
          />
          <ModelChoice
            label="新任务执行模型"
            execution
            value={options.executor}
            models={models}
            select={(executor) => {
              const next = { ...options, executor };
              configure(next);
              writeOptionalPreference(prefs, JSON.stringify(next));
            }}
          />
          <small>
            执行使用默认权限。选择允许执行后，本批用户原文会传给选定范围内的执行对话。附件只转交单个空间，主聊不会读取附件内容。
          </small>
          <Button type="primary" onClick={() => showSettings(false)}>
            完成
          </Button>
        </div>
      </Modal>
    </div>
  );
}

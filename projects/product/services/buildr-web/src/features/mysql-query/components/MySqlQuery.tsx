import '../mysql-query.css';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Empty, Select } from 'antd';
import { PlayCircleOutlined } from '@ant-design/icons';
import { WorkspaceViewActiveContext } from '../../../app/pageTabs';
import { RefreshButton } from '../../../components/RefreshButton';
import { ResizablePanels } from '../../../components/ResizablePanels';
import type { MySqlQueryClient, MySqlQueryTarget } from '../query-types';
import { useDatabasePreferences } from '../hooks/useDatabasePreferences';
import { sqlExecutionTarget, type SqlSelection } from '../sql-execution-target';
import { MySqlResults, type DisplayResult } from './MySqlResults';
import { DatabaseResources } from './DatabaseResources';
import { DatabaseCatalog, MYSQL_CATALOG_CONNECTIONS, mysqlConnectionUnavailable } from '../editor/database-catalog';
import type { SqlRunningTarget } from '../editor/sql-statement-highlight';
import { SqlQueryEditor } from './SqlQueryEditor';

type Props = { connections: MySqlQueryTarget[]; client: MySqlQueryClient; entry: { id: string; nonce: number } | null; active: boolean; layoutKey: string };

export function MySqlQuery({ connections, client, entry, active: requestedActive, layoutKey }: Props) {
  const viewActive = useContext(WorkspaceViewActiveContext), active = requestedActive && viewActive;
  const [connectionId, setConnectionId] = useState(() => entry?.id ?? connections[0]?.id ?? '');
  const [sql, setSql] = useState('');
  const handledEntry = useRef(entry?.nonce);
  const [selection, setSelection] = useState<SqlSelection>({ from: 0, to: 0 });
  const [runningTarget, setRunningTarget] = useState<SqlRunningTarget | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState<DisplayResult | null>(null);
  const request = useRef<{ serial: number; controller?: AbortController }>({ serial: 0 });
  const connection = connections.find(item => item.id === connectionId);
  const preferences = useDatabasePreferences(client, connection, active);
  const database = preferences.currentDatabase;
  const targetKey = connection ? JSON.stringify([connection.id, connection.revision]) : '';
  const catalogs = useMemo(() => new Map<string, DatabaseCatalog>(), [client, layoutKey]);
  const access = useRef({ targetKey, catalogs, invalidate: preferences.invalidateAccess });
  access.current = { targetKey, catalogs, invalidate: preferences.invalidateAccess };
  const catalog = useMemo(() => {
    if (!connection) return null;
    const existing = catalogs.get(targetKey);
    const current = existing ?? new DatabaseCatalog(client, connection.id, Date.now, cause => {
      if (access.current.catalogs === catalogs && access.current.targetKey === targetKey) access.current.invalidate(cause);
    });
    catalogs.delete(targetKey);
    catalogs.set(targetKey, current);
    if (catalogs.size > MYSQL_CATALOG_CONNECTIONS) {
      const oldest = catalogs.keys().next().value!;
      catalogs.get(oldest)?.dispose();
      catalogs.delete(oldest);
    }
    return current;
  }, [catalogs, targetKey]);
  const [refreshGeneration, setRefreshGeneration] = useState(0);
  const canComplete = active && !busy && !preferences.blocking && !preferences.saving && !preferences.accessLost;
  const enabledKey = JSON.stringify(preferences.enabledDatabases);
  const completion = useMemo(() => ({ catalog, database, databases: preferences.enabledDatabases, enabled: canComplete }), [catalog, database, enabledKey, canComplete, refreshGeneration]);
  useLayoutEffect(() => {
    if (!active) return;
    catalog?.resume();
    return () => catalog?.cancelPending();
  }, [catalog, active]);
  useEffect(() => {
    if (!catalog || preferences.loading) return;
    if (preferences.accessLost) catalog.deny(preferences.databaseError);
    else {
      catalog.allow();
      if (!preferences.databaseError) catalog.updateDiscoveredDatabases(preferences.databases);
    }
  }, [catalog, preferences.loading, preferences.accessLost, preferences.databases, preferences.databaseError]);
  useEffect(() => {
    const watched = active && !preferences.blocking && !preferences.accessLost ? database : '';
    catalog?.setCurrentDatabase(watched);
    if (watched) catalog?.read(watched);
  }, [catalog, active, database, preferences.blocking, preferences.accessLost, refreshGeneration]);
  function refreshDatabases() {
    catalog?.invalidate();
    setRefreshGeneration(value => value + 1);
    preferences.refresh();
  }
  function clearResult() { request.current.controller?.abort(); request.current.serial++; setBusy(false); setRunningTarget(null); setResult(null); setError(''); }
  function selectConnection(id: string) { if (id === connectionId) return; clearResult(); setConnectionId(id); }
  function selectDatabase(value: string) { if (value === database) return; clearResult(); preferences.select(value); }
  useLayoutEffect(() => {
    const requested = entry && handledEntry.current !== entry.nonce ? connections.find(item => item.id === entry.id) : undefined;
    handledEntry.current = entry?.nonce;
    const nextId = requested?.id ?? connection?.id ?? connections[0]?.id ?? '';
    if (nextId !== connectionId) {
      selectConnection(nextId);
      if (requested) setSql('');
    }
  }, [connections, connectionId, entry]);
  useLayoutEffect(() => { clearResult(); }, [client, connectionId, connection?.revision, database]);
  useEffect(() => {
    if (active) return;
    request.current.controller?.abort(); request.current.serial++; setBusy(false); setRunningTarget(null);
  }, [active]);
  useEffect(() => () => { request.current.controller?.abort(); request.current.serial++; }, []);
  async function run(selected = selection) {
    if (!active || !connection || !sql.trim() || busy || preferences.blocking || preferences.saving || preferences.accessLost) return;
    let target;
    try { target = sqlExecutionTarget(sql, selected); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请选择一条查询语句。'); return; }
    request.current.controller?.abort();
    const serial = ++request.current.serial, controller = new AbortController(); request.current.controller = controller;
    setBusy(true); setRunningTarget({ document: sql, target }); setError('');
    try {
      const response = await client.query(connection.id, { sql: target.sql, database: database || null }, controller.signal);
      if (serial === request.current.serial && !controller.signal.aborted) setResult({ ...response, label: `${connection.name} · ${connection.environment}`, editorSql: sql });
    } catch (cause) {
      if (serial !== request.current.serial || controller.signal.aborted) return;
      if (mysqlConnectionUnavailable(cause)) preferences.invalidateAccess(cause);
      setError(cause instanceof Error ? cause.message : '查询失败。');
    }
    finally { if (serial === request.current.serial) { setBusy(false); setRunningTarget(null); } }
  }
  const databaseOptions = preferences.enabledDatabases;
  const resourcePreferences = useRef(preferences);
  resourcePreferences.current = preferences;
  const resources = useMemo(() => <DatabaseResources key={`${layoutKey}:${targetKey}:${refreshGeneration}`}
    databases={preferences.databases} visible={preferences.enabledDatabases} catalog={catalog}
    loading={preferences.blocking && preferences.loading} unavailable={Boolean(preferences.databaseError) && !preferences.databases.length} refreshPending={preferences.loading} saving={preferences.saving}
    writable={preferences.writable} active={active} onVisible={values => resourcePreferences.current.enable(values)} />,
  [layoutKey, targetKey, refreshGeneration, preferences.databases, preferences.enabledDatabases, catalog, preferences.blocking, preferences.loading, preferences.databaseError, preferences.saving, preferences.writable, active]);
  const notices = <>
    {preferences.databaseError && <Alert type="warning" showIcon message={`数据库列表读取失败：${preferences.databaseError}`} />}
    {preferences.preferenceError && <Alert id="mysql-query-preferences-error" type="warning" showIcon message={`数据库选择：${preferences.preferenceError}`} />}
    {error && <Alert id="mysql-query-error" type="error" showIcon message={error} />}
    {result && result.editorSql !== sql && <p className="buildr-mysql-stale">语句已修改，运行后更新结果。</p>}
  </>;
  return <section className="buildr-mysql-query" aria-label="MySQL 查询">
    <header className="buildr-mysql-target"><label>连接<Select aria-label="选择连接" value={connectionId || undefined} placeholder="选择 MySQL 连接" options={connections.map(item => ({ value: item.id, label: `${item.name} · ${item.environment}` }))} onChange={selectConnection} /></label><span>只读查询 · 默认 100 行 · 最多 500 行</span></header>
    {!connections.length ? <div className="buildr-mysql-query-empty"><Empty description="请先添加 MySQL 连接" image={Empty.PRESENTED_IMAGE_SIMPLE} /></div> :
      <ResizablePanels className="buildr-mysql-query-layout" direction="vertical" initialRatio={0.4} minFirst={160} minSecond={160} separatorLabel="调整上方查询与下方结果区域大小" storageKey={`buildr-mysql-editor-height:${layoutKey}`}
        first={<ResizablePanels className="buildr-mysql-query-top" initialSize={200} minFirst={130} minSecond={260} separatorLabel="调整数据库与编写查询区域大小" storageKey={`buildr-mysql-database-width:${layoutKey}`}
          first={resources}
          second={<section className="buildr-mysql-query-input" aria-label="编写查询"><div className="buildr-mysql-toolbar"><label>当前数据库<Select aria-label="当前数据库" showSearch disabled={!preferences.writable} loading={preferences.saving} value={database} options={[{ value: '', label: '未选择' }, ...databaseOptions.map(value => ({ value, label: value }))]} onChange={selectDatabase} /></label><RefreshButton label="刷新数据库列表" loading={preferences.loading} disabled={!active || !connection || preferences.saving} onClick={refreshDatabases} /><Button id="run-mysql-query" type="primary" icon={<PlayCircleOutlined />} loading={busy} disabled={!active || !connection || !sql.trim() || preferences.blocking || preferences.saving || preferences.accessLost} onClick={() => void run()}>{selection.from !== selection.to ? '运行选中' : '运行当前语句'}</Button><small>⌘ / Ctrl + Enter</small></div><SqlQueryEditor completion={completion} runningTarget={runningTarget} value={sql} busy={busy} onChange={setSql} onSelectionChange={setSelection} onRun={selected => void run(selected)} /></section>} />}
        second={<MySqlResults key={`${connectionId}:${database}`} result={result} notices={notices} active={active} busy={busy} failed={Boolean(error)} />}
      />}
  </section>;
}

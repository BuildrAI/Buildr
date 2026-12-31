import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Empty, Input, Popover } from 'antd';
import { DownOutlined, ReloadOutlined, RightOutlined, SearchOutlined, SettingOutlined, TableOutlined } from '@ant-design/icons';
import type { DatabaseCatalog } from '../editor/database-catalog';

const MAX_EXPANDED_DATABASES = 4;

type Props = { databases: string[]; visible: string[]; catalog: DatabaseCatalog | null; loading: boolean; unavailable?: boolean; saving: boolean; writable: boolean; active: boolean; refreshPending?: boolean; onVisible(databases: string[]): void };

export function DatabaseResources({ databases, visible, catalog, loading, unavailable = false, saving, writable, active, refreshPending = false, onVisible }: Props) {
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(visible), [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]), [, setCatalogVersion] = useState(0);
  const openRef = useRef(false), draftRef = useRef(visible), baselineRef = useRef(visible);
  const triggerRef = useRef<HTMLButtonElement>(null), contentRef = useRef<HTMLDivElement>(null);
  const editable = active && writable && !loading && !saving && !refreshPending;
  const browsable = active && !loading && Boolean(catalog);
  function discard() { openRef.current = false; setOpen(false); }
  function changeOpen(value: boolean) {
    if (value === openRef.current) return;
    if (value) {
      if (!editable) return;
      baselineRef.current = visible;
      draftRef.current = visible; setDraft(visible); setSearch('');
      openRef.current = true; setOpen(true);
      return;
    }
    discard();
    const selected = draftRef.current, baseline = baselineRef.current;
    if (editable && (selected.length !== baseline.length || selected.some(database => !baseline.includes(database)))) onVisible(selected);
  }
  const latestChangeOpen = useRef(changeOpen);
  latestChangeOpen.current = changeOpen;
  useEffect(() => { if (!editable) discard(); }, [editable]);
  useEffect(() => { if (loading) setExpanded([]); }, [loading]);
  useEffect(() => catalog?.subscribe(() => setCatalogVersion(value => value + 1)), [catalog]);
  useEffect(() => {
    if (active) catalog?.setVisibleDatabases(loading || unavailable ? [] : expanded.filter(database => visible.includes(database)));
  }, [catalog, active, expanded, visible, loading, unavailable]);
  useEffect(() => {
    if (active) return () => catalog?.setVisibleDatabases([]);
  }, [catalog, active]);
  useEffect(() => {
    const document = triggerRef.current?.ownerDocument;
    if (!open || !editable || !document) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    function closeOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) return;
      // Let the clicked control finish; refresh or navigation may invalidate this draft.
      clearTimeout(pending);
      pending = setTimeout(() => latestChangeOpen.current(false), 0);
    }
    document.addEventListener('click', closeOutside, true);
    return () => { document.removeEventListener('click', closeOutside, true); clearTimeout(pending); };
  }, [open, editable]);
  function toggle(database: string) {
    if (!browsable) return;
    setExpanded(current => current.includes(database) ? current.filter(value => value !== database) : [...current.slice(1 - MAX_EXPANDED_DATABASES), database]);
  }
  function retry(database: string) {
    catalog?.retry(database);
    setCatalogVersion(value => value + 1);
  }
  function toggleSelection(database: string, checked: boolean) {
    if (!editable) return;
    const selected = draftRef.current;
    const next = checked ? selected.includes(database) ? selected : [...selected, database] : selected.filter(value => value !== database);
    draftRef.current = next; setDraft(next);
  }
  const filter = search.trim().toLowerCase();
  const matches = open ? databases.filter(database => database.toLowerCase().includes(filter)) : [];
  const selectedDatabases = new Set(draft);
  const expandedDatabases = new Set(expanded);
  const options = <div ref={contentRef} id="mysql-database-picker" className="buildr-database-visibility" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); changeOpen(false); } }}>
    <header><strong>启用数据库</strong><span>已选 {draft.length} / {databases.length}</span></header>
    <div className="buildr-database-search"><Input aria-label="搜索数据库" placeholder="搜索数据库" prefix={<SearchOutlined />} allowClear value={search} onChange={event => setSearch(event.target.value)} /></div>
    <div className="buildr-database-options" role="group" aria-label="启用的数据库">
      {matches.length ? matches.map(database => <Checkbox key={database} className={`buildr-database-option${selectedDatabases.has(database) ? ' is-selected' : ''}`} checked={selectedDatabases.has(database)} disabled={!editable} onChange={event => toggleSelection(database, event.target.checked)}><span className="buildr-database-name" title={database}>{database}</span></Checkbox>) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的数据库" />}
    </div>
    <footer><span>仅影响资源列表和当前库选项</span><small>关闭后自动保存</small></footer>
  </div>;
  return <aside className="buildr-database-resources" aria-label="库表浏览器">
    <header><strong title={`最多同时展开 ${MAX_EXPANDED_DATABASES} 个数据库`}>库表</strong><Popover placement="bottom" classNames={{ root: 'buildr-database-popover' }} trigger={[]} content={options} open={open && editable} onOpenChange={changeOpen}><Button ref={triggerRef} id="enable-mysql-databases" type="text" size="small" aria-label="启用数据库" aria-expanded={open && editable} icon={<SettingOutlined />} loading={saving} disabled={!editable || !databases.length} onClick={() => changeOpen(!openRef.current)} /></Popover></header>
    {loading ? <p>正在读取…</p> : visible.length ? <div className="buildr-database-browser" role="list">{visible.map((database, index) => {
      const isExpanded = expandedDatabases.has(database), state = isExpanded && browsable ? catalog?.read(database) : null, listId = `mysql-database-tables-${index}`;
      return <section key={database} className="buildr-database-node" role="listitem">
        <div className="buildr-database-node-heading">
          <button type="button" className="buildr-database-toggle" data-database={database} aria-expanded={isExpanded} aria-controls={isExpanded ? listId : undefined} disabled={!browsable} onClick={() => toggle(database)} title={database}>
            {isExpanded ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}<span className="buildr-database-name">{database}</span>
          </button>
          {isExpanded && <Button size="small" type="text" icon={<ReloadOutlined spin={Boolean(state?.refreshing)} />} aria-label={`刷新 ${database} 的表`} title={`刷新 ${database} 的表`} disabled={!browsable || state?.status === 'loading' || state?.refreshing} onClick={() => retry(database)} />}
        </div>
        {isExpanded && <div id={listId} className="buildr-database-schema">
          {state?.status === 'ready' && state.error && <p role="status">刷新失败：{state.error}</p>}
          {!browsable ? <p role="status">页面恢复后继续读取。</p> : !state || state.status === 'loading' ? <p role="status">正在读取表…</p> : state.status === 'error' ? <div className="buildr-database-schema-error" role="alert"><span>{state.error || '读取表失败。'}</span><Button type="link" size="small" onClick={() => retry(database)}>重试</Button></div> : state.tables.length ? <ul aria-label={`${database} 中的表`}>{state.tables.map(table => <li key={table.name} data-table={table.name}><TableOutlined aria-hidden /><span title={table.name}>{table.name}</span></li>)}</ul> : <p role="status">没有可访问的表</p>}
        </div>}
      </section>;
    })}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={unavailable ? '数据库列表暂不可用' : databases.length ? '请先启用数据库' : '没有可访问的数据库'} />}
  </aside>;
}

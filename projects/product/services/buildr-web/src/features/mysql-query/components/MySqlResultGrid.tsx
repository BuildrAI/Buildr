import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Button, Input } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { CopyButton } from '../../../components/CopyButton';
import { DrawerShell } from '../../../components/DrawerShell';
import { copyText } from '../../../lib/copyText';
import type { MySqlQueryResult } from '../query-types';
import { displayedResultRows, resultCell, resultClipboard, resultCsv, selectionBounds, type ResultPoint, type ResultSelection, type ResultSort } from '../result-cell';
import '../mysql-result-grid.css';

const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 34;
const ROW_NUMBER_WIDTH = 54;
const COLUMN_WIDTH = 180;
const OVERSCAN = 4;

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(value, maximum));

type Detail = { row: number; column: number; value: unknown };
type Resize = { column: number; start: number; width: number };

export const MySqlResultGrid = memo(function MySqlResultGrid({ result, active }: { result: MySqlQueryResult; active: boolean }) {
  const uid = useId();
  const grid = useRef<HTMLDivElement>(null);
  const resize = useRef<Resize | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<ResultSort | null>(null);
  const [selection, setSelection] = useState<ResultSelection | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [widths, setWidths] = useState<Record<number, number>>({});
  const [view, setView] = useState({ top: 0, height: 240 });
  const [copyStatus, setCopyStatus] = useState('');
  const { columns } = result;
  const columnSignature = useMemo(() => JSON.stringify(columns), [columns]);
  const [observed, setObserved] = useState({ result, columnSignature });

  // Result state must update in the same render as the rows, including an open value drawer.
  if (observed.result !== result) {
    setObserved({ result, columnSignature });
    setSearch('');
    setSort(null);
    setSelection(null);
    setDetail(null);
    setCopyStatus('');
    setView(previous => previous.top === 0 ? previous : { ...previous, top: 0 });
    if (observed.columnSignature !== columnSignature) setWidths({});
  }
  useLayoutEffect(() => { if (grid.current) grid.current.scrollTop = 0; }, [result]);
  useEffect(() => { if (!active) setDetail(null); }, [active]);

  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const measure = () => {
      const top = element.scrollTop, height = element.clientHeight;
      setView(previous => previous.top === top && previous.height === height ? previous : { top, height });
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    observer?.observe(element);
    if (!observer) window.addEventListener('resize', measure);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      element.removeEventListener('scroll', measure);
    };
  }, []);

  const duplicateColumns = useMemo(() => {
    const seen = new Set<string>(), duplicates = new Set<string>();
    for (const { name } of columns) {
      if (seen.has(name)) duplicates.add(name);
      seen.add(name);
    }
    return duplicates;
  }, [columns]);
  const queryRows = useMemo(() => result.rows.map((values, index) => ({ values, index })), [result.rows]);
  const rows = useMemo(() => displayedResultRows(queryRows, columns, search, sort), [queryRows, columns, search, sort]);
  const layout = useMemo(() => {
    const tracks = columns.map((_, index) => widths[index] ?? COLUMN_WIDTH);
    let right = ROW_NUMBER_WIDTH;
    const positions = tracks.map(width => { const left = right; right += width; return { left, right }; });
    return { positions, style: { '--mysql-grid-columns': [ROW_NUMBER_WIDTH, ...tracks].map(width => width + 'px').join(' '), '--mysql-grid-width': right + 'px' } as CSSProperties };
  }, [columns, widths]);

  const visibleHeight = Math.max(1, view.height - HEADER_HEIGHT);
  const visibleTop = Math.min(view.top, Math.max(0, rows.length * ROW_HEIGHT - visibleHeight));
  const start = Math.max(0, Math.floor(visibleTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((visibleTop + visibleHeight) / ROW_HEIGHT) + OVERSCAN);
  const validSelection = selection && [selection.anchor, selection.cursor].every(point => point.row < rows.length && point.column < columns.length);
  const current = rows.length && columns.length ? (validSelection ? selection : { anchor: { row: 0, column: 0 }, cursor: { row: 0, column: 0 } }) : null;
  const bounds = current && selectionBounds(current);
  const cursor = current?.cursor;
  const cellId = (sourceRow: number, column: number) => uid + '-cell-' + sourceRow + '-' + column;

  function select(point: ResultPoint, extended: boolean) {
    const element = grid.current;
    if (!element) return;
    setSelection({ anchor: extended && current ? current.anchor : point, cursor: point });
    setCopyStatus('');
    element.focus({ preventScroll: true });
    const rowTop = point.row * ROW_HEIGHT;
    if (rowTop < element.scrollTop) element.scrollTop = rowTop;
    else if (rowTop + ROW_HEIGHT > element.scrollTop + element.clientHeight - HEADER_HEIGHT) {
      element.scrollTop = rowTop + ROW_HEIGHT - element.clientHeight + HEADER_HEIGHT;
    }
    const { left, right } = layout.positions[point.column];
    if (left < element.scrollLeft + ROW_NUMBER_WIDTH) element.scrollLeft = left - ROW_NUMBER_WIDTH;
    else if (right > element.scrollLeft + element.clientWidth) element.scrollLeft = Math.min(left - ROW_NUMBER_WIDTH, right - element.clientWidth);
  }

  function openValue(point: ResultPoint) {
    const row = rows[point.row];
    if (row) setDetail({ row: row.index, column: point.column, value: row.values[point.column] });
  }

  function resetRows(column?: number) {
    const point = column === undefined ? undefined : { row: 0, column };
    setSelection(point ? { anchor: point, cursor: point } : null);
    setCopyStatus('');
    setView(previous => previous.top === 0 ? previous : { ...previous, top: 0 });
    if (grid.current) grid.current.scrollTop = 0;
  }

  function sortColumn(column: number) {
    setSort(previous => previous?.column !== column ? { column, direction: 'asc' } : previous.direction === 'asc' ? { column, direction: 'desc' } : null);
    resetRows(column);
    grid.current?.focus({ preventScroll: true });
  }

  function resizeColumn(column: number, width: number) {
    setWidths(previous => ({ ...previous, [column]: clamp(width, 72, 640) }));
  }

  async function copySelection() {
    if (!current) return;
    const copied = await copyText(resultClipboard(rows, current));
    setCopyStatus(copied ? '已复制' : '复制失败');
  }

  function exportRows() {
    const url = URL.createObjectURL(new Blob(['\uFEFF', resultCsv(columns, rows)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mysql-query-result.csv';
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!cursor || event.target !== event.currentTarget) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      void copySelection();
      return;
    }
    if (event.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') sortColumn(cursor.column);
      else resizeColumn(cursor.column, (widths[cursor.column] ?? COLUMN_WIDTH) + (event.key === 'ArrowLeft' ? -16 : 16));
      return;
    }
    const next = { ...cursor };
    switch (event.key) {
      case 'ArrowUp': next.row--; break;
      case 'ArrowDown': next.row++; break;
      case 'ArrowLeft': next.column--; break;
      case 'ArrowRight': next.column++; break;
      case 'Home': next.column = 0; if (event.metaKey || event.ctrlKey) next.row = 0; break;
      case 'End': next.column = columns.length - 1; if (event.metaKey || event.ctrlKey) next.row = rows.length - 1; break;
      case 'Enter': event.preventDefault(); openValue(cursor); return;
      default: return;
    }
    event.preventDefault();
    select({ row: clamp(next.row, 0, rows.length - 1), column: clamp(next.column, 0, columns.length - 1) }, event.shiftKey);
  }

  const focused = cursor && cursor.row >= start && cursor.row < end ? cellId(rows[cursor.row].index, cursor.column) : undefined;
  const detailColumn = detail && columns[detail.column];
  const detailText = detail ? resultCell(detail.value) : '';
  return <>
    <div className="buildr-mysql-grid-tools">
      <Input aria-label="搜索已返回行" placeholder="搜索已返回行" prefix={<SearchOutlined />} size="small" allowClear value={search} onChange={event => {
        setSearch(event.target.value);
        resetRows();
      }} />
      {search.trim() && <span role="status">{rows.length} / {result.rowCount} 行</span>}
      <Button size="small" disabled={!cursor} onClick={() => cursor && openValue(cursor)}>查看值</Button>
      <Button size="small" disabled={!current} onClick={() => void copySelection()}>复制选区</Button>
      <Button size="small" disabled={!columns.length} onClick={exportRows} title="导出当前显示的已返回行">导出 CSV</Button>
      {copyStatus && <span role="status">{copyStatus}</span>}
    </div>
    <div id="mysql-query-results" ref={grid} className="buildr-mysql-result-table buildr-mysql-grid" role="grid" tabIndex={0}
      aria-label="已返回的查询结果" aria-description="方向键移动，Shift 加方向键扩选，Enter 查看完整值，Alt 加左右键调整列宽，Alt 加上下键切换此列排序"
      aria-readonly="true" aria-rowcount={rows.length + 1} aria-colcount={columns.length + 1}
      aria-activedescendant={focused} aria-multiselectable="true" style={layout.style} onKeyDown={onGridKeyDown}>
      <div className="buildr-mysql-grid-header buildr-mysql-grid-track" role="row" aria-rowindex={1}>
        <div className="buildr-mysql-grid-number" role="columnheader" aria-label="结果行号">#</div>
        {columns.map((column, index) => <div key={index} role="columnheader" className="buildr-mysql-grid-heading"
          aria-sort={sort?.column === index ? sort.direction === 'asc' ? 'ascending' : 'descending' : undefined}>
          <button type="button" tabIndex={-1} title={'第 ' + (index + 1) + ' 列 · ' + column.name + ' · ' + column.type}
            aria-label={'按第 ' + (index + 1) + ' 列 ' + column.name + ' 排序'} onClick={() => sortColumn(index)}>
            <span>{column.name || '（无列名）'}{duplicateColumns.has(column.name) && ' · #' + (index + 1)}</span>
            <span aria-hidden="true">{sort?.column === index ? sort.direction === 'asc' ? '↑' : '↓' : '↕'}</span>
          </button>
          <span className="buildr-mysql-grid-resizer" title="拖动调整列宽，双击恢复"
            onPointerDown={event => {
              if (event.button !== 0) return;
              event.preventDefault();
              resize.current = { column: index, start: event.clientX, width: widths[index] ?? COLUMN_WIDTH };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
              const drag = resize.current;
              if (drag?.column === index) resizeColumn(index, drag.width + event.clientX - drag.start);
            }}
            onLostPointerCapture={() => { resize.current = null; }}
            onDoubleClick={() => resizeColumn(index, COLUMN_WIDTH)} />
        </div>)}
      </div>
      <div className="buildr-mysql-grid-body" role="rowgroup" style={{ height: rows.length * ROW_HEIGHT }}>
        {rows.slice(start, end).map((row, offset) => {
          const index = start + offset;
          return <div key={row.index} className="buildr-mysql-grid-row buildr-mysql-grid-track" role="row" aria-rowindex={index + 2} style={{ top: index * ROW_HEIGHT }}>
            <div className="buildr-mysql-grid-number" role="rowheader">{row.index + 1}</div>
            {columns.map((column, col) => {
              const value = row.values[col];
              const isSelected = Boolean(bounds && index >= bounds.firstRow && index <= bounds.lastRow && col >= bounds.firstColumn && col <= bounds.lastColumn);
              const isCurrent = cursor?.row === index && cursor.column === col;
              return <div key={col} role="gridcell" id={cellId(row.index, col)} aria-selected={isSelected} data-cursor={isCurrent || undefined}
                aria-label={value === null ? column.name + '，空值（NULL）' : undefined}>
                <button type="button" tabIndex={-1} className={value === null ? 'buildr-mysql-cell buildr-mysql-null' : 'buildr-mysql-cell'}
                  onMouseDown={event => event.preventDefault()} onClick={event => {
                    const point = { row: index, column: col };
                    select(point, event.shiftKey);
                    if (!event.shiftKey && (event.currentTarget.scrollWidth > event.currentTarget.clientWidth || typeof value === 'string' && /[\r\n]/.test(value))) openValue(point);
                  }}
                  onDoubleClick={event => { if (!event.shiftKey) openValue({ row: index, column: col }); }}>
                  {resultCell(value)}
                </button>
              </div>;
            })}
          </div>;
        })}
      </div>
      {!rows.length && <div className="buildr-mysql-grid-empty" role="status">{queryRows.length ? '已返回的行中没有匹配的数据' : '没有匹配的数据'}</div>}
    </div>
    <DrawerShell active={active} open={Boolean(detailColumn)} title="字段完整值"
      sub={detail && detailColumn && '第 ' + (detail.row + 1) + ' 行 · 第 ' + (detail.column + 1) + ' 列 · ' + detailColumn.name + ' · ' + (detail.value === null ? '空值（NULL）' : detailColumn.type)}
      onClose={() => { setDetail(null); grid.current?.focus({ preventScroll: true }); }} closeAriaLabel="关闭字段完整值"
      rootClassName="buildr-mysql-cell-drawer"
      extra={<CopyButton id="copy-mysql-cell" size="middle" text={detailText} failureMessage="复制失败，可选择正文手动复制。">复制完整值</CopyButton>}>
      <pre id="mysql-cell-full-value" className="buildr-mysql-full-value" aria-label="字段完整值">{detailText}</pre>
    </DrawerShell>
  </>;
});

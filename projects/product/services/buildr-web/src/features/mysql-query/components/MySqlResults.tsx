import { type ReactNode } from 'react';
import { Empty } from 'antd';
import type { MySqlQueryResult } from '../query-types';
import { MySqlResultGrid } from './MySqlResultGrid';

export type DisplayResult = MySqlQueryResult & { label: string; editorSql: string };

type Props = { result: DisplayResult | null; notices?: ReactNode; active?: boolean; busy?: boolean; failed?: boolean };

export function MySqlResults({ result, notices, active = true, busy = false, failed = false }: Props) {
  return <section className="buildr-mysql-result" aria-label="查询结果">
    <div className="buildr-mysql-result-notices">{notices}</div>
    {result ? <>
      <header>
        <strong id="mysql-query-row-count">{result.rowCount} 行</strong>
        <span title={result.label}>{result.label}</span>
        <span title={result.database || '未选择'}>数据库 {result.database || '未选择'}</span>
        <span>{result.elapsedMs} ms</span>
        {result.limitReached && <span>已达本次 {result.rowLimit} 行上限，可能还有更多。</span>}
        {(busy || failed) && <strong role="status">{busy ? '查询运行中' : '本次查询失败'} · 正显示上次成功结果</strong>}
      </header>
      <MySqlResultGrid result={result} active={active} />
      <details><summary>实际执行语句</summary><pre>{result.executedSql}</pre></details>
    </> : <div className="buildr-mysql-result-empty" role="status"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={busy ? '正在运行查询…' : failed ? '本次查询未返回结果' : '运行查询后查看数据'} /></div>}
  </section>;
}

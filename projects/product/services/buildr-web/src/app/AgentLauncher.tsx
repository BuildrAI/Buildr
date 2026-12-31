import {useEffect, useRef, useState, type ReactNode} from 'react';
import {SearchOutlined} from '@ant-design/icons';
import {codeApi} from '../features/code/api/code-api';
import {WORKSPACE_ROOT_REPOSITORY_ID} from '../features/code/code-file-read';
import {repositorySearchQuery} from '../features/workspace/components/repository-search-query';
import {launcherAddress} from './work-area';
import './agent-launcher.css';

export function AgentLauncher({workspaceId, hint, openFile, children}: {
  workspaceId: string | null; hint: string; openFile(path: string): void; children: ReactNode;
}) {
  const [value, setValue] = useState('');
  const address = launcherAddress(value);
  const query = address === undefined ? repositorySearchQuery(value) : '';
  const [result, setResult] = useState<{query: string; paths: string[]; error?: string}>();
  const [index, select] = useState(0);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!workspaceId || !query) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = await codeApi.search(workspaceId, {repositoryId: WORKSPACE_ROOT_REPOSITORY_ID, query, mode: 'name'}, controller.signal);
        if (!controller.signal.aborted) setResult({query, paths: data.matches.slice(0, 10).map(match => match.path)});
      } catch {
        if (!controller.signal.aborted) setResult({query, paths: [], error: '搜索失败，请重新输入或打开资源管理器。'});
      }
    }, 250);
    return () => {clearTimeout(timer); controller.abort();};
  }, [workspaceId, query]);
  const paths = result?.query === query ? result.paths : [];
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    results.current?.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
  }, [index, result]);
  const message = address === null ? '请输入不含账号密码的完整 HTTP 或 HTTPS 地址。'
    : !workspaceId ? hint : !value.trim() ? '' : !query ? '至少输入两个非空字符。'
    : result?.query !== query ? '正在搜索…' : result.error || (paths.length ? '' : '未找到匹配的文件');
  return <div className="agent-launcher"><div>
    <label><SearchOutlined/><input autoFocus type="search" aria-label="搜索文件或输入 URL" placeholder="搜索文件或输入 URL" value={value}
      onChange={e => {setValue(e.target.value); select(0); if (query !== repositorySearchQuery(e.target.value)) setResult(undefined);}}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') {
          if (address) link.current?.click();
          else if (paths[index]) openFile(paths[index]);
        } else if (paths.length && ['ArrowDown','ArrowUp'].includes(e.key)) {
          e.preventDefault();
          select((index + (e.key === 'ArrowDown' ? 1 : -1) + paths.length) % paths.length);
        }
      }}/></label>
    <div className="agent-launcher-results" ref={results}>
    {address ? <a ref={link} href={address} target="_blank" rel="noopener noreferrer">在浏览器打开 ↗ {address}</a>
      : message ? <p role="status">{message}</p> : paths.map((path, i) => <button key={path} type="button" title={path}
        aria-current={i === index} onClick={() => openFile(path)}>{path}</button>)}
    </div>
    <h3>打开</h3>{children}
  </div></div>;
}

import type { CodeExplorerNotice } from './components/CodeExplorerNotices';

export type CodeExplorerNoticeInput = {
  updateDiagnostics: string[];
  readDiagnostics: string[];
  sourceDiagnostics: string[];
  searchDiagnostics: string[];
  directoryDiagnostics: string[];
};

export function codeExplorerNoticesForMode(
  browseMode: 'workspace' | 'repositories',
  input: CodeExplorerNoticeInput,
): CodeExplorerNotice[] {
  const scoped: CodeExplorerNotice[] = [
    { kind: 'search', title: '部分搜索范围未完整读取', details: input.searchDiagnostics },
    { kind: 'directories', title: '部分目录暂不可读取', details: input.directoryDiagnostics },
  ];
  if (browseMode === 'workspace') return scoped;
  return [
    { kind: 'updates', title: '自动更新暂时中断', details: input.updateDiagnostics },
    { kind: 'status', title: '代码状态暂未更新', details: input.readDiagnostics },
    { kind: 'sources', title: '部分来源信息未能确认', details: input.sourceDiagnostics },
    ...scoped,
  ];
}

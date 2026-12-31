import path from 'node:path';
import { readBoundedText } from '../../task/materials/application/task-project-document-reader.ts';

const workbenchMaterialRoot = '.buildr/local/artifacts/';
export const workbenchMaterialId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export type WorkMaterialFormat = 'markdown' | 'sql' | 'text';
export type WorkMaterial = {
  id: string;
  workspaceId: string;
  label: string;
  description?: string;
  format: WorkMaterialFormat;
};
export type StoredWorkMaterial = WorkMaterial & { path: string };
export type ResolveMaterialWorkspace = (workspaceId: string) => string;

export function materialError(code: string, message: string, status = 400) {
  return Object.assign(new Error(message), { code: 'development_workbench_material_' + code, status });
}

export function materialPath(relative: unknown): { path: string; format: WorkMaterialFormat } {
  if (typeof relative !== 'string' || relative.length > 1024
    || !relative.startsWith(workbenchMaterialRoot) || /[\\:\u0000-\u001f\u007f]/u.test(relative)
    || relative.slice(workbenchMaterialRoot.length).split('/').some(segment => !segment || segment.startsWith('.') || segment === 'node_modules')) {
    throw materialError('path_forbidden', '请选择工作空间 .buildr/local/artifacts/ 内的相对资料路径。');
  }
  switch (path.posix.extname(relative).toLowerCase()) {
    case '.md': case '.markdown': return { path: relative, format: 'markdown' };
    case '.sql': return { path: relative, format: 'sql' };
    case '.txt': return { path: relative, format: 'text' };
    default: throw materialError('type_forbidden', '工作台支持 Markdown、SQL 和 .txt 文本资料。');
  }
}

export function materialMetadata({ id, workspaceId, label, description, format }: StoredWorkMaterial): WorkMaterial {
  return { id, workspaceId, label, ...(description ? { description } : {}), format };
}

export function readWorkMaterial(material: StoredWorkMaterial, resolveWorkspace: ResolveMaterialWorkspace) {
  const { format } = materialPath(material.path);
  if (format !== material.format) throw materialError('type_forbidden', '资料关联中的文件类型无效。');
  // Resolve from the persisted association on every read. The request never
  // supplies a workspace root, path or alternate source for preview.
  const root = resolveWorkspace(material.workspaceId);
  let document;
  try {
    document = readBoundedText(root, material.path, undefined, { requireRootProof: true });
  } catch {
    throw materialError('unreadable', '资料须为工作空间资料目录内无符号链接、512 KiB 以内的 UTF-8 普通文件。', 409);
  }
  if (!document.exists) throw materialError('missing', '原资料文件当前不存在，请核对工作空间中的资料。', 404);
  return { ...materialMetadata(material), content: document.content! };
}

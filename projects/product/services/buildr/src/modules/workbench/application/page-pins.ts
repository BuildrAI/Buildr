import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from '../../../infrastructure/filesystem/atomic-files.ts';
import { withExclusiveFileLock } from '../../../infrastructure/filesystem/exclusive-file-lock.ts';
import { isWorkspaceId } from '../../workspace/domain/workspace.ts';
import type { WorkbenchPagePinsResponse, WorkbenchPagePinsWriteRequest } from '../../../../build/generated/workbench-dto.ts';

const schemaVersion = 'buildr.workspace-page-pins/v1';
const projectRoute = /^(?:projects|knowledge\/project)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/;
export const pagePinRoutePattern = '^(?:overview|workspace-overview|projects|services|repositories|connection-skills|skills|articles|tasks|code/(?:explorer|source-control)|(?:projects|knowledge/project)/[A-Za-z0-9][A-Za-z0-9._-]*)$';
const pagePinRoute = new RegExp(pagePinRoutePattern);
const savedRevision = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

type Profile = { profile: 'development' | 'released' | 'desktop'; dataRoot: string };

function fileFor(profile: Profile | null, workspaceId: string): string {
  if (!profile || !['development', 'released', 'desktop'].includes(profile.profile) || typeof profile.dataRoot !== 'string' || !path.isAbsolute(profile.dataRoot) || !isWorkspaceId(workspaceId)) {
    throw Object.assign(new Error('当前 Buildr 本机配置无法保存页面固定偏好。'), { code: 'page_pins_profile_unavailable', status: 409 });
  }
  return path.join(profile.dataRoot, 'page-pins', profile.profile, workspaceId.toLowerCase() + '.json');
}

/** Project detail and project knowledge represent the same page tab. */
function pageIdentity(route: string): string {
  const project = route.match(projectRoute)?.[1];
  return project ? 'project:' + project : route;
}

function validItems(items: unknown): items is WorkbenchPagePinsResponse['items'] {
  if (!Array.isArray(items) || items.length > 256) return false;
  const keys = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Object.keys(item).some(field => !['route', 'open', 'title'].includes(field))
      || typeof item.route !== 'string' || item.route.length > 256 || !pagePinRoute.test(item.route) || item.route === 'projects/new'
      || typeof item.open !== 'boolean'
      || (item.title !== undefined && (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 200 || !projectRoute.test(item.route)))) return false;
    const key = pageIdentity(item.route);
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

function readPins(file: string): WorkbenchPagePinsResponse {
  try {
    if (!lstatSync(file).isFile()) throw new Error('Unexpected preference file type.');
    const value = JSON.parse(readFileSync(file, 'utf8')) as WorkbenchPagePinsResponse;
    if (value?.schemaVersion !== schemaVersion || typeof value.revision !== 'string' || !savedRevision.test(value.revision) || !validItems(value.items)) {
      throw new Error('Unexpected preference data.');
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion, revision: null, items: [] };
    throw Object.assign(new Error('页面固定偏好暂时无法读取。', { cause: error }), { code: 'page_pins_store_invalid', status: 409 });
  }
}

export function inspectPagePins(profile: Profile | null, workspaceId: string): WorkbenchPagePinsResponse {
  return readPins(fileFor(profile, workspaceId));
}

export function writePagePins(profile: Profile | null, workspaceId: string, input: WorkbenchPagePinsWriteRequest): WorkbenchPagePinsResponse {
  if (!validItems(input.items)) {
    throw Object.assign(new Error('页面固定偏好包含无效或重复页面。'), { code: 'page_pins_input_invalid', status: 400 });
  }
  const file = fileFor(profile, workspaceId);
  return withExclusiveFileLock(file + '.lock', file, (): WorkbenchPagePinsResponse => {
    const current = readPins(file);
    if (input.expectedRevision !== current.revision) {
      throw Object.assign(new Error('页面固定偏好已在其他窗口更新，请重试。'), { code: 'page_pins_conflict', status: 409 });
    }
    if (current.revision && JSON.stringify(current.items) === JSON.stringify(input.items)) return current;
    // Keep an initialized empty list so a legacy window cannot resurrect removed pins.
    const next = { schemaVersion, revision: randomUUID(), items: input.items } as const;
    atomicWriteJson(file, next, { mode: 0o600 });
    return next;
  });
}

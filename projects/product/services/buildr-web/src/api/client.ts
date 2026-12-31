import type { SessionAdapter } from './LocalSessionAdapter.ts';

import { createApiClient as createLocalApiClient } from '../../../buildr-harness-web/src/http.ts';
export type { ApiError, ApiClient, WorkspaceDocument } from '../../../buildr-harness-web/src/http.ts';

function scopedResource(resource: string, options: { getWorkspaceId: () => string | null }): string {
  const workspaceId = options.getWorkspaceId();
  if (!workspaceId || !resource.startsWith('/api/v1/')) return resource;
  if (
    resource.split('?', 1)[0] === '/api/v1/plans' ||
    resource === '/api/v1/workspaces' ||
    resource.startsWith('/api/v1/workspaces/') ||
    resource === '/api/v1/release-awareness' ||
    resource === '/api/v1/development/status' ||
    resource.startsWith('/api/v1/development-workbench/') ||
    // The resident Bot owns the outbox receipts even after the user switches workspaces.
    resource.split('?', 1)[0] === '/api/v1/agent-bot-v2/instances' ||
    resource.startsWith('/api/v1/agent-bot-v2/instances/') ||
    resource.startsWith('/api/v1/app/') ||
    resource.startsWith('/api/v1/update/') ||
    resource.startsWith('/api/v1/installation/') ||
    resource === '/api/v1/prompts/workspace-create' ||
    resource === '/api/v1/conversation-file'
  ) {
    return resource;
  }
  if (resource === '/api/v1/workspace') {
    return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;
  }
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}${resource.slice('/api/v1'.length)}`;
}

export function createApiClient(options: { sessionAdapter: SessionAdapter; getWorkspaceId: () => string | null }) {
  const client = createLocalApiClient(options);
  return (resource: string, init?: RequestInit) => client(scopedResource(resource, options), init);
}

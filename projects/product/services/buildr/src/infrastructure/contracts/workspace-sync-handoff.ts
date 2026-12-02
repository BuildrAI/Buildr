const text = { type: 'string' };
const optionalText = { type: ['string', 'null'] };
const paths = { type: 'array', items: text };

function object(properties: Record<string, unknown>, optional: string[] = []) {
  return { type: 'object', properties, required: Object.keys(properties).filter(key => !optional.includes(key)), additionalProperties: false };
}

export const syncGitHandoffSchema = object({
  schemaVersion: { const: 'buildr.workspace-sync-handoff/v1' },
  updateId: text,
  workspace: object({ id: optionalText, rootPath: text }),
  source: object({ entry: { enum: ['cli', 'workspace-preparation'] }, productRoot: text, resourceSet: optionalText }),
  actions: { type: 'array', items: object({
    actionId: text,
    kind: { enum: ['resolve-operation', 'inspect', 'closeout', 'review-upstream', 'preserve-existing'] },
    location: text, worktreeId: optionalText, branch: optionalText, head: optionalText, upstream: optionalText, upstreamHead: optionalText,
    paths, files: { type: 'array', items: object({ path: text, state: text, digest: text }) },
    existing: { type: 'array', items: object({ path: text, state: text }) },
    operations: paths, conflicts: paths, unclassified: paths, skipped: paths,
  }) },
  truncated: { type: 'boolean' },
}, ['truncated']);

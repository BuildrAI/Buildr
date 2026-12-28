export const instancesPath = '/api/v1/agent-bot-v2/instances';
export function validInstance(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}
export function assistantScope(profile: string, id: string) {
  if (id && !validInstance(id)) throw Error('助手标识无效。');
  const suffix = id ? `:v2:${id}` : '';
  return {
    id,
    profile: profile + suffix,
    suffix,
    endpoint: id ? `${instancesPath}/${id}/` : '/api/v1/development-workbench/',
    prefs: 'buildr.assistant.choices:' + profile + suffix,
  };
}

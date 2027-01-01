type Registration = {
  rootPath: string;
  status: string;
  workspace?: { id?: string; name?: string; description?: string } | null;
};

// A disconnected root may have no readable identity. Its last known ID
// can invalidate an old entry, never grant access or reveal a local path.
export function assistantDirectory() {
  let known = new Map<string, string>();
  return (entries: Registration[]) => {
    const next = new Map<string, string>();
    const catalog: Record<string, { name: string; description?: string } | null> = Object.create(null);
    for (const {rootPath, status, workspace} of entries) {
      const id = workspace?.id || known.get(rootPath);
      if (!id) continue;
      next.set(rootPath, id);
      if (status === 'ready' && workspace?.id) {
        catalog[id] = { name: workspace.name || id, description: workspace.description?.slice(0, 240) };
      } else if (!Object.hasOwn(catalog, id)) catalog[id] = null;
    }
    known = next;
    return catalog;
  };
}

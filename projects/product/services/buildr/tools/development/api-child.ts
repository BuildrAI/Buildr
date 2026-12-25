import { createRuntime, runtimeProvide, stopRuntime } from '../../src/bootstrap/runtime.ts';
import { WORKSPACE_APPLICATION } from '../../src/modules/workspace/module.ts';
import { createLocalWorkspaceServer } from '../../src/web/http/server.ts';
import { AGENT_SERVICE_APPLICATION } from '../../src/modules/agent-service/module.ts';

// No CLI startup, registry mutation, scheduled maintenance or instance receipt.
if (!process.send) throw Error('missing development owner');
process.once('message', async ({ productIdentity, webProfile, sessionToken, gate }: any) => {
  const runtime = createRuntime();
  const workspace = runtimeProvide(runtime, WORKSPACE_APPLICATION);
  const api = createLocalWorkspaceServer(runtime, {
    productIdentity,
    webProfile,
    port: 0,
    ensureRegisteredTarget: () => null,
    resolveRegisteredWorkspace: workspace.resolveRegisteredWorkspace,
    apiChild: { sessionToken, gate },
    beforeShutdown: async () => {
      await runtimeProvide(runtime, AGENT_SERVICE_APPLICATION).close();
      await stopRuntime(runtime);
    },
  });
  const { url } = await api.ready;
  process.once('disconnect', () => {
    void api.shutdown().then(() => process.exit(0));
  });
  if (!process.connected) await api.shutdown();
  else process.send!({ url, id: process.env.BUILDR_DEV_SNAPSHOT_ID });
});

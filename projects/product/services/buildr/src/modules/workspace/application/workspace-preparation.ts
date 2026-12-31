import { ensurePackageResources, readResourceAdoption, adoptPackageResources, sharedResourcesRoot } from '../../../infrastructure/product-resources/shared-resources.ts';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnCommand } from '../../../infrastructure/process.ts';
import { currentProductInvocation } from '../../../infrastructure/product-invocation/index.ts';
import { boundedSyncGitHandoff, syncGitSummary, type SyncGitHandoff, type SyncGitRepository } from '../../../infrastructure/git/workspace-git-observation.ts';
import { detectManagedRuntimeAdapters } from '../../agent-assets/application/runtime-selection.ts';
import { ephemeralWorkspaceRootReason } from './workspace-command-application.ts';

export type { WorkspacePreparation } from '../persistence/workspace-preparation-store.ts';
import { createWorkspacePreparationStore, type WorkspacePreparation } from '../persistence/workspace-preparation-store.ts';
const fail = (code: string, message: string) => Object.assign(new Error(message), { code, status: 409 });
/**
 * Shared resources are capability inputs. An unidentified directory (manifest
 * missing or damaged) is rebuilt from the current installation; foreign content
 * keeps its place and is reported with a path instead of a raw filesystem error.
 */
function currentSharedResourceSet() {
  try { return ensurePackageResources(); }
  catch (error: any) {
    const message = error?.code === 'shared_resources_foreign_content'
      ? error.message
      : `共享资源目录 ${sharedResourcesRoot()} 尚未准备完成。已保留现有内容，可以重试；若多次失败，请查看详情后按提示处理。`;
    throw Object.assign(fail('workspace_resources_unavailable', message), { diagnostic: error?.message ?? String(error) });
  }
}
export function createWorkspacePreparation(runtime: any, options: { spawnProcess?: typeof spawnCommand } = {}) {
  const running = new Map<string, Promise<void>>();
  let refreshBatch: Promise<void> | undefined;
  const alive = (pid: number) => { if (!Number.isSafeInteger(pid) || pid < 1) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
  const store=createWorkspacePreparationStore(path.join(path.dirname(runtime.registryRepository.workspaceRegistryPath()),'workspace-preparations'));
  const write=store.write;
  function read(id:string):WorkspacePreparation {
    const value=store.read(id);
    if(value.status==='preparing'&&!running.has(id)&&!alive(value.ownerPid!))return {...value,status:'failed',error:'上次准备已中断，可以重试。'};
    return value;
  }
  function identity(root: string) { const stat = fs.statSync(root); if (!stat.isDirectory()) throw fail('workspace_directory_invalid', '请选择本机目录。'); return `${stat.dev}:${stat.ino}`; }
  function select(root: string) {
    root = fs.realpathSync(root);
    if (runtime.registryRepository.isSharedRegistryScope() && ephemeralWorkspaceRootReason(root)) throw fail('workspace_registry_ephemeral_root', '请选择需要长期保留的本机目录。');
    const registered = runtime.listRegisteredWorkspaces().workspaces.find((entry: any) => entry.rootPath === root);
    const known = store.list().find(entry=>entry.rootPath===root&&entry.directoryIdentity===identity(root));
    if (known) {
      const observed = read(known.id);
      if (observed.status === 'preparing') return observed;
      // Completed preparation is not proof of a current registry entry.
      return write({ ...observed, status: 'selected', error: null, details: undefined, customizations: undefined, ownerPid: undefined, resourceSet: undefined, gitNotice: undefined, snapshotPendingGit: undefined, gitHandoff: undefined }, observed.revision);
    }
    return write({ id: randomUUID(), revision: 0, rootPath: root, directoryIdentity: identity(root), name: registered?.workspace?.name || path.basename(root), workspaceId: registered?.workspace?.id || null, status: 'selected', error: null, updatedAt: '' }, null);
  }
  // Shared resources are capability inputs, not the authority for opening a Workspace.
  // Refresh only generated local entries; source updates remain with their existing owner.
  function refreshResourceProjection(root: string) {
    try {
      const resources = currentSharedResourceSet();
      const adopted = readResourceAdoption(root);
      if (adopted?.resourceSet === resources.id && adopted.ready) return { status: 'current' };
      for (const adapter of detectManagedRuntimeAdapters(root)) {
        const rendered = runtime.renderRuntime(null, ['--adapter', adapter, '--target', root, '--product-skill'], { productSkill: true, guardWorkspaceGit: true });
        if (rendered.gitBlocked) return { status: 'failed', message: '派生入口涉及待处理的 Git 工作树。' };
      }
      adoptPackageResources(root, true, resources.id);
      return { status: 'refreshed' };
    } catch (error: any) {
      return { status: 'failed', message: error.message };
    }
  }
  async function prepareRoot(root: string, expectedWorkspaceId: string | null, name: string, keep: Array<{id:string;integrity:string}> = [], reuseReady = false) {
    if (fs.realpathSync(root) !== root) throw fail('workspace_directory_changed', '工作目录路径已变化，请重新选择。');
    for (const relative of ['.buildr', '.buildr/local', 'skills', 'components', 'commands', 'projects']) {
      const stat = fs.lstatSync(path.join(root, relative), { throwIfNoEntry: false });
      if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw fail('workspace_directory_invalid', `目录 ${relative} 无法安全使用，已有内容已保留。`);
    }
    for (const relative of ['AGENTS.md','.buildr/workspace.yml','skills/manifest.yml','components/manifest.yml','commands/manifest.yml']) { const stat=fs.lstatSync(path.join(root,relative),{throwIfNoEntry:false}); if(stat&&(!stat.isFile()||stat.isSymbolicLink()))throw fail('workspace_directory_invalid',`文件 ${relative} 无法安全使用，已有内容已保留。`); }
    const lock=store.acquire(root);
    try { return await prepareRootUnlocked(root, expectedWorkspaceId, name, keep, reuseReady); }
    finally { store.release(lock); }
  }
  async function prepareRootUnlocked(root: string, expectedWorkspaceId: string | null, name: string, keep: Array<{id:string;integrity:string}> = [], reuseReady = false) {
    const metadata = path.join(root, '.buildr/workspace.yml');
    let initialized = false;
    if (fs.existsSync(metadata)) {
      const record = runtime.readWorkspaceRecord(root);
      if (expectedWorkspaceId && record.workspace.id !== expectedWorkspaceId) throw fail('workspace_identity_conflict', '目录中的工作空间身份已变化。');
      runtime.canonicalWorkspaceManagementIdentity(root);
      runtime.ensureRegisteredTarget(root);
      const selfBootstrap=runtime.readComponentsManifestForWrite(root).components.some((entry:any)=>entry.id==='buildr-self-bootstrap'&&entry.enabled!==false&&entry.state!=='uninstalled');
      if(selfBootstrap) {
        const adopted=readResourceAdoption(root);
        if(adopted?.ready) { const refresh=refreshResourceProjection(root); if(refresh.status==='failed')throw fail('workspace_resource_projection_failed',`本机技能入口尚未刷新，其他工作可继续。${refresh.message}`); return {workspaceId:record.workspace.id,name:record.workspace.name}; }
        throw fail('workspace_self_bootstrap_owned','此 Buildr 开发工作空间需要由自身维护程序更新，当前目录已保留。');
      }
      // Re-adding a ready directory is registration, not an explicit full update.
      // Keep the existing recovery path if current assets need repair or adoption.
      const adopted = readResourceAdoption(root);
      if (reuseReady && !keep.length && adopted?.ready && adopted.resourceSet === currentSharedResourceSet().id) {
        const findings = runtime.syncPackageBuiltins(root, { checkOnly: true }).findings;
        const needsRecovery = findings.some((item: any) => item.converge || ['modified', 'missing', 'blocked', 'invalid'].includes(item.status))
          || runtime.packageComponentsStatus(root).components.some((item: any) => ['modified', 'missing', 'blocked', 'invalid'].includes(item.status));
        if (!needsRecovery) {
          const registered = runtime.listRegisteredWorkspaces().workspaces.some((entry: any) => entry.rootPath === root && entry.workspace?.id === record.workspace.id && entry.registryScope !== 'shared');
          return { workspaceId: record.workspace.id, name: record.workspace.name, ...(registered ? {} : { status: 'removed' }) };
        }
      }
      initialized = true;
    } else if (expectedWorkspaceId) throw fail('workspace_identity_conflict', '已登记工作空间的身份文件已不存在，未重新初始化。');
    if (keep.length) runtime.keepPackageCustomizations(root,keep);
    const invocation = currentProductInvocation();
    let gitNotice: string | undefined;
    let gitDetails: string | undefined;
    let gitHandoff: SyncGitHandoff | undefined;
    const run = async (args: string[]) => {
      const result = await (options.spawnProcess || spawnCommand)(invocation.command, [...invocation.argsPrefix, ...args], { cwd: root });
      if (args[0] === 'sync') {
        let report;
        try { report = JSON.parse(String(result.stdout)); } catch { /* Normal command failure uses its existing diagnostic. */ }
        if (report?.schemaVersion === 'buildr.workspace-sync/v1' && report.targetRoot === root) {
          if (report.handoff?.workspace?.rootPath === root && Array.isArray(report.handoff.actions) && report.handoff.actions.length) {
            gitHandoff = boundedSyncGitHandoff(report.handoff);
          }
          const label = report.assets === 'updated' ? '资产已更新' : report.assets === 'partial' ? '资产部分更新' : '资产更新已跳过';
          if (report.git === 'pending' || report.assets !== 'updated') {
            gitNotice = label + '，仓库待处理。';
            gitDetails = report.repositories.map((repository: SyncGitRepository) => syncGitSummary(repository)).join('\n').slice(0, 4000);
          }
          if (report.assets !== 'updated') return false;
        }
      }
      if (!result.ok) {
        const diagnostic=String(result.stderr || result.stdout || result.error || '').slice(-6000);
        const message=/EACCES|EPERM|permission denied/i.test(diagnostic)?'目录暂时无法写入，请确认目录权限后重试。':/ENOSPC/.test(diagnostic)?'磁盘空间不足，释放空间后重试。':/projection.*(?:conflict|modified)|owned.*modified/i.test(diagnostic)?'发现本地修改，已有内容已保留。检查差异后重试。':'工作空间尚未准备完成。已完成的内容会保留，可以重试。';
        throw Object.assign(fail('workspace_preparation_failed',message),{diagnostic});
      }
      return true;
    };
    let pendingGit = false;
    if (!initialized) await run(['init', '--target', root, '--name', name, '--description', '与智能体共同工作的本机目录。']);
    else {
      const adapters = detectManagedRuntimeAdapters(root);
      const [first = 'agents-standard', ...others] = adapters;
      pendingGit = !await run(['sync', '--adapter', first, '--target', root, '--origin', 'workspace-preparation', '--json']);
      if (!pendingGit) for (const adapter of others) {
        const rendered = runtime.renderRuntime(null, ['--adapter', adapter, '--target', root, '--product-skill'], { productSkill: true, guardWorkspaceGit: true });
        if (rendered.gitBlocked) {
          pendingGit = true;
          gitNotice = '资产已更新，部分派生入口涉及待处理的 Git 工作树。';
        }
      }
    }
    const conflicts = pendingGit ? [] : runtime.syncPackageBuiltins(root,{checkOnly:true}).findings.filter((item:any)=>['skill','contract'].includes(item.type)&&!item.component&&item.status==='modified');
    if (conflicts.length) throw Object.assign(fail('workspace_customizations_pending','工作空间保留了本地定制，请确认保留当前定制后继续。'), {customizations:conflicts.map((item:any)=>({id:item.id,integrity:item.liveIntegrity}))});
    const components = pendingGit ? [] : runtime.packageComponentsStatus(root).components.filter((item:any)=>['modified','missing','blocked','invalid'].includes(item.status));
    if (components.length) throw fail('workspace_components_pending',`部分工作内容尚未准备完成：${components.map((item:any)=>item.id).join('、')}。已有内容已保留，恢复后重试。`);
    const record = runtime.readWorkspaceRecord(root);
    const registered=runtime.listRegisteredWorkspaces().workspaces.some((entry:any)=>entry.rootPath===root&&entry.workspace?.id===record.workspace.id&&entry.registryScope!=='shared');
    return { workspaceId: record.workspace.id, name: record.workspace.name,
      ...(registered?{}:{status:'removed'}), ...(gitNotice ? {gitNotice, details:gitDetails} : {}), ...(gitHandoff ? {gitHandoff} : {}), ...(pendingGit ? {pendingGit} : {}) };
  }
  function start(input: any, after: Promise<void> = Promise.resolve(), resourceSet?: string) {
    if (!input || Object.keys(input).some(key => !['id','revision','name','keepCustomizations'].includes(key)) || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 160) throw fail('workspace_preparation_input_invalid', '请确认工作空间名称和目录。');
    const before = read(input.id);
    if (before.revision !== input.revision || before.status === 'preparing' || running.has(before.id)) throw fail('workspace_preparation_conflict', '准备正在进行或状态已变化。');
    if (identity(before.rootPath) !== before.directoryIdentity) throw fail('workspace_directory_changed', '所选目录已被替换，请重新选择。');
    const value = write({ ...before, name: input.name.trim(), ownerPid: process.pid, status: 'preparing', error: null, resourceSet }, before.revision);
    const completion = new Promise<void>(resolve => setImmediate(() => { void (async () => {
      await after;
      try {
        if (resourceSet) {
          if (identity(value.rootPath) !== value.directoryIdentity) throw fail('workspace_directory_changed','工作目录已变化，未执行后台刷新。');
          const current = runtime.listRegisteredWorkspaces().workspaces.find((entry:any) => entry.rootPath === value.rootPath && entry.workspace?.id === value.workspaceId && entry.registryScope !== 'shared');
          if (!current) throw fail('workspace_unregistered','目录已移除或身份已变化，未执行后台刷新。');
          runtime.assertWorkspaceManagementAccess(value.rootPath);
        }
        const {pendingGit, ...result} = await prepareRoot(value.rootPath, value.workspaceId, value.name, input.keepCustomizations === true ? value.customizations || [] : [], true);
        if (result.status === 'removed') throw fail('workspace_unregistered','此目录已从列表移除，已准备的内容会保留。');
        write({ ...value, ...result, snapshotPendingGit: pendingGit, status: 'ready' }, value.revision); }
      catch (error: any) { try { write({ ...value, status: 'failed', error: error.message, details: error.diagnostic || '', customizations: error.customizations || [] }, value.revision); } catch {} }
      finally { running.delete(value.id); resolve(); }
    })(); }));
    running.set(value.id, completion);
    return value;
  }
  // Called only by the verified development host after HTTP readiness. The
  // existing preparation store owns observations; no second update ledger.
  function refreshPreparedWorkspaces(): Promise<void> {
    if (refreshBatch) return refreshBatch;
    refreshBatch = (async () => {
      const target = currentSharedResourceSet().id;
      let tail = Promise.resolve();
      for (const entry of runtime.listRegisteredWorkspaces().workspaces) {
        try {
          if (entry.registryScope === 'shared' || entry.status !== 'ready' || !entry.workspace?.id) continue;
          const root = fs.realpathSync(entry.rootPath);
          const adopted = readResourceAdoption(root);
          if (!adopted?.ready || adopted.resourceSet === target) continue;
          runtime.assertWorkspaceManagementAccess(root);
          if (runtime.readComponentsManifestForWrite(root).components.some((item:any) => item.id === 'buildr-self-bootstrap' && item.enabled !== false && item.state !== 'uninstalled')) continue;
          const prior = store.list().find(item => item.rootPath === root && item.directoryIdentity === identity(root));
          if ((prior?.status === 'failed' || prior?.snapshotPendingGit) && prior.resourceSet === target) continue;
          if (prior?.status === 'preparing' && (running.has(prior.id) || alive(prior.ownerPid!))) continue;
          const selected = select(root);
          const launched = start({id:selected.id, revision:selected.revision, name:selected.name}, tail, target);
          tail = running.get(launched.id)!;
        } catch (error:any) {
          console.warn('工作空间后台刷新未开始，其他空间继续：', entry.rootPath, error.message);
        }
      }
      await tail;
    })().finally(() => { refreshBatch = undefined; });
    return refreshBatch;
  }
  type WorkspaceOpenResult = Omit<WorkspacePreparation, 'ownerPid' | 'directoryIdentity' | 'snapshotPendingGit'> | {
    ready: true;
    workspaceId: string;
    resourceRefresh?: ReturnType<typeof refreshResourceProjection>;
    gitHandoff?: SyncGitHandoff;
  };

  function prepareWorkspaceForOpen(id: string): WorkspaceOpenResult {
    const resolved = runtime.resolveRegisteredWorkspace(id);
    const entry = runtime.listRegisteredWorkspaces().workspaces.find((entry: any) => entry.workspace?.id === id);
    // Opening a shared workspace is navigation, not a transfer of management
    // ownership or permission to refresh its assets from candidate code.
    if (entry?.registryScope === 'shared') return { ready: true as const, workspaceId: id };
    const local = entry;
    if (!local) throw fail('workspace_management_channel_conflict', '此目录属于其他管理来源，不能从当前页面更新。');
    runtime.assertWorkspaceManagementAccess(resolved.rootPath);
    const root = fs.realpathSync(resolved.rootPath);
    const observedDirectory = identity(root);
    const prior = store.list().find(item => item.rootPath === root && item.directoryIdentity === observedDirectory);
    const owned = prior?.status === 'preparing' ? prior : undefined;
    const handoff = prior?.gitHandoff?.workspace?.id === id ? { gitHandoff: prior.gitHandoff } : {};
    if (owned) {
      const observed = read(owned.id);
      if (observed.status === 'preparing') { const {ownerPid, directoryIdentity, ...preparation} = observed; return preparation; }
    }
    try {
      if (prior?.status === 'failed' && prior.resourceSet === currentSharedResourceSet().id) {
        const {ownerPid, directoryIdentity, ...preparation} = prior;
        return preparation;
      }
      if (prior?.status === 'ready' && prior.snapshotPendingGit) return { ready:true as const, workspaceId:id, ...handoff };
      const adopted = readResourceAdoption(resolved.rootPath);
      if (adopted?.ready) {
        const refresh = refreshResourceProjection(resolved.rootPath);
        if (refresh.status !== 'failed') return {ready:true, workspaceId:id, resourceRefresh:refresh, ...handoff};
        // A stale manifest can reference shared sources that no longer exist;
        // only a full preparation converges it, so opening falls through there.
      }
    } catch { /* Explicit opening can recover local, rebuildable preparation state. */ }
    // A persisted failure must be reported, not silently retried: unattended
    // callers (registry refresh, page auto-open) would otherwise loop forever.
    // select() resets a known record to 'selected', so check the store first.
    const launched = prior?.status === 'failed' ? read(prior.id)
      : (() => { const selected = select(root); return selected.status === 'preparing' ? selected : start({id:selected.id,revision:selected.revision,name:selected.name}); })();
    const { ownerPid, directoryIdentity, ...preparation } = launched;
    return preparation;
  }
  return { refreshPreparedWorkspaces, prepareWorkspaceForOpen, selectWorkspaceDirectory: select, workspacePreparation: read, prepareSelectedWorkspace: start,
    prepareRegisteredWorkspace: async (entry: {rootPath: string; workspaceId: string | null}, options: {keepCustomizations?:Array<{id:string;integrity:string}>} = {}) => {
      const registry = runtime.listRegisteredWorkspaces();
      const current = registry.workspaces.find((item: any) => item.rootPath === entry.rootPath && item.registryScope !== 'shared');
      if(!current)return {status:'removed'};
      if (current?.status === 'unavailable') throw fail('workspace_directory_unavailable','目录当前不可访问，恢复目录后重试。');
      if (!current || !current.workspace?.id || (entry.workspaceId && current.workspace.id !== entry.workspaceId)) throw fail('workspace_identity_conflict', '登记目录或工作空间身份已变化。');
      const access = runtime.assertWorkspaceManagementAccess(entry.rootPath);
      if (!entry.workspaceId && !access.claimed) throw fail('workspace_identity_conflict', '此前不可用的目录缺少可核实的管理归属。');
      return prepareRoot(entry.rootPath, current.workspace.id, current.workspace.name, options.keepCustomizations);
    } };
}

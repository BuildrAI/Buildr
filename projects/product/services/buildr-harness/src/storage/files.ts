import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export interface StorageUse { complete: boolean; paths: readonly string[]; diagnostic?: string }
export interface StorageCandidate {
  kind: 'cache' | 'runtime' | 'diagnostic' | 'test-artifact' | 'runtime-share' | 'runtime-object' | 'runtime-node' | 'shared-cache' | 'program-package' | 'native-session' | 'native-home' | 'web-bundle'; path: string; ownerRoot: string;
  sizeBytes: number; identity?: string; eligible: boolean; reason: string; boundaryRoot?: string; orphanReclaim?: boolean;
  rootChanged?: number;
  /** Only regenerable cache data with a fresh execution/recovery proof may
   * narrow occupancy to its own subtree; account ownership remains unchanged. */
  useRoot?: string;
  /** Declared regenerable legacy cache: retire without publishing a public copy. */
  retire?: boolean;
  retentionDays?: number; lastPossibleUseAt?: number;
  /** Exact nested Buildr profile, discovered only under a private native HOME. */
  runtimeDataRoot?: string;
  diagnostic?: { provider: string; producerPid?: number; contextId?: string; config?:string; database?:string };
  /** Exact native session identity read from the provider-owned layout. */
  nativeSession?: { provider: 'codex' | 'dsh' | 'claude-code' | 'antigravity'; contextId: string; binding: string; group?: string };
  /** Whole legacy lease home reclaimable only after a complete no-reference proof. */
  nativeHome?: { provider: 'codex' | 'dsh' | 'claude-code' };
}
export interface StorageVersion { identity: string; sizeBytes: number; logicalBytes: number; modified: number; rootChanged: number }
export const storageUseRoot=(item:StorageCandidate)=>item.kind==='cache'&&item.useRoot===item.path?item.path:item.ownerRoot;

/** No file bodies, process environments or command arguments enter the maintenance result. */
export function observeStorageUse(): StorageUse {
  if (process.platform !== 'darwin' || process.getuid === undefined) return { complete: false, paths: [], diagnostic: 'storage_usage_unavailable' };
  try {
    const result = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-u', String(process.getuid()), '-Fpn'], { encoding: 'utf8', timeout: 5000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (result.error || result.status !== 0 || result.stderr.trim()) throw new Error('incomplete_storage_observation');
    const paths = result.stdout.split('\n').filter(line => line.startsWith('n/')).map(line => line.slice(1).replace(/ \(deleted\)$/, ''));
    if (!paths.length) throw new Error('empty_storage_observation');
    return { complete: true, paths };
  } catch { return { complete: false, paths: [], diagnostic: 'storage_usage_unavailable' }; }
}

export function inodeIdentity(stat: Pick<fs.Stats, 'dev' | 'ino'>): string {
  return `${stat.dev}:${stat.ino}`;
}

function fileInode(file: string): string | undefined {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? inodeIdentity(stat) : undefined;
  } catch {
    return undefined;
  }
}

/** Shared inodes belong to a protected runtime: removing another hard link is
 * safe even when XNU reports its path as the open one. */
export function storageInUse(owner: string, use: StorageUse, sharedInodes?: ReadonlySet<string>): boolean {
  if (!use.complete) return true;
  return use.paths.some(file => {
    if (!(file === owner || file.startsWith(owner + path.sep))) return false;
    if (sharedInodes?.size) {
      const inode = fileInode(file);
      if (inode && sharedInodes.has(inode)) return false;
    }
    return true;
  });
}

/** Reject links in every ancestor under the owned root; nested links are never followed. */
export function safeStoragePath(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  try {
    const base = fs.lstatSync(root);
    if (!base.isDirectory() || base.isSymbolicLink()) return false;
    let current = root;
    for (const part of relative.split(path.sep)) {
      current = path.join(current, part);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat || !stat.isDirectory() || stat.isSymbolicLink() || process.getuid && stat.uid !== process.getuid()) return false;
    }
    return true;
  } catch { return false; }
}

export function ownStorageDirectory(directory: string): boolean {
  try {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    return Boolean(stat && stat.isDirectory() && !stat.isSymbolicLink() && (!process.getuid || stat.uid === process.getuid() || (stat.uid === 0 && (stat.mode & 0o1000) !== 0)));
  } catch { return false; }
}

export function ensureStorageDirectory(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || fs.lstatSync(root).isSymbolicLink()) throw new Error('storage_path_unsafe');
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (!fs.existsSync(current)) { try { fs.mkdirSync(current, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; } }
    if (!safeStoragePath(root, current)) throw new Error('storage_path_unsafe');
  }
}

/** Diagnostic files may be individual event segments. Never follow links or remove shared files,
 * except nested user-owned links inside an already verified dead lease home. */
export function safeStorageResource(
  root: string,
  target: string,
  maximumNodes = Infinity,
  options?: { allowNestedSymlinks?: boolean },
): boolean {
  if (!safeStoragePath(root, path.dirname(target))) return false;
  let nodes = 0;
  const walk = (file: string, isRoot: boolean): boolean => {
    if (++nodes > maximumNodes) return false;
    const stat = fs.lstatSync(file);
    if (process.getuid && stat.uid !== process.getuid()) return false;
    if (stat.isSymbolicLink()) return !isRoot && Boolean(options?.allowNestedSymlinks);
    if (stat.isDirectory()) return fs.readdirSync(file).every(name => walk(path.join(file, name), false));
    return stat.isFile() && stat.nlink === 1;
  };
  try { return walk(target, true); } catch { return false; }
}

export const diagnosticVersionByteLimit = 64 * 1024 * 1024;

function sameDiagnosticMetadata(expected: fs.Stats, observed: fs.Stats): boolean {
  return expected.dev === observed.dev && expected.ino === observed.ino &&
    expected.uid === observed.uid && expected.mode === observed.mode && expected.nlink === observed.nlink &&
    expected.size === observed.size && expected.mtimeMs === observed.mtimeMs && expected.ctimeMs === observed.ctimeMs;
}

/** Read only the bounded bytes of an already observed, ordinary diagnostic file. */
function diagnosticFileDigest(file: string, stat: fs.Stats): Buffer {
  if (!stat.isFile() || stat.nlink !== 1 || process.getuid && stat.uid !== process.getuid()) throw new Error('storage_observation_failed');
  const flags = process.platform === 'win32' ? fs.constants.O_RDONLY
    : fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
  const fd = fs.openSync(file, flags);
  try {
    if (!sameDiagnosticMetadata(stat, fs.fstatSync(fd))) throw new Error('storage_observation_failed');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(stat.size + 1, 64 * 1024));
    let remaining = stat.size;
    while (remaining > 0) {
      const read = fs.readSync(fd, buffer, 0, Math.min(remaining, buffer.length), null);
      if (!read) throw new Error('storage_observation_failed');
      hash.update(buffer.subarray(0, read));
      remaining -= read;
    }
    if (fs.readSync(fd, buffer, 0, 1, null) || !sameDiagnosticMetadata(stat, fs.fstatSync(fd)) ||
        !sameDiagnosticMetadata(stat, fs.lstatSync(file))) throw new Error('storage_observation_failed');
    return hash.digest();
  } finally { fs.closeSync(fd); }
}

function versionStorage(directory: string, renamedRootChanged?: number, budget?: { remainingBytes: number }): StorageVersion {
  const hash = createHash('sha256'); let sizeBytes = 0, modified = 0, logicalBytes = 0;
  const root = fs.lstatSync(directory);
  const walk = (file: string, stat: fs.Stats) => {
    // Only the collector's own rename may normalize root ctime; previews include it to detect rewrites.
    // Child read-only files (immutable object views) omit inode ctime so unlinking peer hard-links does not invalidate sibling candidates.
    const entryChanged = file === directory ? renamedRootChanged ?? stat.ctimeMs : stat.isFile() && (stat.mode & 0o222) === 0 ? 0 : stat.ctimeMs;
    hash.update(JSON.stringify([path.relative(directory, file), stat.dev, stat.ino, stat.uid, stat.mode, stat.size, stat.mtimeMs, entryChanged]));
    modified = Math.max(modified, stat.mtimeMs);
    if (stat.isDirectory()) {
      if (budget && process.getuid && stat.uid !== process.getuid()) throw new Error('storage_observation_failed');
      for (const name of fs.readdirSync(file).sort()) {
        const child = path.join(file, name);
        walk(child, fs.lstatSync(child));
      }
      if (budget && !sameDiagnosticMetadata(stat, fs.lstatSync(file))) throw new Error('storage_observation_failed');
    } else {
      sizeBytes += stat.blocks * 512;
      logicalBytes += stat.size;
      if (budget) {
        if (logicalBytes > diagnosticVersionByteLimit || stat.size > budget.remainingBytes) throw new Error('diagnostic_version_budget_exceeded');
        budget.remainingBytes -= stat.size;
        hash.update(diagnosticFileDigest(file, stat));
      }
    }
  };
  walk(directory, root);
  return { identity: hash.digest('hex'), sizeBytes, logicalBytes, modified, rootChanged: root.ctimeMs };
}

export function storageVersion(directory: string, renamedRootChanged?: number): StorageVersion {
  return versionStorage(directory, renamedRootChanged);
}

/** ctime can alias a same-size rewrite even when the mtime is restored.
 * Keep content proof local to diagnostics, with no plaintext in the identity. */
export function diagnosticStorageVersion(directory: string, renamedRootChanged?: number, budget = { remainingBytes: diagnosticVersionByteLimit }): StorageVersion {
  return versionStorage(directory, renamedRootChanged, budget);
}

export function storageCandidate(root: string, kind: StorageCandidate['kind'], directory: string, ownerRoot: string, use: StorageUse, cutoff: number, sharedInodes?: ReadonlySet<string>): StorageCandidate {
  const item: StorageCandidate = { kind, path: directory, ownerRoot, sizeBytes: 0, eligible: false, reason: 'storage_path_unsafe' };
  if (!safeStoragePath(root, directory) || !(ownerRoot === root || safeStoragePath(root, ownerRoot))) return item;
  try {
    const version = storageVersion(directory); Object.assign(item, { identity: version.identity, sizeBytes: version.sizeBytes, rootChanged: version.rootChanged });
    item.reason = !use.complete ? 'storage_usage_unknown' : storageInUse(ownerRoot, use, sharedInodes) ? 'storage_in_use' : version.modified > cutoff ? 'storage_recent' : 'unused_rebuildable';
    item.eligible = item.reason === 'unused_rebuildable';
  } catch { item.reason = 'storage_observation_failed'; }
  return item;
}

/** The caller holds the service storage lock; recheck immediately around the narrow rename. */
export function removeStorageCandidate(root: string, item: StorageCandidate, observe = observeStorageUse, unreferenced: (directory: string) => boolean = () => true, allowedBoundaries?: ReadonlySet<string>, sharedInodes?: () => ReadonlySet<string> | undefined): boolean {
  const boundary = item.boundaryRoot && allowedBoundaries?.has(item.boundaryRoot) ? item.boundaryRoot : root;
  const safe = () => item.kind === 'diagnostic' || item.kind === 'native-session'
    ? safeStorageResource(boundary, item.path)
    : item.kind === 'native-home'
      ? safeStorageResource(boundary, item.path, Infinity, { allowNestedSymlinks: true })
      : safeStoragePath(boundary, item.path);
  if (!item.eligible || !item.identity || !safe() || !unreferenced(item.path) || storageInUse(storageUseRoot(item), observe(), sharedInodes?.())) return false;
  const versionOf = item.kind === 'diagnostic' ? diagnosticStorageVersion : storageVersion;
  if (versionOf(item.path).identity !== item.identity) return false;
  const retired = path.join(path.dirname(item.path), '.reclaim-' + randomUUID());
  fs.renameSync(item.path, retired);
  try {
    const renamedRootChanged = fs.lstatSync(retired).ctimeMs;
    const use = observe(), shared = sharedInodes?.();
    const permitted = unreferenced(retired), version = versionOf(retired, item.rootChanged);
    if (!permitted || !use.complete || storageInUse(storageUseRoot(item), use, shared) || storageInUse(retired, use, shared) ||
        version.identity !== item.identity || version.rootChanged !== renamedRootChanged) {
      if (!fs.existsSync(item.path)) fs.renameSync(retired, item.path);
      return false;
    }
    fs.rmSync(retired, { recursive: true }); return true;
  } catch (error) { if (fs.existsSync(retired) && !fs.existsSync(item.path)) fs.renameSync(retired, item.path); throw error; }
}

/** Rename a bounded set of small diagnostic files, then observe all renamed
 * paths together before unlinking. Every file keeps its own version/dependency
 * checks; system observation is shared rather than spawned twice per file. */
export function removeDiagnosticFileBatch(root: string, items: StorageCandidate[], unreferenced: (item:StorageCandidate)=>boolean,
  observe=observeStorageUse, deadline=Date.now()+3000): string[] {
  return removeSmallResourceBatch(root,items,unreferenced,observe,deadline,'diagnostic');
}

/** A verified SQLite diagnostic and its WAL/SHM form one bounded family.
 * Stage and validate every member before deleting any; main file is last. */
export function removeDiagnosticDatabaseFamily(root:string,items:StorageCandidate[],unreferenced:(item:StorageCandidate)=>boolean,
  observe=observeStorageUse,deadline=Date.now()+3000):string[]{
  const database=items[0]?.diagnostic?.database,config=items[0]?.diagnostic?.config;
  const paths = new Set(items.map(item => item.path));
  if (!database || !config || !paths.has(database) || paths.size !== items.length || items.length > 3 ||
      items.some(item => item.ownerRoot !== config || item.diagnostic?.database !== database ||
        !['', '-wal', '-shm'].some(suffix => item.path === database + suffix))) return [];
  return removeSmallResourceBatch(root,[...items].sort((a,b)=>Number(a.path===database)-Number(b.path===database)),unreferenced,observe,deadline,'diagnostic',database);
}

/** Caller has verified and published each regenerable cache entry. The same
 * before/after observation and per-object identity proof used for diagnostics
 * applies; this grants no authority to classify arbitrary directories. */
export function removeCacheBatch(root:string,items:StorageCandidate[],observe=observeStorageUse,deadline=Date.now()+3000,unreferenced:(item:StorageCandidate)=>boolean=()=>true):string[]{
  return removeSmallResourceBatch(root,items,unreferenced,observe,deadline,'cache');
}

/** Only individually proven, unreferenced native sessions are staged. Native
 * files can be large; they keep the same before/after occupancy and identity
 * proof, and never inherit authority from another candidate kind. */
export function removeNativeSessionBatch(root:string,items:StorageCandidate[],unreferenced:(item:StorageCandidate)=>boolean,
  observe=observeStorageUse,deadline=Date.now()+3000):string[]{
  return removeSmallResourceBatch(root,items,unreferenced,observe,deadline,'native-session');
}

/** Reclaims bounded batches of unreferenced immutable runtime objects while sharing
 * before/after system occupancy and clone-view observations across the batch. */
export function removeRuntimeObjectBatch(
  root: string,
  items: StorageCandidate[],
  unreferenced: (item: StorageCandidate, directory: string) => boolean,
  observe = observeStorageUse,
  deadline = Date.now() + 3000,
  beforeAfterBatch?: () => boolean,
): string[] {
  const remaining = Math.max(0, deadline - Date.now());
  if (!remaining || !items.length) return [];
  const before = observe();
  if (!before.complete) return [];
  const renameDeadline = Date.now() + remaining;
  const payloadName = process.platform === 'win32' ? 'payload.exe' : 'payload';
  const renamed: Array<{ item: StorageCandidate; retired: string; changed: number }> = [];
  const removed: string[] = [];
  const restore = (item: StorageCandidate, retired: string) => {
    if (fs.existsSync(retired) && !fs.existsSync(item.path)) fs.renameSync(retired, item.path);
  };
  try {
    for (const item of items.slice(0, 256)) {
      if (Date.now() > renameDeadline) break;
      try {
        if (item.kind !== 'runtime-object' || !item.eligible || !item.identity || !safeStoragePath(root, item.path) || storageInUse(item.path, before) || !unreferenced(item, item.path)) continue;
        if (storageVersion(item.path).identity !== item.identity) continue;
        const retired = path.join(path.dirname(item.path), '.reclaim-' + randomUUID());
        fs.renameSync(item.path, retired);
        renamed.push({ item, retired, changed: fs.lstatSync(retired).ctimeMs });
      } catch { /* A changed or unavailable object is retained independently. */ }
    }
    if (!renamed.length) return removed;
    const after = observe();
    const batchValid = after.complete && (beforeAfterBatch ? beforeAfterBatch() : true);
    for (const { item, retired, changed } of renamed) {
      try {
        if (!batchValid) { restore(item, retired); continue; }
        const version = storageVersion(retired, item.rootChanged);
        const payload = fs.lstatSync(path.join(retired, payloadName));
        if (
          storageInUse(item.path, after) ||
          storageInUse(retired, after) ||
          !unreferenced(item, retired) ||
          version.identity !== item.identity ||
          version.rootChanged !== changed ||
          !payload.isFile() ||
          payload.isSymbolicLink() ||
          payload.nlink !== 1 ||
          (payload.mode & 0o222) !== 0
        ) {
          restore(item, retired);
          continue;
        }
        fs.rmSync(retired, { recursive: true });
        removed.push(item.path);
      } catch {
        restore(item, retired);
      }
    }
  } finally {
    for (const { item, retired } of renamed) {
      try { restore(item, retired); } catch { /* Keep the renamed directory rather than overwrite a replacement. */ }
    }
  }
  return removed;
}

function removeSmallResourceBatch(root:string,items:StorageCandidate[],unreferenced:(item:StorageCandidate)=>boolean,
  observe:typeof observeStorageUse,deadline:number,kind:'diagnostic'|'cache'|'native-session',database?:string):string[]{
  const remaining=Math.max(0,deadline-Date.now());if(!remaining)return [];
  // System observation has its own subprocess timeout. Charge the file-work
  // budget after it completes, so a slow lsof cannot starve every small batch.
  const before=observe(), renameDeadline=Date.now()+remaining;
  const maxNodes=kind==='cache'?5000:kind==='native-session'?50000:64;
  const beforeBudget = { remainingBytes: diagnosticVersionByteLimit };
  const afterBudget = { remainingBytes: diagnosticVersionByteLimit };
  const versionOf = (file: string, renamedRootChanged?: number, budget = beforeBudget) =>
    kind === 'diagnostic' ? diagnosticStorageVersion(file, renamedRootChanged, budget) : storageVersion(file, renamedRootChanged);
  const renamed:Array<{item:StorageCandidate;retired:string;changed:number}>=[],removed:string[]=[];
  const restore=(item:StorageCandidate,retired:string)=>{if(fs.existsSync(retired)&&!fs.existsSync(item.path))fs.renameSync(retired,item.path);};
  const restoreGroup=(group:string|undefined)=>{if(!group)return;for(const entry of renamed)if(entry.item.nativeSession?.group===group)try{restore(entry.item,entry.retired);}catch{}};
  const ordered=[...items.slice(0,256)].sort((a,b)=>{
    const ga=a.nativeSession?.group??'',gb=b.nativeSession?.group??'';
    if(ga&&ga===gb)return Number(a.path.endsWith('.db'))-Number(b.path.endsWith('.db'));
    return 0;
  });
  const expectedGroupCounts=new Map<string,number>();
  for(const item of items){
    const group=item.nativeSession?.group;
    if(group)expectedGroupCounts.set(group,(expectedGroupCounts.get(group)??0)+1);
  }
  const blockedGroups=new Set<string>();
  try {
    for(const item of ordered) {
      if(Date.now()>renameDeadline)break;
      const group=item.nativeSession?.group;
      if(group&&blockedGroups.has(group))continue;
      try {
        if(item.kind!==kind||!item.eligible||!item.identity||!safeStorageResource(root,item.path,maxNodes)||storageInUse(item.ownerRoot,before)||!unreferenced(item)){if(group){blockedGroups.add(group);restoreGroup(group);}continue;}
        const info=fs.lstatSync(item.path),version=versionOf(item.path);
        if(kind==='native-session'?!info.isFile()&&!info.isDirectory():database?!info.isFile():!info.isFile()&&!info.isDirectory()){if(group){blockedGroups.add(group);restoreGroup(group);}continue;}
        if(!database&&kind!=='native-session'&&version.sizeBytes>256*1024)continue;
        if(version.identity!==item.identity){if(group){blockedGroups.add(group);restoreGroup(group);}continue;}
        const retired=path.join(path.dirname(item.path),'.reclaim-'+randomUUID());fs.renameSync(item.path,retired);
        const moved={item,retired,changed:0};renamed.push(moved);moved.changed=fs.lstatSync(retired).ctimeMs;
      }catch{if(group){blockedGroups.add(group);restoreGroup(group);}/* A changed or unavailable file is retained independently. */}
    }
    const activeRenamed=renamed.filter(entry=>!entry.item.nativeSession?.group||!blockedGroups.has(entry.item.nativeSession.group));
    if(!activeRenamed.length||database&&activeRenamed.length!==items.length)return removed;
    const after=observe();
    if (database && (
      !activeRenamed.every(({item,retired,changed})=>{
        const version=versionOf(retired,item.rootChanged,afterBudget);
        return !storageInUse(item.ownerRoot,after)&&!storageInUse(retired,after)&&unreferenced(item)&&version.identity===item.identity&&version.rootChanged===changed;
      }) || ['', '-wal', '-shm'].some(suffix => fs.lstatSync(database + suffix, { throwIfNoEntry: false }))
    )) return removed;
    const verifiedGroups=new Map<string,Array<{item:StorageCandidate;retired:string;changed:number}>>();
    for(const entry of activeRenamed){
      const group=entry.item.nativeSession?.group;
      if(!group)continue;
      const list=verifiedGroups.get(group)??[];list.push(entry);verifiedGroups.set(group,list);
    }
    const failedGroups=new Set<string>();
    for(const [group,entries] of verifiedGroups){
      const ok=entries.length===expectedGroupCounts.get(group)&&entries.every(({item,retired,changed})=>{
        try {
          const version=versionOf(retired,item.rootChanged,afterBudget);
          return !storageInUse(item.ownerRoot,after)&&!storageInUse(retired,after)&&unreferenced(item)&&version.identity===item.identity&&version.rootChanged===changed;
        }catch{return false;}
      });
      if(!ok){failedGroups.add(group);restoreGroup(group);}
    }
    for(const {item,retired,changed} of activeRenamed) {
      const group=item.nativeSession?.group;
      if(group&&failedGroups.has(group))continue;
      try {
        if(!database&&!group){
          const version=versionOf(retired,item.rootChanged,afterBudget);
          if(storageInUse(item.ownerRoot,after)||storageInUse(retired,after)||!unreferenced(item)||version.identity!==item.identity||version.rootChanged!==changed){restore(item,retired);continue;}
        }
        fs.rmSync(retired,{recursive:true});removed.push(item.path);
      }catch{
        if(database)break;
        restore(item,retired);
      }
    }
  }finally{for(const{item,retired}of renamed)try{restore(item,retired);}catch{/* Keep the renamed file rather than overwrite a replacement. */}}
  return removed;
}

const orphanReclaimPattern = /^\.reclaim-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const orphanWalkSkips = new Set(['node_modules', '.git', 'sessions', 'projects', 'plugins', '_cacache', 'tmp']);

export function orphanReclaimCandidates(root: string, use: StorageUse, recentCutoff = Date.now() - 15 * 60_000, sharedInodes?: ReadonlySet<string>): StorageCandidate[] {
  const items: StorageCandidate[] = [], seen = new Set<string>(), dataRoot = path.dirname(root);
  const scanDir = (boundary: string, parent: string) => {
    if (parent === boundary ? !ownStorageDirectory(boundary) : !safeStoragePath(boundary, parent)) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(parent, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!orphanReclaimPattern.test(entry.name) || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const target = path.join(parent, entry.name);
      if (seen.has(target)) continue;
      seen.add(target);
      const item = storageCandidate(boundary, 'cache', target, target, use, recentCutoff, sharedInodes);
      item.orphanReclaim = true;
      if (boundary !== root) item.boundaryRoot = boundary;
      if (item.eligible) item.reason = 'orphan_reclaim';
      items.push(item);
    }
  };
  let nodes = 0;
  const walk = (boundary: string, directory: string, depth: number) => {
    scanDir(boundary, directory);
    if (depth >= 4 || nodes >= 4096) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (++nodes > 4096) return;
      if (!entry.isDirectory() || entry.isSymbolicLink() || orphanReclaimPattern.test(entry.name) || orphanWalkSkips.has(entry.name)) continue;
      const child = path.join(directory, entry.name);
      if (safeStoragePath(boundary, child)) walk(boundary, child, depth + 1);
    }
  };
  walk(root, root, 0);
  scanDir(root, path.join(root, 'program-probes', 'tmp'));
  scanDir(dataRoot, path.join(dataRoot, 'runtimes'));
  return items;
}

export function probeTempCandidates(root: string, use: StorageUse, recentCutoff = Date.now() - 15 * 60_000): StorageCandidate[] {
  const probeTmp = path.join(root, 'program-probes', 'tmp');
  if (!safeStoragePath(root, probeTmp)) return [];
  const items: StorageCandidate[] = [];
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(probeTmp, { withFileTypes: true }); } catch { return []; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || orphanReclaimPattern.test(entry.name)) continue;
    const target = path.join(probeTmp, entry.name);
    if (safeStoragePath(root, target)) items.push(storageCandidate(root, 'cache', target, target, use, recentCutoff));
  }
  return items;
}

export function disposableGatewayLease(root: string, leaseRoot: string): boolean {
  if (!safeStoragePath(root, leaseRoot)) return false;
  let nodes = 0;
  const walk = (directory: string, depth: number, inTopTmp: boolean): boolean => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (++nodes > 256) return false;
      const full = path.join(directory, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) return false;
      if (stat.isDirectory()) {
        if (!walk(full, depth + 1, depth === 0 && entry.name === 'tmp' || inTopTmp)) return false;
        continue;
      }
      if (!stat.isFile() || stat.nlink !== 1) return false;
      if (depth > 0 && !inTopTmp) return false;
    }
    return true;
  };
  try { return walk(leaseRoot, 0, false); } catch { return false; }
}

/** Re-stat non-symlink regular files under an active tree on macOS so XNU vnode path cache stays anchored on live hard-link owners. Returns the inodes shared by hard links. */
export function reanchorSharedDentries(directory: string): Set<string> {
  const inodes = new Set<string>();
  if (process.platform !== 'darwin') return inodes;
  try {
    const rootStat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) return inodes;
  } catch { return inodes; }
  const walk = (current: string, depth: number) => {
    if (depth >= 16) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile()) {
        try {
          const stat = fs.lstatSync(full, { throwIfNoEntry: false });
          if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink <= 1) continue;
          inodes.add(inodeIdentity(stat));
          const fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          fs.closeSync(fd);
        } catch { /* Ignore transient changes. */ }
      }
    }
  };
  walk(directory, 0);
  return inodes;
}

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { realpath, stat, lstat, mkdir, chmod } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { diagnosticCode } from '../storage/execution-log.ts';
import { mavenRepositoryJavaOptions } from '../storage/toolchain-environment.ts';
import type { ExecutionDiagnosticSink } from '../contracts.ts';
import type { ExecutionRef } from '../contracts.ts';
import { StringDecoder } from 'node:string_decoder';
import { dirname, isAbsolute, join } from 'node:path';
import type { ExecutorBinding } from '../contracts.ts';
import { isCompatibleProgram, nativeProgramPolicy } from './program-policy.ts';
import { toolEnvironment } from './tool-environment.ts';
import { errorDiagnostic, NativeRequestError } from '../domain/error-diagnostic.ts';

export type NativeEnvironment = NodeJS.ProcessEnv;
export type CredentialScope = 'isolated-dir' | 'host-keyring';
/** Account roots remain explicit. Never infer a host HOME from the service user. */
export function accountEnvironment(input: NativeEnvironment, privateHome: string, temporary: string, extra: NativeEnvironment, cacheRoot?: string): NativeEnvironment {
  const host = input.BUILDR_TOOLCHAIN_HOST_HOME || input.BUILDR_HOST_HOME || input.HOME || input.USERPROFILE;
  const home = host && isAbsolute(host) ? host : privateHome;
  const hostTemporary = home === host ? [input.TMPDIR, input.TMP, input.TEMP].find(value => value && isAbsolute(value)) : undefined;
  return isolatedEnvironment({ ...input, HOME: home, USERPROFILE: home }, home, hostTemporary || temporary, extra, cacheRoot);
}
/** Deliberately excludes desktop RPC credentials and default provider credentials. */
export function isolatedEnvironment(
  input: NativeEnvironment,
  home: string,
  temporary: string,
  extra: NativeEnvironment = {},
  cacheRoot?: string,
  options?: { credentialScope?: CredentialScope; platform?: NodeJS.Platform },
): NativeEnvironment {
  const result: NativeEnvironment = {};
  for (const key of ['BUILDR_TOOLCHAIN_HOST_HOME','PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'USER', 'LOGNAME', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'JAVA_HOME', 'JDK_HOME', 'MAVEN_HOME', 'M2_HOME', 'GRADLE_HOME', 'BUILDR_TOOLCHAIN_ROOT', 'BUILDR_MAVEN_REPOSITORY', 'COREPACK_HOME', 'npm_config_devdir', 'npm_package_config_node_gyp_devdir', 'PIP_CACHE_DIR', 'UV_CACHE_DIR', 'PYTHONPYCACHEPREFIX', 'NVM_DIR', 'VOLTA_HOME', 'ASDF_DATA_DIR', 'MISE_DATA_DIR', 'SDKMAN_DIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy']) {
    if (input[key] !== undefined) result[key] = input[key];
  }
  if (options?.credentialScope === 'host-keyring' && (options.platform ?? process.platform) === 'linux') {
    for (const key of ['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR']) {
      if (typeof input[key] === 'string' && input[key]!.length > 0) result[key] = input[key];
    }
  }
  if (input.BUILDR_MAVEN_REPOSITORY) result.JAVA_TOOL_OPTIONS = mavenRepositoryJavaOptions(input.BUILDR_MAVEN_REPOSITORY);
  return { ...result, ...toolEnvironment(input), ...(cacheRoot ? { npm_config_cache: input.npm_config_cache || input.NPM_CONFIG_CACHE || join(cacheRoot, 'npm'), NPM_CONFIG_CACHE: input.npm_config_cache || input.NPM_CONFIG_CACHE || join(cacheRoot, 'npm'), NODE_COMPILE_CACHE: input.NODE_COMPILE_CACHE || join(cacheRoot, 'node-compile'), YARN_CACHE_FOLDER: input.YARN_CACHE_FOLDER || join(cacheRoot, 'yarn') } : {}), GIT_TERMINAL_PROMPT: input.GIT_TERMINAL_PROMPT ?? '0', npm_config_yes: input.npm_config_yes ?? 'false', HOME: home, USERPROFILE: home, TMPDIR: temporary, TMP: temporary, TEMP: temporary, ...extra };
}
export async function privateDirectories(...directories: string[]): Promise<void> {
  for (const directory of directories) {
    if (!isAbsolute(directory)) throw new Error('agent_config_path_invalid');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('agent_config_symlink_unsupported');
    await chmod(directory, 0o700);
  }
}
export async function executableIdentity(executable: string): Promise<string> {
  if (!isAbsolute(executable)) throw new Error('agent_executable_path_invalid');
  const resolved = await realpath(executable);
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error('agent_executable_invalid');
  return createHash('sha256').update(JSON.stringify([resolved, info.dev, info.ino, info.size, info.mtimeMs])).digest('hex');
}
export async function bounded<T>(promise: Promise<T>, timeoutMs: number, code = 'agent_native_timeout'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(code)), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}
const childDiagnostics=new WeakMap<ChildProcessWithoutNullStreams,ExecutionDiagnosticSink>();
export async function closeOwnedProcess(child: ChildProcessWithoutNullStreams, timeoutMs = 2500, shutdown?: { stdinGraceMs?: number; termGraceMs?: number }): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const log=childDiagnostics.get(child);log?.({event:'native-close-request',reason:'owner-dispose'});
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  child.stdin.end();
  const stdinGraceMs = shutdown?.stdinGraceMs ?? timeoutMs;
  if (stdinGraceMs > 0) {
    try { await bounded(exited, stdinGraceMs); return; } catch { /* Own exact live ChildProcess, never a recovered PID. */ }
  }
  log?.({event:'native-signal',signal:'SIGTERM',reason:stdinGraceMs === 0 ? 'owner-dispose' : 'close-timeout'});child.kill('SIGTERM');
  try { await bounded(exited, shutdown?.termGraceMs ?? timeoutMs); return; } catch { log?.({event:'native-signal',signal:'SIGKILL',reason:'close-timeout'});child.kill('SIGKILL'); }
  await bounded(exited, timeoutMs);
}
export interface RpcMessage { id?: string | number; method?: string; params?: any; result?: any; error?: { code?: number; message?: string }; }
/** Observe the control resource group created by this executor. A detached
 * command may outlive that group: releasing it never proves the operation ended. */
export async function ownedProcessGroupIdle(group:number,controlPid?:number):Promise<boolean>{
  if(process.platform==='win32'||!Number.isSafeInteger(group)||group<=1)return false;
  const observer=spawn('/bin/ps',['-axo','pid=,pgid='],{stdio:['ignore','pipe','ignore'],windowsHide:true});
  let output='',overflow=false;
  observer.stdout.on('data',value=>{output+=value.toString();if(output.length>4*1024*1024){overflow=true;observer.kill();}});
  try{
    const status=await bounded(new Promise<number|null>((resolve,reject)=>{observer.once('exit',resolve);observer.once('error',reject);}),1000);
    if(status!==0||overflow)return false;
    for(const line of output.trim().split('\n')){const match=/^\s*(\d+)\s+(\d+)\s*$/.exec(line);if(!match)return false;if(Number(match[2])===group&&Number(match[1])!==controlPid)return false;}
    return true;
  }catch{return false;}
  finally{if(observer.exitCode===null&&observer.signalCode===null)observer.kill();}
}
/** Proves only absence of the exact control group, never operation completion.
 * DSH may retain unknown job receipts after its host exits; those remain unknown.
 * A cold observer never signals a recovered PID. */
export async function releasedNativeControl(provider:string,input:{bindingIdentity:string;contextRef:import('../contracts.ts').ContextRef;executionRef:ExecutionRef;cwd:string},options:{allowUnknownBackgroundWork?:boolean}={}):Promise<boolean>{
  const {contextRef,executionRef,bindingIdentity,cwd}=input,data=executionRef.data;
  if(!bindingIdentity||!contextRef.id||!executionRef.id||!data||data.resourceContext!==contextRef.id||data.resourceBinding!==bindingIdentity||data.backgroundWork!==false&&!options.allowUnknownBackgroundWork)return false;
  try{if(parseReference(String(contextRef.data?.native??''),provider,cwd,bindingIdentity).nativeSessionId!==contextRef.id)return false;}catch{return false;}
  return ownedProcessGroupIdle(data.resourceGroup as number);
}
/** Shared ownership and release proof for RPC and native HTTP control hosts. */
export class OwnedControlResource {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly log?:ExecutionDiagnosticSink;
  private readonly bindings=new Set<string>();
  constructor(command:string,args:string[],options:{cwd:string;env:NativeEnvironment;diagnostics?:ExecutionDiagnosticSink}) {
    this.child=spawn(command,args,{cwd:options.cwd,env:options.env,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe'],windowsHide:true});
    const controlId=randomUUID();this.log=options.diagnostics?event=>{try{options.diagnostics!({...event,controlId,childPid:this.child.pid});}catch{ /* Diagnosis cannot fail native work. */ }}:undefined;
    if(this.log)childDiagnostics.set(this.child,this.log);
    this.child.once('spawn',()=>this.log?.({event:'native-start'}));
    this.child.once('error',error=>this.log?.({event:'native-spawn-error',code:diagnosticCode(error)}));
    this.child.once('exit',(exitCode,signal)=>this.log?.({event:'native-exit',exitCode,signal}));
    // Preserve recognizable fatal codes, never raw stderr (which can contain credentials).
    let tail='',fatalLogged=false;
    this.child.stderr.on('data',chunk=>{if(fatalLogged||!this.log)return;tail=(tail+chunk.toString()).slice(-512);const code=tail.match(/\b(?:ERR_[A-Z0-9_]{2,80}|FATAL ERROR|JavaScript heap out of memory)\b/)?.[0];if(code){fatalLogged=true;this.log({event:'native-fatal-diagnostic',code:code.startsWith('ERR_')?code:'NATIVE_FATAL_ERROR'});}});

  }
  executionRef(id: string, contextId: string, binding: string, backgroundWork = false): ExecutionRef {
    if(!this.bindings.has(id)){if(this.bindings.size>=256)this.bindings.delete(this.bindings.values().next().value!);this.bindings.add(id);this.log?.({event:'native-execution-bind',executionId:id,contextId,provider:undefined});}
    return { id, ...(process.platform !== 'win32' && this.child.pid ? { data: { resourceGroup: this.child.pid, resourceContext: contextId, resourceBinding: binding, backgroundWork } } : {}) };
  }
  async stopExecution(ref:ExecutionRef,contextId:string,binding:string):Promise<boolean> {
    const data=ref.data,group=this.child.pid;
    if(!data||data.resourceContext!==contextId||data.resourceBinding!==binding||data.resourceGroup!==group||!group||process.platform==='win32')return false;
    const exited=()=>this.child.exitCode!==null||this.child.signalCode!==null;
    // A previously exited child grants observation only, never a new kill by PID.
    if(exited())return ownedProcessGroupIdle(group);
    const signal=(name:NodeJS.Signals)=>{this.log?.({event:'native-signal',signal:name,reason:'stop-execution',executionId:ref.id,contextId});try{process.kill(-group,name);}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}};
    if(!exited()){
      const ended=new Promise<void>(resolve=>this.child.once('exit',()=>resolve()));
      signal('SIGTERM');
      try{await bounded(ended,1000);}catch{signal('SIGKILL');await bounded(ended,1000);}
    }
    if(!await ownedProcessGroupIdle(group)){signal('SIGKILL');}
    return exited()&&await ownedProcessGroupIdle(group);
  }
  async canReleaseExecution(ref: ExecutionRef, contextId: string, binding: string, ended: boolean, channelClosed = false): Promise<boolean> {
    const data = ref.data;
    if (!data || data.resourceContext !== contextId || data.resourceBinding !== binding || data.backgroundWork !== false || !Number.isSafeInteger(data.resourceGroup)) return false;
    const group = data.resourceGroup as number;
    if (group === this.child.pid) {
      const exited = this.child.exitCode !== null || this.child.signalCode !== null;
      if(channelClosed&&!exited)return false;
      return (ended || exited) && await ownedProcessGroupIdle(group, exited?undefined:this.child.pid);
    }
    // A cold observer cannot release a still-live old control process. The old
    // control group must be entirely gone, and this read-only control must be idle too.
    const observerExited=this.child.exitCode!==null||this.child.signalCode!==null;
    if(channelClosed&&!observerExited)return false;
    return await ownedProcessGroupIdle(group) && Boolean(this.child.pid && await ownedProcessGroupIdle(this.child.pid, observerExited?undefined:this.child.pid));
  }
  async releaseExecution(ref:ExecutionRef,contextId:string,binding:string,facts:{ended:boolean;executionState:'ended'|'unknown';blocked?:boolean;channelClosed?:boolean}):Promise<false|{executionState:'ended'|'unknown'}> {
    if(facts.blocked||!await this.canReleaseExecution(ref,contextId,binding,facts.ended,facts.channelClosed))return false;
    return {executionState:facts.executionState};
  }
}
export class NativeRpc {
  private sequence = 0;
  private buffer = '';
  private draining = false;
  private drainTask?: NodeJS.Immediate;
  private transportEnd?: string;
  private decoder = new StringDecoder('utf8');
  private pending = new Map<string | number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private listeners = new Set<(message: RpcMessage) => void>();
  readonly control: OwnedControlResource;
  readonly child: ChildProcessWithoutNullStreams;
  private disposed = false;
  private closing?: Promise<void>;
  private failed = false;
  private readonly stdinGraceMs?: number;
  private readonly diagnosticSecrets: string[];
  get closed(): boolean { return this.disposed || this.failed || this.child.exitCode !== null || this.child.signalCode !== null || this.child.stdin.destroyed; }
  constructor(command: string, args: string[], options: { cwd: string; env: NativeEnvironment;diagnostics?:ExecutionDiagnosticSink; stdinGraceMs?: number }) {
    this.stdinGraceMs = options.stdinGraceMs;
    this.diagnosticSecrets = Object.entries(options.env).filter(([key, value]) => /(?:TOKEN|KEY|PASSWORD|SECRET)$/i.test(key) && value).map(([, value]) => value!);
    this.control=new OwnedControlResource(command,args,options);
    this.child=this.control.child;
    // Native diagnostics may contain credentials. They never become public errors or events.
    this.child.stderr.on('data', () => {});
    this.child.stdout.on('data', chunk => this.read(this.decoder.write(chunk)));
    this.child.stdin.on('error', () => this.fail('agent_native_process_closed'));
    this.child.once('error', () => this.fail('agent_native_process_failed'));
    this.child.once('exit', () => { this.transportEnd='agent_native_process_closed'; if(!this.draining&&!this.drainTask)this.drain(); });
  }
  executionRef(id:string,contextId:string,binding:string,backgroundWork=false):ExecutionRef{return this.control.executionRef(id,contextId,binding,backgroundWork);}
  canReleaseExecution(ref:ExecutionRef,contextId:string,binding:string,ended:boolean):Promise<boolean>{return this.control.canReleaseExecution(ref,contextId,binding,ended,this.closed);}
  onMessage(listener: (message: RpcMessage) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private read(chunk: string): void {
    if(this.disposed)return;
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer) > 16 * 1024 * 1024) { this.fail('agent_native_frame_too_large'); this.child.kill('SIGTERM'); return; }
    if(!this.draining&&!this.drainTask)this.drain();
  }
  private drain():void {
    if(this.disposed)return;
    this.draining=true;
    const started=performance.now();let handled=0;
    try{
    for (;;) {
      const end = this.buffer.indexOf('\n');
      if (end < 0) break;
      // Persistence/projection can be costly. Yield without changing wire order,
      // and apply backpressure so control HTTP/timers can run between batches.
      if(handled>=8||performance.now()-started>=8){
        this.child.stdout.pause();
        this.drainTask=setImmediate(()=>{this.drainTask=undefined;this.drain();});
        return;
      }
      handled++;
      const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      let message: RpcMessage;
      try { message = JSON.parse(line); } catch { this.fail('agent_native_protocol_invalid'); this.child.kill('SIGTERM'); return; }
      if (message.id !== undefined && !message.method && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id)!; this.pending.delete(message.id);
        if (message.error) pending.reject(/^(?:agent_|qoder_|dsh_)[a-z0-9_]+$/.test(message.error.message ?? '') ? new Error(message.error.message) : new NativeRequestError(message.error.message, this.diagnosticSecrets));
        else pending.resolve(message.result);
      } else for (const listener of this.listeners) {
        try { listener(message); }
        catch (error) {
          childDiagnostics.get(this.child)?.({event:'native-consumer-failed',code:diagnosticCode(error)});
          // A local projection/persistence error is not a native protocol failure.
          // Keep the process and independent RPC controls alive for exact observation.
          try { listener({ method: 'buildr/eventConsumerFailed', params: { threadId: message.params?.threadId, contextId: message.params?.contextId, diagnostic: errorDiagnostic(error instanceof Error ? error.message : undefined, this.diagnosticSecrets) } }); } catch { /* Preserve native execution even if the diagnostic consumer also fails. */ }
        }
      }
      if(this.disposed)return;
    }
    this.child.stdout.resume();
    if(this.transportEnd)this.fail(this.transportEnd);
    }finally{this.draining=false;}
  }
  private fail(code: string): void { for (const pending of this.pending.values()) pending.reject(new Error(code)); this.pending.clear(); if (!this.failed) { childDiagnostics.get(this.child)?.({event:'native-transport-failed',code});this.failed = true; for (const listener of this.listeners) { try { listener({ method: 'buildr/transportClosed', params: { code } }); } catch { /* Consumer errors cannot escape a process event handler. */ } } } }
  write(message: RpcMessage): void {
    if (this.disposed || this.child.exitCode !== null || this.child.signalCode !== null || this.child.stdin.destroyed) throw new Error('agent_native_process_closed');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  async call(method: string, params: unknown = {}, timeoutMs = 30000): Promise<any> {
    const id = ++this.sequence;
    const result = new Promise<any>((resolve, reject) => { this.pending.set(id, { resolve, reject }); });
    try { this.write({ id, method, params }); return await bounded(result, timeoutMs); }
    finally { this.pending.delete(id); }
  }
  close({ skipStdinGrace = false }: {skipStdinGrace?: boolean} = {}): Promise<void> {
    if (this.closing) return this.closing;
    this.disposed = true;
    if (this.drainTask) clearImmediate(this.drainTask);
    this.drainTask = undefined;
    this.buffer = '';
    this.fail('agent_native_process_closed');
    this.closing = closeOwnedProcess(this.child, 1000, { stdinGraceMs: skipStdinGrace ? 0 : this.stdinGraceMs })
      .finally(() => this.listeners.clear());
    return this.closing;
  }
}
export function opaqueReference(provider: string, nativeSessionId: string, cwd: string, bindingIdentity: string): string {
  return JSON.stringify({ version: 1, provider, nativeSessionId, cwd, bindingIdentity });
}
export function parseReference(reference: string, provider: string, cwd: string, bindingIdentity: string): { nativeSessionId: string } {
  let data: any;
  try { data = JSON.parse(reference); } catch { throw new Error('agent_context_invalid'); }
  if (data.version !== 1 || data.provider !== provider || data.cwd !== cwd || data.bindingIdentity !== bindingIdentity || typeof data.nativeSessionId !== 'string' || !data.nativeSessionId) throw new Error('agent_context_binding_mismatch');
  return data;
}
export function nativeHome(configDirectory: string): { home: string; temporary: string } { return { home: join(configDirectory, 'home'), temporary: join(configDirectory, 'tmp') }; }
export function visibleText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(value => value?.type === 'text' || value?.type === 'input_text').map(value => String(value.text ?? '')).join('\n');
}
export async function findExecutable(explicit: string | undefined, names: string[], environment: NativeEnvironment): Promise<string> {
  if (explicit) { await executableIdentity(explicit); return await realpath(explicit); }
  for (const directory of (environment.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    if (!isAbsolute(directory)) continue;
    for (const name of names) {
      const candidate = join(directory, name);
      try { await executableIdentity(candidate); return await realpath(candidate); } catch { /* Try the next actual executable. */ }
    }
  }
  throw new Error('agent_program_missing');
}
export function nativeCommand(executable: string): { command: string; prefix: string[] } {
  return /\.(?:mjs|cjs|js)$/i.test(executable) ? { command: process.execPath, prefix: [executable] } : { command: executable, prefix: [] };
}
export async function inspectVersion(executable: string, environment: NativeEnvironment, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const command = nativeCommand(executable);
  const child = spawn(command.command, [...command.prefix, '--version'], { env: environment, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const abort = () => { void closeOwnedProcess(child, 500); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  let output = '';
  const append = (chunk: Buffer) => { if (output.length < 8192) output += chunk.toString(); };
  child.stdout.on('data', append); child.stderr.on('data', append);
  try {
    const status = await bounded(new Promise<number | null>((resolve, reject) => { child.once('error', () => reject(new Error('agent_program_unavailable'))); child.once('exit', resolve); }), 15000);
    signal?.throwIfAborted();
    if (status !== 0) throw new Error('agent_program_unavailable');
    const version = output.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?/)?.[0];
    if (!version) throw new Error('agent_version_unrecognized');
    return version;
  } finally { signal?.removeEventListener('abort', abort); if (child.exitCode === null && child.signalCode === null) await closeOwnedProcess(child, 500); }
}
export async function bindingFingerprint(provider: string, executable: string, version: string, configRoot: string): Promise<string> {
  const config = await realpath(configRoot); const info = await stat(config);
  return createHash('sha256').update(JSON.stringify({ provider, executable: await executableIdentity(executable), version, config, dev: info.dev, ino: info.ino })).digest('hex');
}
/** Program contents may change on a compatible update; source/config identity must not. */
export async function nativeBindingProvenance(provider: string, executable: string, configRoot: string, programSource?: string) {
  const source = await realpath(executable), config = await realpath(configRoot), info = await stat(config);
  // Keep the v2 namespace byte-for-byte: changing admission must not change old native IDs.
  return { format: 'buildr-native-binding/v2', provider, executable: programSource ?? source, config, dev: info.dev, ino: info.ino, series: nativeProgramPolicy(provider).bindingSeries };
}
export type NativeBindingProvenance = Awaited<ReturnType<typeof nativeBindingProvenance>>;

function validDeviceId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** True when prior provenance proves the exact same provider, program source, config realpath, series, and non-zero inode across an OS st_dev remount change. */
export function sameVolumeProvenance(provenance: NativeBindingProvenance, priorData: Record<string, unknown> | undefined): boolean {
  if (!priorData || !validDeviceId(priorData.dev)) return false;
  if (
    priorData.format !== provenance.format
    || priorData.provider !== provenance.provider
    || priorData.executable !== provenance.executable
    || priorData.config !== provenance.config
    || priorData.ino !== provenance.ino
    || priorData.series !== provenance.series
  ) {
    return false;
  }
  return priorData.dev === provenance.dev || provenance.ino > 0;
}

/** Match an existing binding identity against the verified live config provenance when st_dev drifted across volume remounts. */
export function resolveProvenanceForIdentity(
  provenance: NativeBindingProvenance,
  expectedIdentity: string,
  candidateDevs?: Iterable<number>,
  wrapIdentity: (nativeIdentity: string) => string = value => value,
): NativeBindingProvenance | undefined {
  if (!expectedIdentity) return undefined;
  const hashProvenance = (value: NativeBindingProvenance) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  if (wrapIdentity(hashProvenance(provenance)) === expectedIdentity) return provenance;
  if (provenance.ino <= 0) return undefined;
  const seen = new Set<number>([provenance.dev]);
  const testDev = (dev: number): NativeBindingProvenance | undefined => {
    if (!validDeviceId(dev) || seen.has(dev)) return undefined;
    seen.add(dev);
    const candidate = { ...provenance, dev };
    return wrapIdentity(hashProvenance(candidate)) === expectedIdentity ? candidate : undefined;
  };
  if (candidateDevs) {
    for (const dev of candidateDevs) {
      const matched = testDev(dev);
      if (matched) return matched;
    }
  }
  if (validDeviceId(provenance.dev)) {
    const majorBase = Math.floor(provenance.dev / 256) * 256;
    for (let minor = 0; minor < 256; minor++) {
      const matched = testDev(majorBase + minor);
      if (matched) return matched;
    }
  }
  return undefined;
}

export async function nativeBinding(
  provider: string,
  executable: string,
  version: string,
  configRoot: string,
  prior?: ExecutorBinding,
  programSource?: string,
  volumeDevs?: Iterable<number>,
): Promise<Required<Pick<ExecutorBinding, 'identity' | 'data'>>> {
  if (!isCompatibleProgram(provider, version)) throw new Error(`${provider}_version_unsupported`);
  const provenance = await nativeBindingProvenance(provider, executable, configRoot, programSource);
  const source = await realpath(executable);
  const data = { ...provenance, observedVersion: version };
  if (!prior) return { identity: createHash('sha256').update(JSON.stringify(provenance)).digest('hex'), data };
  if (prior.data !== undefined) {
    if (!sameVolumeProvenance(provenance, prior.data)) throw new Error('agent_context_binding_mismatch');
    return { identity: prior.identity, data: { ...provenance, dev: prior.data.dev as number, observedVersion: version } };
  }
  const matched = resolveProvenanceForIdentity(provenance, prior.identity, volumeDevs);
  if (matched) return { identity: prior.identity, data: { ...matched, observedVersion: version } };
  // Older local records have only a fingerprint and source locations. Preserve their
  // existing native IDs only at the same explicitly recorded program/config paths.
  const exactLegacy = prior.identity === await bindingFingerprint(provider, executable, version, configRoot);
  const sameLegacyLocation = prior.executable && prior.configRoot
    && await realpath(prior.executable).catch(() => undefined) === source
    && await realpath(prior.configRoot).catch(() => undefined) === await realpath(dirname(configRoot));
  if (!exactLegacy && !sameLegacyLocation) throw new Error('agent_context_binding_mismatch');
  return { identity: prior.identity, data };
}
/** Bounded display preserves the fact that the native record contains more output. */
export function nativePreview(text: string, maximum = 16000): string {
  if (text.length <= maximum) return text;
  let prefix = text.slice(0, maximum);
  const last = prefix.charCodeAt(prefix.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) prefix = prefix.slice(0, -1);
  return prefix + '\n\n[内容已截断，完整内容保留在原生会话中。]';
}

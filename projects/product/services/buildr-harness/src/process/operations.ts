import { attachmentByteLimit } from '../domain/attachment-intake.ts';
import Ajv2020 from 'ajv/dist/2020.js';
import type { AgentService } from '../application/agent-service.ts';
import type { ServiceEvent } from '../contracts.ts';
import { AGENT_OPERATION_SCHEMAS } from '../operation-schemas.ts';
import { AgentServiceError } from '../domain/agent-state.ts';

type RemoteMethods<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never };
export interface AgentSubscription { events: AsyncIterable<ServiceEvent>; close(): void }
/** Public asynchronous operations; native SDK objects never cross this boundary. */
export interface AgentOperations {
  generation: string;
  computer: RemoteMethods<AgentService['computer']>;
  systemPrompt: RemoteMethods<AgentService['systemPrompt']>;
  programmatic: RemoteMethods<AgentService['programmatic']>;
  pushback: RemoteMethods<AgentService['pushback']>;
  connections: RemoteMethods<AgentService['connections']>;
  conversations: Omit<RemoteMethods<AgentService['conversations']>, 'subscribe' | 'recoverInterrupted' | 'observeForRelease' | 'retainsConversationSource'> & { subscribe(scope: string, id: string): Promise<AgentSubscription> };
  models: { accounts: Omit<RemoteMethods<AgentService['models']['accounts']>, 'snapshot'>; catalog: RemoteMethods<AgentService['models']['catalog']>; generate: AgentService['models']['generate'] };
}

const names = {
  computer: ['read','save','check','install'],
  systemPrompt: ['read','save'],
  programmatic:['list','create','update','regenerate','revoke','updateFullAccess','authenticate'],
  pushback: ['read','save','reveal','test','markTakeover','setCredentialAccess','recordStop','listEvents','migrateGlobal'],
  connections: ['upgradeProgram','programUpdates','checkProgramUpdates','list','read','prepare','preparation','currentPreparation','cancelPreparation','connect','check','login','loginAttempt','cancelLogin','accountImpact','logout','disconnect'],
  conversations: ['readHistory','participation','participationSummary','readDraft','addDraftImage','removeDraftImage','readDraftImage','startDraft','lookupDraft','retireAssistant','titlesWithin','searchWithin','listAll','activityEpoch','modelAccountReferences','readEntry','readRunFinalReply','markSeen','list','create','fork','createChild','listChildren','read','update','generateTitle','prepareHandoff','prepareSend','send','supplement','queueSend','cancelPendingSend','observe','observeRun','releaseQuestionWait','settleRetainedRun','stop','stopAll','reply','addAttachment','readAttachment','pending','pendingSummary','lookupRequest'],
  'models.accounts': ['list','read','preferences','setExecutorPreference','defaults','saveDefaultModel','add','configure','configureCustom','discoverCustom','testCustom','probeMagpie','magpiePrepareStatus','openSettings','readGatewayQuota','login','attempt','cancelLogin','check','disconnect','remove'],
  'models.catalog': ['list'],
} as const;
export const OPERATION_NAMES: readonly string[] = Object.entries(names).flatMap(([group, methods]) => methods.map(method => group + '.' + method));

const Constructor: any = Ajv2020;
let ajv: any;
const validators = new Map<string, (value: unknown) => boolean>();
function validator(name: keyof typeof AGENT_OPERATION_SCHEMAS): (value: unknown) => boolean {
  let fn = validators.get(name);
  if (!fn) {
    ajv ??= new Constructor({ strict: true, allErrors: true, allowUnionTypes: true });
    fn = ajv.compile(AGENT_OPERATION_SCHEMAS[name]) as (value: unknown) => boolean;
    validators.set(name, fn);
  }
  return fn;
}
const inputs: Record<string, [number, keyof typeof AGENT_OPERATION_SCHEMAS]> = {
  'computer.install':[0,'computerInstall'],
  'computer.save':[0,'computerInput'],
  'systemPrompt.save':[0,'systemPromptInput'],
  'pushback.save':[1,'pushbackSettingsInput'], 'pushback.reveal':[1,'revision'], 'pushback.test':[1,'revision'], 'pushback.setCredentialAccess':[1,'pushbackCredentialAccess'], 'pushback.listEvents':[2,'pushbackEventsQuery'], 'pushback.migrateGlobal':[1,'pushbackMigrate'],
  'conversations.participation':[2,'participationQuery'], 'conversations.participationSummary':[1,'participationSummaryQuery'],
  'conversations.startDraft':[2,'startDraft'], 'conversations.removeDraftImage':[2,'removeDraftImage'],
  'conversations.queueSend': [2, 'queueSend'], 'conversations.cancelPendingSend': [2, 'cancelPendingSend'],
  'connections.upgradeProgram':[1,'programUpgradeInput'],
  'connections.checkProgramUpdates':[0,'programUpdateCheck'],
  'connections.prepare':[1,'prepare'], 'connections.connect':[1,'connect'], 'connections.check':[1,'check'], 'connections.login':[1,'revision'], 'connections.logout':[1,'connectionLogout'], 'connections.disconnect':[1,'revision'], 'connections.cancelLogin':[2,'revision'],
  'conversations.createChild':[2,'createChild'],
  'conversations.readHistory':[2,'historyQuery'], 'conversations.fork':[2,'fork'], 'conversations.create':[1,'create'], 'conversations.update':[2,'update'], 'conversations.markSeen':[2,'seen'], 'conversations.generateTitle':[2,'revision'], 'conversations.prepareHandoff':[2,'draft'], 'conversations.prepareSend':[2,'draft'], 'conversations.send':[2,'send'], 'conversations.supplement':[2,'supplement'], 'conversations.observeRun':[2,'control'], 'conversations.releaseQuestionWait':[2,'control'], 'conversations.settleRetainedRun':[2,'control'], 'conversations.stopAll':[2,'stopAll'], 'conversations.stop':[2,'stop'], 'conversations.reply':[3,'reply'],
  'models.accounts.preferences':[1,'modelPreferences'], 'models.accounts.setExecutorPreference':[1,'modelExecutorPreference'], 'models.accounts.saveDefaultModel':[0,'modelDefaultsInput'], 'models.accounts.add':[0,'addModelAccount'], 'models.accounts.configure':[1,'modelApiKey'], 'models.accounts.configureCustom':[1,'modelCustomConfigure'], 'models.accounts.discoverCustom':[0,'modelCustomDiscovery'], 'models.accounts.testCustom':[0,'modelCustomDiscovery'], 'models.accounts.probeMagpie':[0,'modelMagpieProbeInput'], 'models.accounts.readGatewayQuota':[1,'revision'], 'models.accounts.openSettings':[1,'revision'], 'models.accounts.login':[1,'revision'], 'models.accounts.cancelLogin':[2,'revision'], 'models.accounts.check':[1,'check'], 'models.accounts.disconnect':[1,'revision'],
};
export function validateOperation(name: string, args: unknown): asserts args is any[] {
  if (!OPERATION_NAMES.includes(name) || !Array.isArray(args) || args.length > 6) throw new AgentServiceError('agent_process_operation_invalid', '不支持的执行操作。');
  if (name === 'conversations.startDraft' && args[2]?.assistantManaged === true) {
    const { assistantManaged, ...draft } = args[2];
    if (!validator('startDraft')(JSON.parse(JSON.stringify(draft)))) throw new AgentServiceError('agent_process_input_invalid', '执行草稿无效。');
    return;
  }
  // Sealing and revision-bound compensation are host operations, not HTTP metadata edits.
  if (name === 'conversations.update' && args[2]?.archived !== undefined) {
    const { archived, hidden, expectedRevision, localOnly, ...extra } = args[2];
    if (typeof archived !== 'boolean' || typeof hidden !== 'boolean' || typeof expectedRevision !== 'string' || Object.keys(extra).length || (localOnly !== undefined && localOnly !== true))
      throw new AgentServiceError('agent_process_input_invalid', '归档请求无效。');
    return;
  }
  const input = inputs[name];
  if (input && !validator(input[1])(JSON.parse(JSON.stringify(args[input[0]] ?? (input[1] === 'check' ? {} : null))))) throw new AgentServiceError('agent_process_input_invalid', '执行操作字段无效。');
  if (name === 'conversations.addAttachment' || name === 'conversations.addDraftImage') {
    const value = args[2];
    if (!value || typeof value.base64 !== 'string' || value.base64.length > Math.ceil(attachmentByteLimit(String(value.mimeType)) / 3) * 4 || !(name === 'conversations.addDraftImage' ? validator('draftImage')({expectedRevision:value.expectedRevision,name:value.name,mimeType:value.mimeType,frame:value.frame,video:value.video}) : validator('attachment')({ expectedRevision: value.expectedRevision, expectedAttachmentRevision: value.expectedAttachmentRevision, name: value.name, mimeType: value.mimeType, video: value.video }))) throw new AgentServiceError('agent_process_input_invalid', '附件字段无效。');
  }
}
export async function dispatchOperation(service: AgentService, name: string, args: any[]): Promise<unknown> {
  validateOperation(name, args);
  if (name === 'conversations.addAttachment' || name === 'conversations.addDraftImage') args[2] = { ...args[2], bytes: Buffer.from(args[2].base64, 'base64') };
  const parts = name.split('.'), method = parts.pop()!;
  let owner: any = service;
  for (const part of parts) owner = owner[part];
  // Names are the closed allowlist above; no arbitrary method/property invocation.
  const value = await owner[method](...args);
  if (name === 'conversations.readAttachment' || name === 'conversations.readDraftImage') return { base64: value.bytes.toString('base64'), mimeType: value.mimeType, name: value.name };
  return value;
}

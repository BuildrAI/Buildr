import { attachmentLimits } from './domain/attachment-intake.ts';
import { participationViewSchema, participationSummarySchema, participationObservationSchema } from './participation-schemas.ts';
import { documentTypes } from './domain/document-attachments.ts';
// Public transport-neutral JSON schemas. Browser routes remain in the product adapter.
const text = { type: 'string', minLength: 1 };
const taskLink = {type:'object',additionalProperties:false,properties:{workspaceId:text,taskId:text},required:['workspaceId','taskId']};
const string = { type: 'string' };
const integer = { type: 'integer', minimum: 0 };
const boolean = { type: 'boolean' };
const permissionMode = { enum: ['default', 'full-access'] };
const closed = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const list = (items: unknown) => ({ type: 'array', items });
const named = (name: string, body: Record<string, unknown>) => ({ $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `https://schemas.buildr.ai/http/agent-service/${name}/v1`, title: name, ...body });
const workObjectLink = closed({sourceId:text,scopeId:text,kind:text,id:text,revision:text,snapshot:closed({title:string},[])},['sourceId','scopeId','kind','id']);
const capabilities = closed({ restrictedSessions: closed({ providers: list(text), steer: boolean, images: boolean }, ['providers','steer']), systemPrompt:closed({append:boolean},['append']), endQuestionWait:boolean, interaction: closed({policy:{const:'buildr-interaction/v1'},nonBlockingQuestions:boolean}), supplement: boolean, text: boolean, images: boolean, approval: boolean, questions: boolean, stop: boolean, resume: boolean, maxInputBytes: integer, maxImageBytes: integer, permissionModes: list(permissionMode) }, ['text', 'images', 'approval', 'questions', 'stop', 'resume', 'maxInputBytes']);
const model = closed({ id: text, label: text, isDefault: boolean, reasoningEfforts: list(closed({ id: text, label: text })), defaultReasoningEffort: text }, ["id", "label"]);
const option = closed({ id: text, label: text, description: string }, ['id', 'label']);
const question = closed({ id: text, label: text, options: list(option), multiple: boolean, allowOther: boolean }, ['id', 'label']);
const request = closed({ id: text, parentToolId: text, kind: { enum: ['approval', 'question'] }, blocking: boolean, title: text, description: { type: 'string', description: '卡片说明；始终存在，卡片没有说明时为空字符串' }, options: list(option), questions: list(question), conversationId: text, workspaceId: text, participantId: text, runId: text, generation: text }, ['id', 'kind', 'title', 'description', 'conversationId', 'workspaceId', 'participantId', 'runId', 'generation']);
const handoffRound=closed({state:string,diagnostic:string,provider:string,model:string,executionCount:integer,artifactCount:integer,id:text,title:text,from:integer,through:integer,userInputs:list(string),assistantNotes:list(string),execution:list(closed({action:string,result:string,location:string},['action','result'])),artifacts:list(closed({location:string,description:string})),finalReply:string,finalReplyId:text,sourcePath:string},['id','title','from','through','userInputs','assistantNotes','execution','artifacts']);
const handoff=closed({agent:string,model:string,changes:list(closed({kind:{enum:['agent','model']},label:string,before:string,after:string})),rounds:list(handoffRound),roundCount:integer,body:string,sourceThrough:integer,mode:{enum:['records','summary','indexed']},sourcePath:string,sourceId:text,sourceOnly:boolean,bodyDigest:text},['agent','model','changes','rounds','body','sourceThrough','mode']);
const presentedFiles={type:'array',maxItems:20,items:closed({path:{type:'string',minLength:1,maxLength:8192},description:{type:'string',maxLength:2000}},['path'])};
const backendChange=closed({reason:{enum:['runtime-content-changed','process-restarted']},detectedAt:text,fromGeneration:text,fromDigest:text,toDigest:text});
const nativeSession=closed({backendChange,reason:{enum:['backend-adoption','session-replacement']},description:text,from:closed({contextId:text,generation:text},[]),to:closed({contextId:text,generation:text})},['reason','description','from','to']);
const subagent = closed({key:text,label:text,prompt:string,status:{enum:['running','completed','failed','stopped','unknown']},returned:boolean},['key','label','status']);
const entry = closed({ subagent, continuedFrom:closed({runId:text,userEntryId:text},['runId','userEntryId']), participation:participationObservationSchema, nativeSession, presentedFiles, parentToolId: text, thinking: boolean, detail: closed({revision:text,live:boolean},['revision']), nativeDetail: boolean, deliveryDiagnostic: string, handoff, id: text, sequence: integer, kind: { enum: ['message', 'tool', 'notice', 'handoff', 'thinking'] }, role: { enum: ['user', 'assistant', 'system'] }, text: string, name: text, input: string, participantId: text, provider: text, runId: text, status: { enum: ['sending', 'accepted', 'unknown', 'running', 'completed', 'failed'] }, attachments: list(text), createdAt: text }, ['id', 'sequence', 'kind', 'role', 'text', 'createdAt']);
const tool = closed({ id: text, label: text, status: { enum: ['running', 'completed', 'unknown'] }, canStop: boolean }, ['id', 'label', 'status']);
const systemPromptSnapshot = closed({revision:text,enabled:boolean,text:string,delivery:{enum:['native','unsupported']}},['revision','enabled','text','delivery']);
const run = closed({ waitingSubagents:list(text), systemPrompt:systemPromptSnapshot, continuedFrom:closed({runId:text,userEntryId:text,prompt:entry},['runId','userEntryId']), contextCompaction:closed({id:text,startedAt:text},['id','startedAt']), questionsEndedBy:text, fault:closed({kind:{enum:['protocol','transport','process']}},['kind']), supersededBy:text, stopRequested:boolean, canContinue:boolean, executionState:{enum:['active','ended','unknown']},resourcesReleased:boolean, attentionSettled:boolean, interrupted: boolean, contextUsage:closed({usedTokens:integer,usedRatio:{type:'number',minimum:0,maximum:1},windowTokens:integer},[]), id: text, participantId: text, provider: text, generation: text, status: { enum: ['starting', 'running', 'waiting-approval', 'waiting-question', 'stopping', 'stopped', 'tools-active', 'unknown', 'completed', 'failed'] }, accepted: boolean, tools: list(tool), model: text, modelAccountId: text, modelAccountIdentity: text, modelAccountRevision: text, modelSourceLabel: text, reasoningEffort: text, serviceTier: text, permissionMode, diagnostic: string, startedAt: text, updatedAt: text }, ['id', 'participantId', 'provider', 'generation', 'status', 'accepted', 'tools', 'startedAt', 'updatedAt']);
const participant = closed({ modelAccountId: text, model: text, id: text, provider: text, connectionId: text, label: text, deliveredThrough: integer, contextId: string }, ['id','provider','connectionId','label','deliveredThrough','contextId']);
const activity=closed({pendingSend:closed({state:{enum:['waiting','failed']},reason:string,updatedAt:text}),userInputAt:text,version:integer,seenThrough:integer,updatedAt:text,finalReplyAt:text,active:boolean,pendingDecisionCount:integer},['version','seenThrough','updatedAt','active']);
const titleState=closed({status:{enum:['pending','generating','generated','fallback','manual','failed','unavailable','unknown']},reason:string},['status']);
const stats=closed({modelExecutions:list(closed({accountId:text,accountLabel:text,model:text,count:integer})),agents:list(closed({label:text,count:integer})),models:list(closed({label:text,count:integer})),executions:list(closed({provider:text,model:text,count:integer}))},['agents','models']);
const waitingHandoff = closed({intent:{enum:['discussion','new-turn']},runId:text,participantId:text,generation:text,requestIds:{type:'array',minItems:1,maxItems:64,uniqueItems:true,items:text},answers:{type:'array',minItems:1,maxItems:64,items:closed({requestId:text,answer:{}})}},['runId','participantId','generation','requestIds']);
const draftFields = { waitingHandoff, continueRunId:text, skipHandoffSummary:boolean, expectedRevision: text, connectionId: text, text: { type: 'string', maxLength: 65536 }, model: text, modelAccountId: text, modelAccountIdentity: text, modelAccountRevision: text, modelSourceLabel: text, reasoningEffort: text, serviceTier: text, permissionMode, attachmentIds: { type: 'array', maxItems: attachmentLimits.count, items: text }, handoffSummary: text };
const pendingSend = closed({ waitingQuestions:list(request), id:text,revision:text,state:{enum:['waiting','dispatching','failed']},draft:closed(draftFields,['expectedRevision','connectionId','text']),reason:string,createdAt:text,updatedAt:text }, ['id','revision','state','draft','reason','createdAt','updatedAt']);
const forkedFrom = closed({conversationId:text,workspaceId:text,entryId:text,runId:text,throughSequence:integer,title:text,forkedAt:text});
const forkState = closed({status:{enum:['creating','ready','failed']},reason:string},['status']);
const childOf=closed({conversationId:text,workspaceId:text,title:string,createdAt:text,sourceRevision:text,throughSequence:integer,state:run.properties.status},['conversationId','workspaceId','title','createdAt','sourceRevision','throughSequence']);
const stopRequest=closed({id:text,runIds:list(text),createdAt:text,cancelledSend:closed({id:text,draft:closed(draftFields,['expectedRevision','connectionId','text'])})},['id','runIds','createdAt']);
const conversation = closed({ sessionCache:closed({input:integer,cached:integer}), assistantManaged: boolean, userArchived: boolean, nativeArchiveNotice: text, archived: boolean, stopRequest, forkedFrom, forkState, childOf, attachmentRevision:text, pendingSend, activity,titleState, id: text, workspaceId: text, cwd: text, taskId: text, taskIds: list(text), taskLinks: list(taskLink), workObjectLinks:list(workObjectLink), title: text, revision: text, hidden: boolean, updatedAt: text, participants: list(participant), entries: list(entry), run, retainedRuns:list(run), requests: list(request), nextEntryCursor: integer, searchSnippet: text }, ['id', 'workspaceId', 'cwd', 'title', 'revision', 'hidden', 'updatedAt', 'participants', 'entries', 'requests']);
const patchHeader=Object.fromEntries(Object.entries(conversation.properties).filter(([key])=>!['id','workspaceId','entries'].includes(key)));
const patchEntry=Object.fromEntries(Object.entries(entry.properties).filter(([key])=>!['id','text'].includes(key)));
const optionalKeys=(schema:typeof entry|typeof conversation|typeof run)=>({type:'array',uniqueItems:true,items:{enum:Object.keys(schema.properties).filter(key=>!schema.required.includes(key))}});
const patchRun=Object.fromEntries(Object.entries(run.properties).filter(([key])=>key!=='id'));
const conversationPatch=closed({runs:list(closed({id:text,changes:closed(patchRun,[]),unset:optionalKeys(run)},['id','changes'])),baseCursor:integer,baseRevision:text,changes:closed(patchHeader,[]),unset:optionalKeys(conversation),entryIds:{...list(text),uniqueItems:true},entries:list(entry),texts:list(closed({id:text,offset:integer,append:string,changes:closed(patchEntry,[]),unset:optionalKeys(entry)},['id','offset','append','changes']))},['baseCursor','baseRevision','changes','entries','texts','runs']);
const connectionModelPolicy = closed({
  account: { enum: ['native', 'source-required'] },
  gateway: closed({ protocol: { enum: ['responses', 'chat-completions', 'anthropic-messages'] } }, ['protocol']),
  native: closed({
    sourceProviders: list(text),
    exclusive: boolean,
    binding: { enum: ['gateway-lease', 'account-identity'] },
    defaultSourceAccountId: text,
    platformLogin: { enum: ['required-for-sources'] },
  }, ['sourceProviders', 'binding']),
}, ['account']);
const sendGate = closed({
  state: { enum: ['open', 'paused'] },
  reason: { enum: ['account-change', 'account-unconfirmed'] },
  diagnostic: string,
}, ['state']);
const connection = closed({ id: text, provider: text, label: text, revision: text, status: { enum: ['disconnected', 'connecting', 'not-authenticated', 'ready', 'expired', 'failed'] }, enabled: boolean, executable: text, configPath: text, account: closed({ label: string, loginMethod: string }, []), diagnostic: string, models: list(model), capabilities, modelPolicy: connectionModelPolicy, hostKeyringAuth: boolean, sendGate, loginAttempt: closed({ id: text, generation: text, state: { enum: ['initializing', 'waiting-browser', 'checking', 'completed', 'cancelled', 'expired', 'failed'] }, updatedAt: text, url: string, diagnostic: string }, ['id', 'generation', 'state', 'updatedAt']) }, ['id', 'provider', 'label', 'revision', 'status', 'enabled', 'models', 'capabilities']);
const controlFields = { expectedRevision: text, runId: text, participantId: text, generation: text };
const programCandidate = closed({ executable: text, source: { enum: ['configured', 'selected', 'path', 'managed', 'application', 'sdk'] }, label: text, version: text, compatible: boolean, repairRequired: boolean, diagnostic: string }, ['executable', 'source', 'label', 'compatible']);
const programCatalog = closed({ candidates: list(programCandidate), installation: closed({ label: text, version: text, url: text, canInstall: boolean, guidance: text, diagnostic: string }, ['label', 'version', 'url', 'canInstall']) });
const preparation = closed({ id: text, connectionId: text, generation: text, state: { enum: ['discovering', 'selection-required', 'installation-required', 'installing', 'connecting', 'waiting-login', 'ready', 'failed', 'cancelled'] }, message: text, updatedAt: text, catalog: programCatalog, connection }, ['id', 'connectionId', 'generation', 'state', 'message', 'updatedAt', 'connection']);

const serviceTier=closed({id:text,label:text,contextWindow:integer,reasoningEfforts:list(closed({id:text,label:text})),defaultReasoningEffort:text},['id','label']);
const offering = closed({kind:{enum:['model','combination']},family:text,upstreamProvider:text,upstreamProviderLabel:text,enabled:boolean,reportedContextWindow:{anyOf:[integer,{type:'null'}]},defaultContextWindow:integer,contextWindowOverride:integer,defaultServiceTier:text,serviceTiers:list(serviceTier), id: text, label: text, contextWindow: integer, maxOutputTokens: integer, images: boolean, tools: boolean, reasoningEfforts: list(closed({id: text, label: text})), defaultReasoningEffort: text, creditFactor: {type:'number',minimum:0}, preferredExecutor: text }, ['id','label','images','tools']);
const quota = closed({usageAllowed:boolean,balances:list(closed({currency:text,total:text,toppedUp:text,granted:text},['currency','total'])),stale:boolean,diagnostic:text,planLabel:text,windows:list(closed({id:text,label:text,groupLabel:text,remainingPercent:{type:'number',minimum:0,maximum:100},resetsAt:text,limitWindowSeconds:integer,remainingCredits:{type:'number',minimum:0},totalCredits:{type:'number',minimum:0}},['id','label','remainingPercent'])), observedAt: text, available: boolean, summary: text, remainingPercent: {type:'number',minimum:0,maximum:100}, resetsAt: text }, ['observedAt','available']);
const providerGroup = closed({id:text,label:text},['id','label']);
const providerAuthentication = closed({type:{enum:['oauth','api-key']},label:text,placeholder:text,description:text},['type','label']);
const providerSharing = {
  anyOf: [
    closed({ kind: { const: 'gateway' } }, ['kind']),
    closed({ kind: { const: 'executor-exclusive' }, executors: list(text), reason: text }, ['kind', 'executors', 'reason']),
  ],
};
const providerInference = { enum: ['gateway', 'none'] };
const providerPresentation = closed({
  vendorLabel: text,
  sourceLabel: text,
  quotaLabel: text,
  apiKeyHint: text,
  quotaStyle: { enum: ['usage-ring'] },
  quotaUnavailableNote: text,
  billing: closed({ url: text, label: text }, ['url', 'label']),
}, ['vendorLabel']);
const executorCompatibilityItem = closed({
  connectionId: text,
  compatible: boolean,
  reasonCode: text,
  reason: text,
}, ['connectionId', 'compatible']);
const modelProvider = closed({id:text,label:text,singleton:boolean,authentication:providerAuthentication,group:providerGroup,modeLabel:text,sharing:providerSharing,inference:providerInference,presentation:providerPresentation,custom:boolean,connectionId:text,linked:boolean},['id','label']);
const customModel = closed({id:text,label:text,contextWindow:{type:'integer',minimum:1,maximum:10000000}},['id']);
const modelProtocol = {enum:['chat-completions','responses','anthropic-messages','gemini']};
const customConfig = closed({protocol:modelProtocol,baseUrl:{type:'string',minLength:1,maxLength:2048},modelsPath:{type:'string',minLength:1,maxLength:2048,pattern:'^/(?!/)[^\\s?#]*$'},useApiKey:boolean,models:list(customModel)},['protocol','baseUrl','useApiKey','models']);
const customConfigure = closed({expectedRevision:text,prepareLocalGateway:boolean,label:text,baseUrl:{type:'string',minLength:1,maxLength:2048},protocol:modelProtocol,modelsPath:{type:'string',minLength:1,maxLength:2048,pattern:'^/(?!/)[^\\s?#]*$'},useApiKey:boolean,apiKey:{type:'string',minLength:1,maxLength:4096},models:list(customModel)},['label','baseUrl','protocol','useApiKey']);
const customDiscovery = closed({accountId:text,baseUrl:{type:'string',minLength:1,maxLength:2048},protocol:modelProtocol,modelsPath:{type:'string',minLength:1,maxLength:2048,pattern:'^/(?!/)[^\\s?#]*$'},useApiKey:boolean,apiKey:{type:'string',minLength:1,maxLength:4096}},['baseUrl','protocol','useApiKey']);
const customDiscoveryResult = closed({models:list(closed({id:text,label:text},['id'])),observedAt:text,incomplete:boolean,diagnostic:text},['models']);
const customTestResult = closed({status:{enum:['ok','no-catalog','auth-failed','unreachable']},models:list(closed({id:text,label:text},['id'])),observedAt:text,incomplete:boolean,diagnostic:text},['status','models']);
const modelDefaultItem = closed({modelAccountId:text,modelAccountIdentity:text,model:text,connectionId:text,executorOverride:boolean},['modelAccountId','modelAccountIdentity','model']);
const modelAccount = closed({connectionId:text,id: text, identity: text, provider: text, label: text, revision: text, enabled: boolean, sourceEnabled:boolean, status: {enum:['not-authenticated','ready','expired','failed','disconnected']},authType:{enum:['oauth','api-key']},singleton:boolean,group:providerGroup,modeLabel:text,sharing:providerSharing,inference:providerInference,presentation:providerPresentation,executorCompatibility:list(executorCompatibilityItem),preferredExecutor:text,credentialConfigured:boolean,accountLabel: text, custom:customConfig, models: list(offering), observedAt: text, checkedAt: text, quota, diagnostic: text, loginAttempt: closed({id: text, state: {enum:['initializing','waiting-browser','checking','completed','cancelled','expired','failed']},updatedAt:text,url:string,diagnostic:string},['id','state','updatedAt'])},['id','provider','label','revision','enabled','status','models']);
const catalogModel = {...offering, properties: {...offering.properties, accountId:text,accountIdentity:text,provider:text,accountLabel:text,modelId:text,accountRevision:text,available:boolean,observedAt:text,sharing:providerSharing,inference:providerInference,presentation:providerPresentation,executorCompatibility:list(executorCompatibilityItem),preferredExecutor:text,modelPreferredExecutor:text,providerPreferredExecutor:text}, required:[...offering.required,'accountId','accountIdentity','provider','accountLabel','modelId','accountRevision','available']};
const programUpgrade = closed({id:text,connectionId:text,expectedVersion:text,executable:string,state:{enum:['downloading','waiting','restarting','completed','failed','interrupted']},message:string,updatedAt:text,installedExecutable:text,currentVersion:text},['id','connectionId','expectedVersion','executable','state','message','updatedAt']);
const pushbackDelivery = closed({at:text,success:boolean,status:{type:'integer',minimum:100,maximum:599},kind:{enum:['event','test']}},['at','success','kind']);
const pushbackOption = closed({optionId:{type:'string',description:'回答时使用的稳定选项标识'},label:{type:'string',description:'展示标签'},description:{type:'string',description:'选项说明'}},['optionId','label']);
const pushbackQuestion = closed({questionId:{type:'string',description:'回答时使用的稳定问题标识'},question:{type:'string',description:'问题文本'},allowOther:{type:'boolean',description:'是否允许自由文本补充'},multiple:{type:'boolean',description:'是否允许多选'},options:list(pushbackOption)},['questionId','question','allowOther','multiple','options']);
const pushbackRequest = closed({requestId:text,kind:{enum:['approval','question']},title:text,description:{type:'string',description:'卡片说明；卡片没有说明时为空字符串'},runId:text,participantId:text,generation:text,conversationRevision:{type:'string',description:'事件生成时的对话修订，回答时作为 expectedRevision'},options:list(pushbackOption),questions:list(pushbackQuestion)},['requestId','kind','title','description','runId','participantId','generation','conversationRevision']);
const pushbackProgress = closed({text:{type:'string',description:'最新 assistant 中间消息全文，不截断'},elapsedMs:{type:'integer',minimum:0,description:'run 到本次推送已运行的毫秒数'},completedToolCount:{type:'integer',minimum:0,description:'已完成工具数'}},['text','elapsedMs','completedToolCount']);
const pushbackStall = closed({idleMs:{type:'integer',minimum:0,description:'连续无新记录的毫秒数'},lastActivityAt:{type:'string',description:'最后一次观察到消息、工具或状态变化的时间'}},['idleMs','lastActivityAt']);
const pushbackEvent = closed({eventId:text,type:{enum:['decision.requested','run.completed','run.failed','run.stopped','run.progress','run.stalled','events_dropped']},occurredAt:text,machine:closed({id:text,name:text},['id','name']),workspaceId:text,conversationId:text,title:text,runId:text,runStatus:run.properties.status,request:pushbackRequest,finalReply:{type:'string',description:'run 最终 assistant 回复全文，不截断；仅终态事件携带'},finalReplyUrl:{type:'string',description:'只返回该 run 最终回复的轻量读取地址；仅终态事件携带'},progress:pushbackProgress,stalled:pushbackStall,scopes:{type:'array',items:{type:'string'},description:'事件生成时当前凭据的权限数组'},allowFullAccess:{type:'boolean',description:'事件生成时当前凭据是否允许全部授权执行'},summary:{type:'string',maxLength:500},detailUrl:text,sequence:integer,mergedCount:integer,droppedCount:integer,droppedEventType:{enum:['decision.requested','run.completed','run.failed','run.stopped','run.progress','run.stalled']}},['eventId','type','occurredAt','machine','workspaceId','conversationId','title','scopes','allowFullAccess','summary','detailUrl','sequence']);
const conversationSummary = closed({id:text,title:text,runStatus:{anyOf:[run.properties.status,{type:'null'}]},updatedAt:text,active:boolean,pendingDecisionCount:integer},['id','title','runStatus','updatedAt','active','pendingDecisionCount']);
const stopObservedScope = closed({
  currentRunId: { anyOf: [text, { type: 'null' }] },
  targets: list(closed({ runId: text, participantId: text, generation: text })),
  pendingSendId: { anyOf: [text, { type: 'null' }] },
});
export const AGENT_OPERATION_SCHEMAS = {
  computerRelease: named('Cua',closed({current:string,latest:text,digest:text,available:boolean,checkedAt:text},['current','latest','digest','available','checkedAt'])),
  computerInstall: named('CuaInstall',closed({current:string,latest:text,digest:text},['current','latest','digest'])),
  computer: named('Computer',closed({revision:text,enabled:boolean,version:string,accessibility:boolean,screenRecording:boolean,diagnostic:string},['revision','enabled','version','accessibility','screenRecording','diagnostic'])),
  computerInput: named('ComputerInput',closed({expectedRevision:text,enabled:boolean},['expectedRevision','enabled'])),
  systemPrompt: named('HarnessSystemPrompt',closed({name:text,revision:text,enabled:boolean,text:string,defaultText:string},['name','revision','enabled','text','defaultText'])),
  systemPromptInput: named('HarnessSystemPromptInput',closed({expectedRevision:text,enabled:boolean,text:{type:'string',maxLength:16000}},['expectedRevision','enabled','text'])),
  pushbackSettings: named('AgentPushbackSettings',closed({credentialId:text,revision:text,state:{enum:['unconfigured','invalid','disabled','enabled']},url:string,hasSecret:boolean,rateLimitHour:integer,rateLimitMinute:integer,progressEnabled:boolean,stalledEnabled:boolean,lastDelivery:pushbackDelivery,recentDeliveries:list(pushbackDelivery)},['credentialId','revision','state','url','hasSecret','rateLimitHour','rateLimitMinute','progressEnabled','stalledEnabled'])),
  pushbackSettingsInput: named('AgentPushbackSettingsInput',closed({expectedRevision:text,enabled:boolean,url:{type:'string',maxLength:8192},secret:{type:'string',maxLength:4096},rateLimitHour:{type:'integer',minimum:1,maximum:100000},rateLimitMinute:{type:'integer',minimum:1,maximum:10000},progressEnabled:boolean,stalledEnabled:boolean},['expectedRevision','enabled','url'])),
  pushbackCredentialAccess: named('AgentPushbackCredentialAccess',closed({scopes:list(string),allowFullAccess:boolean},['scopes','allowFullAccess'])),
  pushbackSecret: named('AgentPushbackSecret',closed({secret:string})),
  pushbackTest: named('AgentPushbackTest',pushbackDelivery),
  pushbackEventsQuery: named('AgentPushbackEventsQuery',closed({after:{type:'string',maxLength:4096,pattern:'^\\d+$'},limit:{type:'integer',minimum:1,maximum:200}},[])),
  pushbackEvents: named('AgentPushbackEvents',closed({events:list(pushbackEvent),nextCursor:{anyOf:[text,{type:'null'}],description:'本页最后一条事件的 sequence；本页为空时返回请求中的 after；未传 after 且没有任何事件时为 null。'},hasMore:{type:'boolean',description:'以 nextCursor 作为 after 再次读取时是否还有更多事件。'}},['events','nextCursor','hasMore'])),
  pushbackMigrate: named('AgentPushbackMigrate',closed({url:{type:'string',maxLength:8192},secret:{type:'string',maxLength:4096}},['url','secret'])),
  pushbackMigrated: named('AgentPushbackMigrated',closed({migrated:boolean})),
  runFinalReply: named('AgentRunFinalReply',closed({runId:text,finalReply:string},['runId','finalReply'])),
  participation: named('AgentParticipation',participationViewSchema),
  participationSummary: named('AgentParticipationSummary',participationSummarySchema),
  participationQuery: named('AgentParticipationQuery', closed({runId:text})),
  participationSummaryQuery: named('AgentParticipationSummaryQuery', closed({from:text,to:text,provider:text,model:text,kind:{enum:['instruction','rule','skill-catalog','skill','capability','cli','script']},identity:text,version:text,cursor:{type:'string',maxLength:4096},limit:{type:'integer',minimum:1,maximum:200}},[])),
  programUpgrade: named('AgentProgramUpgrade', programUpgrade),
  programUpgradeInput: named('AgentProgramUpgradeInput', closed({expectedRevision:text,expectedVersion:text})),
  programUpdateCheck: named('AgentProgramUpdateCheck', closed({connectionId: text}, [])),
  programUpdates: named('AgentProgramUpdates', closed({programs: list(closed({connectionId:text,revision:text,provider:text,label:text,executable:text,managed:boolean,upgrade:programUpgrade,status:{enum:['unchecked','not-connected','available','latest','ahead','unknown','stale']},identityState:{enum:['consistent','changed','unobserved']},versionKind:{enum:['program','package']},packageName:text,updateUrl:string,currentVersion:text,currentReleaseVersion:text,latestVersion:text,releaseSource:text,repairRequired:boolean,compatible:boolean,checkedAt:text,diagnostic:string},['connectionId','revision','provider','label','status','identityState','versionKind','packageName','updateUrl']))})),
  runtimeRestart: named('runtime-restart', closed({expectedGeneration:text}, ['expectedGeneration'])),
  runtimeStatus: named('runtime-status', closed({instanceId:text,generation:text,pid:integer,currentDigest:text,pendingDigest:text,busy:boolean,accepting:boolean,reasons:list(closed({kind:text,count:integer})),diagnostic:string}, ['instanceId','generation','pid','currentDigest','busy','accepting','reasons'])),
  modelPreferences: named('AgentModelPreferences',closed({expectedRevision:text,sourceEnabled:boolean,models:{type:'array',minItems:1,maxItems:2000,items:closed({id:text,enabled:boolean,contextWindow:{anyOf:[{type:'integer',minimum:1,maximum:10000000},{type:'null'}]},preferredExecutor:{anyOf:[text,{type:'null'}]}},['id'])}},['expectedRevision'])),
  modelAccount: named('AgentModelAccount', modelAccount),
  modelAccounts: named('AgentModelAccounts', closed({accounts:list(modelAccount),providers:list(modelProvider)})),
  modelGatewayQuota: named('AgentModelGatewayQuota',closed({readAt:text,accounts:list(closed({provider:text,providerLabel:text,accountLabel:text,plan:text,balance:text,observedAt:text,unavailable:boolean,windows:list(closed({label:text,remainingPercent:{type:'number',minimum:0,maximum:100},resetsAt:text},['label']))},['provider','providerLabel','windows']))})),
  modelAccountUsage: named('AgentModelAccountUsage', closed({references:integer},['references'])),
  modelApiKey: named('AgentModelApiKey', closed({expectedRevision:text,apiKey:{type:'string',minLength:1,maxLength:4096}},['expectedRevision','apiKey'])),
  modelCustomConfigure: named('AgentModelCustomConfigure', customConfigure),
  modelCustomDiscovery: named('AgentModelCustomDiscovery', customDiscovery),
  modelCustomDiscoveryResult: named('AgentModelCustomDiscoveryResult', customDiscoveryResult),
  modelCustomTestResult: named('AgentModelCustomTestResult', customTestResult),
  modelExecutorPreference: named('AgentModelExecutorPreference', closed({expectedRevision:text,connectionId:{anyOf:[text,{type:'null'}]}},['expectedRevision','connectionId'])),
  modelDefaults: named('AgentModelDefaults', closed({defaultModel:{anyOf:[modelDefaultItem,{type:'null'}]},executorPreferences:{type:'object',additionalProperties:text}},['defaultModel','executorPreferences'])),
  modelDefaultsInput: named('AgentModelDefaultsInput', closed({defaultModel:{anyOf:[modelDefaultItem,{type:'null'}]}},['defaultModel'])),
  modelMagpieProbeInput: named('AgentModelMagpieProbeInput', closed({url:{type:'string',maxLength:2048}},[])),
  modelMagpieProbeResult: named('AgentModelMagpieProbeResult', closed({state:{enum:['not-installed','installed-stopped','running-no-upstream','running-models','wrong-service','unreachable']},url:text,version:text,managed:boolean,installed:boolean,modelCount:integer,diagnostic:text},['state','managed','installed','modelCount'])),
  modelMagpiePrepareStatus: named('AgentModelMagpiePrepareStatus', closed({phase:{enum:['idle','checking','downloading','verifying','starting','ready','failed']},downloadedBytes:integer,totalBytes:{anyOf:[integer,{type:'null'}]},percent:{anyOf:[{type:'number',minimum:0,maximum:100},{type:'null'}]},message:string,errorCode:text,updatedAt:text},['phase','downloadedBytes','totalBytes','percent','message','updatedAt'])),
  modelCatalog: named('AgentModelCatalog', {anyOf:[
    closed({revision:text,unchanged:{const:true}}),
    closed({revision:text,models:list(catalogModel),diagnostic:text,hasSnapshot:boolean},['models']),
  ]}),
  addModelAccount: named('AgentModelAccountAdd', closed({provider:text,label:text,custom:customConfigure,prepareLocalGateway:boolean},['provider'])),
  empty: named('AgentServiceEmptyRequest', closed({})),
  connection: named('AgentServiceConnection', connection),
  connectionAccountImpact: named('AgentServiceConnectionAccountImpact', closed({
    connectionId: text,
    hostKeyringAuth: boolean,
    activeConversations: list(closed({
      conversationId: text,
      workspaceId: text,
      title: string,
      runId: text,
      status: run.properties.status,
    }, ['conversationId', 'workspaceId', 'title', 'runId', 'status'])),
    references: integer,
  }, ['connectionId', 'hostKeyringAuth', 'activeConversations', 'references'])),
  connectionLogout: named('AgentServiceConnectionLogoutRequest', closed({
    expectedRevision: text,
    switchAccount: boolean,
  }, ['expectedRevision'])),
  connections: named('AgentServiceConnections', closed({ connections: list(connection) })),
  prepare: named('AgentServicePrepareRequest', closed({ expectedRevision: text, executable: { type: 'string', minLength: 1, maxLength: 4096 }, install: boolean }, ['expectedRevision'])),
  preparation: named('AgentServicePreparation', preparation),
  currentPreparation: named('AgentServiceCurrentPreparation', closed({ attempt: { anyOf: [preparation, { type: 'null' }] } })),
  connect: named('AgentServiceConnectRequest', closed({ expectedRevision: text, executable: text }, ['expectedRevision'])),
  revision: named('AgentServiceRevisionRequest', closed({ expectedRevision: text })),
  check: named('AgentServiceCheckRequest', closed({ expectedRevision: text }, [])),
  defaultWorkspace: named('AgentDefaultWorkspace', closed({ rootPath: text })),
  conversations: named('AgentConversationsPage', closed({ conversations: list({anyOf:[conversation,conversationSummary]}), nextCursor: text,total:integer,stats,activityCounts:closed({pendingSend:integer,sendFailed:integer,active:integer,running:integer,waiting:integer,unseen:integer,unknown:integer,attention:integer},['active','running','waiting','unseen','unknown','attention']) }, ['conversations'])),
  conversation: named('AgentConversation', conversation),
  seen: named('AgentConversationSeen',closed({through:integer})),
  seenResult: named('AgentConversationSeenResult',closed({activity})),
  fork: named('AgentConversationForkRequest', closed({expectedRevision:text,entryId:text,clientRequestId:text})),
  createChild: named('AgentConversationChildCreateRequest',closed({expectedRevision:text,clientRequestId:text})),
  entry: named('AgentConversationEntry',entry),
  create: named('AgentConversationCreateRequest', closed({ cwd: text, taskId: text, taskLinks:list(taskLink), workObjectLinks:list(workObjectLink), title: text }, [])),
  update: named('AgentConversationUpdateRequest', closed({ expectedRevision: text, archiveAction: { enum: ['archive','restore'] }, title: text, hidden: boolean, taskLinks:list(taskLink), workObjectLinks:list(workObjectLink), taskIds: list(text), taskId: { anyOf: [text, { type: 'null' }] } }, ['expectedRevision'])),
  draft: named('AgentConversationDraftRequest', closed(draftFields, ['expectedRevision', 'connectionId', 'text'])),
  send: named('AgentConversationSendRequest', closed({ ...draftFields, previewToken: text, clientRequestId: text }, ['expectedRevision', 'connectionId', 'text', 'clientRequestId'])),
  messages: named('AgentConversationMessagesRequest', closed({ text: {type:'string',maxLength:65536}, clientRequestId: text, expectedRevision: text, permissionMode }, ['text','clientRequestId'])),
  queueSend: named('AgentConversationQueueSendRequest', closed({...draftFields,clientRequestId:text,expectedPendingRevision:text,previousRunId:text},['expectedRevision','connectionId','text','clientRequestId'])),
  cancelPendingSend: named('AgentConversationCancelPendingSendRequest',closed({expectedPendingRevision:text})),
  control: named('AgentConversationControl', closed(controlFields)),
  sent: named('AgentConversationSendResult', closed({ run, conversation })),
  supplement: named('AgentConversationSupplementRequest', closed({ sameRunOnly: boolean, runId: text, participantId: text, generation: text, clientRequestId: text, text: {type:'string',maxLength:65536}, attachmentIds: {type:'array',maxItems:attachmentLimits.count,items:text} }, ['runId','participantId','generation','clientRequestId','text'])),
  supplemented: named('AgentConversationSupplementResult', closed({ conversation, delivery: {enum:['accepted','unknown','rejected','continued']} })),
  stopAll: named('AgentConversationStopAllRequest',closed({expectedRevision:text,clientRequestId:text,observedScope:stopObservedScope},['expectedRevision','clientRequestId'])),
  stop: named('AgentConversationStopRequest', closed({ ...controlFields, toolId: text }, Object.keys(controlFields))),
  historyPage: named('AgentConversationHistoryPage',closed({entries:list(entry),nextCursor:integer,truncatedIds:list(text),unavailable:list(closed({id:text,revision:text,reason:text}))},['entries','truncatedIds','unavailable'])),
  historyQuery: named('AgentConversationHistoryQuery',closed({sourceId:{type:'string',pattern:'^index-[a-f0-9]{64}\\.json$'},roundId:text,cursor:integer,limit:{type:'integer',minimum:1,maximum:100},view:{enum:['all','messages']}},['sourceId'])),
  reply: named('AgentConversationReplyRequest', closed({ ...controlFields, answer: {} })),
  preview: named('AgentConversationSendPreview', closed({ handoff, token: text, conversationId: text, revision: text, connectionId: text, model: text, modelAccountId: text, modelAccountIdentity: text, modelAccountRevision: text, modelSourceLabel: text, reasoningEffort: text, serviceTier: text, permissionMode, participantId: text, cwd: text, taskId: text, text: string, history: list(closed({ sequence: integer, role: string, provider: text, text: string }, ['sequence', 'role', 'text'])), sourceThrough: integer, inputBytes: integer, maxInputBytes: integer, fits: boolean, switching: boolean, diagnostic: string }, ['token', 'conversationId', 'revision', 'connectionId', 'permissionMode', 'cwd', 'text', 'history', 'sourceThrough', 'inputBytes', 'maxInputBytes', 'fits', 'switching'])),
  draftImages: named('AgentDraftImages', closed({ revision: text, images: list(closed({ id: text, name: text, mimeType: text, size: integer, frame:boolean, video:closed({duration:{type:'number',exclusiveMinimum:0},frames:list(closed({id:text,time:{type:'number',minimum:0}}))}) }, ['id','name','mimeType','size'])) })),
  draftImage: named('AgentDraftImageUpload', closed({ expectedRevision: text, name: {type:'string',minLength:1,maxLength:255}, mimeType: {enum:['image/png','image/jpeg','image/gif','image/webp','video/mp4','video/webm','video/quicktime',...documentTypes]}, frame:boolean, video:closed({duration:{type:'number',exclusiveMinimum:0},frames:{type:'array',minItems:1,maxItems:8,items:closed({id:text,time:{type:'number',minimum:0}})}}) }, ['expectedRevision','name','mimeType'])),
  removeDraftImage: named('AgentDraftImageRemove', closed({ expectedRevision: text, attachmentId: text })),
  startDraft: named('AgentDraftStart', closed({ ...Object.fromEntries(Object.entries(draftFields).filter(([key]) => key !== 'expectedRevision')), cwd: text, taskId: text, taskLinks:list(taskLink), workObjectLinks:list(workObjectLink), expectedDraftRevision: text, clientRequestId: text }, ['connectionId','text','expectedDraftRevision','clientRequestId'])),
  draftStarted: named('AgentDraftStarted', closed({ conversation })),
  submissionLookup: named('AgentSubmissionLookup', closed({ found: boolean, runId:text, accepted:boolean, conversation }, ['found'])),
  draftLookup: named('AgentDraftLookup', closed({ found: boolean, conversation }, ['found'])),
  attachment: named('AgentConversationAttachmentRequest', { ...closed({ expectedRevision: text, expectedAttachmentRevision: text, name: {type:'string',minLength:1,maxLength:255}, mimeType: { enum: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime', ...documentTypes] }, video: closed({ duration: { type: 'number', exclusiveMinimum: 0 }, frames: { type: 'array', minItems: 1, maxItems: 8, items: closed({ id: text, time: { type: 'number', minimum: 0 } }, ['id','time']) } }, ['duration','frames']) }, ['mimeType']), anyOf: [{properties:{expectedRevision:text},required:['expectedRevision']},{properties:{expectedAttachmentRevision:text},required:['expectedAttachmentRevision']}] }),
  attachmentResult: named('AgentConversationAttachmentResult', closed({ id: text, name: text, mimeType: text, size: integer, revision: text, attachmentRevision: text }, ['id','mimeType','size','revision'])),
  activitySummary: named('AgentActivitySummary', {anyOf:[
    closed({revision:text,unchanged:{const:true}}),
    closed({revision:text,conversations:list(conversation),pending:list(closed({conversationId:text,workspaceId:text,title:text,status:run.properties.status,count:integer})),nextCursor:text,total:integer,stats,activityCounts:closed({pendingSend:integer,sendFailed:integer,active:integer,running:integer,waiting:integer,unseen:integer,unknown:integer,attention:integer},['active','running','waiting','unseen','unknown','attention'])},['revision','conversations','pending']),
  ]}),
  pendingSummary: named('AgentPendingSummary', closed({conversations:list(closed({conversationId:text,workspaceId:text,title:text,status:run.properties.status,count:integer}))})),
  event: named('AgentConversationEvent', closed({ cursor: integer, generation: text, type: { enum: ['snapshot', 'conversation', 'connection'] }, workspaceId: text, conversationId: text, revision: text, payload: closed({ conversation, connection, patch:conversationPatch, delta:closed({baseCursor:integer,baseRevision:text,conversation:closed(Object.fromEntries(Object.entries(conversation.properties).filter(([key])=>key!=='entries')),conversation.required.filter(key=>key!=='entries')),entryIds:list(text),entries:list(entry)}) }, []) }, ['cursor', 'generation', 'type', 'revision', 'payload'])),
};

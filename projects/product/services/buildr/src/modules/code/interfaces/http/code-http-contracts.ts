import { compileJsonSchemaCatalog } from '../../../../infrastructure/contracts/json-schema-validator.ts';
const string = { type: 'string' }, text = { type: 'string', minLength: 1 };
const closed = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const checkoutId={type:'string',pattern:'^checkout-[a-f0-9]{64}$'};
const worktreeId=checkoutId;
const source = closed({ repositoryId: text,checkoutId:{anyOf:[checkoutId,{type:'null'}]},worktreeGroupId:{type:['string','null']},worktreeId:{anyOf:[{type:'null'},worktreeId]}, taskId: { type: ['string','null'] }, commitHash: { type: ['string','null'] }, location: text, version: text, kind: { enum: ['default','worktree','task','commit'] } },['repositoryId','taskId','commitHash','checkoutId','worktreeGroupId','location','version','kind']);
const explorerSource = closed({ repositoryId: text,checkoutId:{anyOf:[checkoutId,{type:'null'}]},worktreeGroupId:{type:['string','null']},worktreeId:{anyOf:[{type:'null'},worktreeId]}, taskId: { type: ['string','null'] }, commitHash: { type: ['string','null'] }, location: text, version: text, kind: { enum: ['default','worktree','task','commit','workspace'] } },['repositoryId','taskId','commitHash','checkoutId','worktreeGroupId','location','version','kind']);
const diagnostic = closed({ code: text, message: text, repositoryId: { type: ['string','null'] },worktreeId:{anyOf:[{type:'null'},worktreeId]} },['code','message','repositoryId']);
const entry = closed({ name: text, path: text, kind: { enum: ['directory','file','link'] }, ignored: { type: 'boolean' } });
const schema = (title: string, properties: Record<string, unknown>) => ({ $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://schemas.buildr.ai/http/code/' + title, title, ...closed(properties) });
const query=(title:string,properties:Record<string,unknown>,required:string[])=>({...schema(title,properties),required});
const locationQuery={repositoryId:text,checkoutId,worktreeId,taskId:text,commitHash:{type:'string',pattern:'^(?:[a-f0-9]{40}|[a-f0-9]{64})$'}};
const area = {enum:['unstaged','staged','untracked','working','commit']};
const revision = {type:'string',minLength:1,maxLength:200};
const editorCodeSelector=closed({kind:{const:'code'},repositoryId:text,checkoutId,path:text});
const editorProjectSelector=closed({kind:{const:'project'},projectCode:text,path:{type:'string',minLength:1,pattern:'\\.[mM][dD]$'}});
const editorWorkspaceSelector=closed({kind:{const:'workspace'},path:text});
const editorSelector={oneOf:[editorCodeSelector,editorProjectSelector,editorWorkspaceSelector]};
const editorFileProperties={selector:editorSelector,fileId:text,absolutePath:text,rootPath:text,path:text,sourceRevision:revision,locationLabel:text,versionLabel:text,version:text,kind:{enum:['text','markdown','unsupported']},content:string,revision,sizeBytes:{type:'integer',minimum:0},editable:{type:'boolean'},readonlyReason:{type:['string','null']},readonlyReasonCode:{type:['string','null']},protectedRanges:{type:'array',items:closed({from:{type:'integer',minimum:0},to:{type:'integer',minimum:0}})},observedAt:text};
export const CODE_HTTP_REQUESTS=Object.freeze({
  sourceControlWatch:query('CodeSourceControlWatchQuery',{cursor:{type:'string',minLength:1,maxLength:100,pattern:'^[a-f0-9-]{36}:[0-9]+$'}},[]),
  editorFile:{...query('CodeEditorFileQuery',{kind:{enum:['code','project','workspace']},repositoryId:text,checkoutId,projectCode:text,filePath:text},['kind','filePath']),oneOf:[{properties:{kind:{const:'code'},repositoryId:text,checkoutId,projectCode:false},required:['repositoryId','checkoutId']},{properties:{kind:{const:'project'},projectCode:text,repositoryId:false,checkoutId:false},required:['projectCode']},{properties:{kind:{const:'workspace'},repositoryId:false,checkoutId:false,projectCode:false}}]},
  saveFile:schema('CodeSaveFileRequest',{selector:editorSelector,expectedFileId:text,expectedSourceRevision:revision,expectedRevision:revision,content:string}),
  openFolder:schema('CodeOpenFolderRequest',{selector:editorSelector}),
  repositories:query('CodeRepositoriesQuery',{taskId:text,targetPath:{type:'string',minLength:1,maxLength:8192}},[]),
  directory:query('CodeDirectoryQuery',{...locationQuery,filePath:string,showIgnored:{enum:['true','false']}},['repositoryId']),
  file:query('CodeFileQuery',{...locationQuery,filePath:text,page:{type:'string',pattern:'^(?:0|[1-9][0-9]*)$'},line:{type:'string',pattern:'^[1-9][0-9]*$'},matchQuery:{type:'string',minLength:1,maxLength:200},expectedRevision:{type:'string',minLength:1,maxLength:200}},['repositoryId','filePath']),
  search:query('CodeSearchQuery',{...locationQuery,query:{type:'string',minLength:1,maxLength:200},mode:{enum:['name','content']},showIgnored:{enum:['true','false']}},['repositoryId','query']),
  sourceControl:query('CodeSourceControlQuery',{taskId:text,repositoryId:text,observation:{enum:['shared']}},[]),
  gitAttention:query('CodeGitAttentionQuery',{},[]),
  sourceControlInventory:query('CodeSourceControlInventoryQuery',{taskId:text},[]),
  syncContext:query('CodeSyncContextQuery',{repositoryId:text,worktreeId},['repositoryId','worktreeId']),
  sync:schema('CodeSyncRequest',{repositoryId:text,worktreeId,expectedRevision:revision}),
   repositoryClone:schema('CodeRepositoryCloneRequest',{repositoryId:text}),
  discardContext:query('CodeDiscardContextQuery',{repositoryId:text,worktreeId,filePath:text},['repositoryId','worktreeId']),
  discardChanges:{...schema('CodeDiscardChangesRequest',{repositoryId:text,worktreeId,path:text,expectedRevision:revision}),required:['repositoryId','worktreeId','expectedRevision']},
  commitContext:query('CodeCommitContextQuery',{repositoryId:text,worktreeId},['repositoryId','worktreeId']),
  branches:query('CodeBranchesQuery',{repositoryId:text,worktreeId},['repositoryId','worktreeId']),
  authors:query('CodeAuthorsQuery',{repositoryId:text,checkoutId,worktreeId,taskId:text,branch:{type:'string',minLength:1,maxLength:1024},expectedRevision:revision},['repositoryId']),
  history:query('CodeHistoryQuery',{repositoryId:text,checkoutId,worktreeId,taskId:text,branch:{type:'string',minLength:1,maxLength:1024},authorEmail:{type:'string',minLength:1,maxLength:320,pattern:'^[^\u0000\r\n]+$'},query:{type:'string',maxLength:200},limit:{type:'string',pattern:'^[1-9][0-9]*$'},cursor:{type:'string',maxLength:1000},expectedRevision:revision},['repositoryId']),
  branchSwitch:{...schema('CodeBranchSwitchRequest',{repositoryId:text,worktreeId,targetRef:{type:'string',minLength:1,maxLength:1024,pattern:'^refs/(heads|remotes)/.+'},expectedTargetHash:{type:'string',pattern:'^(?:[a-f0-9]{40}|[a-f0-9]{64})$'},expectedRevision:revision,localName:{type:'string',minLength:1,maxLength:1024}}),required:['repositoryId','worktreeId','targetRef','expectedTargetHash','expectedRevision']},
  commitChanges:schema('CodeCommitChangesRequest',{repositoryId:text,worktreeId,expectedRevision:revision,message:{type:'string',minLength:1,maxLength:32768},mode:{enum:['commit','commit-push','commit-sync']}}),
  fetch:schema('CodeFetchRequest',{repositories:{type:'array',minItems:1,maxItems:128,items:closed({repositoryId:text,expectedGitId:{anyOf:[{type:'null'},{type:'string',pattern:'^sha256-[a-f0-9]{64}$'}]},expectedCheckoutId:{anyOf:[{type:'null'},checkoutId]}})}}),
  push:schema('CodePushRequest',{repositoryId:text,worktreeId,expectedHead:{type:'string',pattern:'^(?:[a-f0-9]{40}|[a-f0-9]{64})$'},expectedPushRevision:revision}),
  commit:query('CodeCommitQuery',{...locationQuery,expectedRevision:revision},['repositoryId','commitHash']),
  diff:query('CodeDiffQuery',{...locationQuery,filePath:text,area,expectedRevision:revision},['repositoryId','filePath','area']),
  sourceFile:query('CodeSourceFileQuery',{...locationQuery,filePath:text,area,page:{type:'string',pattern:'^(?:0|[1-9][0-9]*)$'},line:{type:'string',pattern:'^[1-9][0-9]*$'},matchQuery:{type:'string',minLength:1,maxLength:200},expectedRevision:revision},['repositoryId','filePath']),
});
const fileProperties = { source, path: text, kind: {enum:['text','markdown','image','unsupported']}, content: string, mediaType: string, sizeBytes: {type:'integer'}, limitBytes: {type:'integer'}, truncated: {type:'boolean'}, digest: text, revision:text,page:{anyOf:[{type:'null'},closed({index:{type:'integer',minimum:0},total:{type:'integer',minimum:1},offset:{type:'integer',minimum:0},endOffset:{type:'integer',minimum:0},startLine:{type:'integer',minimum:1},endLine:{type:'integer',minimum:1},startsMidLine:{type:'boolean'},endsMidLine:{type:'boolean'},matchOffset:{type:'integer',minimum:0},matchEndOffset:{type:'integer',minimum:0}},['index','total','offset','endOffset','startLine','endLine','startsMidLine','endsMidLine'])]},observedAt:text, message:string };
const CODE_FILE_SCHEMAS = Object.freeze({
  repositories: schema('CodeRepositories', {
    repositories: { type: 'array', items: closed({ id: text, code: text, name: text, location: string, available: { type:'boolean' }, gitId:{type:['string','null']} }) },
    worktrees:{type:'array',items:closed({id:checkoutId,repositoryId:text,groupId:text,path:text,branch:{type:['string','null']},kind:{enum:['main','task','worktree']},isMain:{type:'boolean'},taskId:{type:['string','null']},available:{type:'boolean'}},['id','repositoryId','groupId','path','branch','kind','taskId','available'])},
    worktreeGroups:{type:'array',items:closed({id:text,name:text,kind:{enum:['main','task','worktree']},taskId:{type:['string','null']},repositoryIds:{type:'array',items:text}})},
    selectedRepositoryIds: { type:'array',items:text },selectedWorktreeGroupIds:{type:'array',items:text},scopeReason: string, diagnostics: {type:'array',items:diagnostic} }),
  directory: schema('CodeDirectory', { source: explorerSource, path: string, entries: {type:'array',items:entry}, truncated: {type:'boolean'}, limit: {type:'integer'}, observedAt: text }),
  file: schema('CodeFile', { ...fileProperties, source: explorerSource }),
  search: schema('CodeSearch', { source: explorerSource, matches:{type:'array',maxItems:100,items:closed({path:text,line:{type:['integer','null']},excerpt:string,occurrences:{type:'array',maxItems:200,items:closed({line:{type:'integer',minimum:1},excerpt:string})}},['path','line','excerpt'])}, scannedFiles:{type:'integer'}, truncated:{type:'boolean'}, limit:{type:'integer'}, diagnostics:{type:'array',items:diagnostic}, observedAt:text }),
});
const nullableText = {type:['string','null']}, nullableCount = {type:['integer','null'],minimum:0};
const imageFile = closed(fileProperties);
const readMeta = {readAt:text,observedRevision:text,coverage:closed({limit:{type:'integer',minimum:0},truncated:{type:'boolean'},nextCursor:nullableText}),diagnostics:{type:'array',items:diagnostic}};
const change = closed({repositoryId:text,worktreeId:{anyOf:[{type:'null'},worktreeId]},area,path:text,previousPath:nullableText,kind:{enum:['tracked','untracked']},status:{enum:['modified','untracked','added','deleted','renamed','conflicted']},additions:nullableCount,deletions:nullableCount,preview:nullableText,previewTruncated:{type:'boolean'}});
const branch = closed({name:text,hash:text,current:{type:'boolean'},upstream:nullableText});
const localBranch = closed({ref:text,name:text,hash:text,upstream:nullableText,worktreeId:{anyOf:[{type:'null'},worktreeId]},worktreeLocation:nullableText});
const branchEntry = closed({...localBranch.properties,kind:{enum:['local','remote']},remote:nullableText,current:{type:'boolean'},localBranch:{anyOf:[{type:'null'},localBranch]}});
const commitValue = closed({repositoryId:text,worktreeId:{anyOf:[{type:'null'},worktreeId]},hash:text,shortHash:text,subject:string,message:string,authorName:string,authorEmail:string,authoredAt:text,committedAt:text,parents:{type:'array',items:text},branches:{type:'array',items:text},tags:{type:'array',items:text},taskId:nullableText,taskTitle:nullableText,taskDiagnostic:nullableText});
const worktree=closed({worktreeId,name:text,location:text,isMain:{type:'boolean'},isRegistered:{type:'boolean'},available:{type:'boolean'},source:{anyOf:[{type:'null'},source]},status:{enum:['complete','partial','unavailable']},branch:nullableText,head:nullableText,upstream:nullableText,ahead:nullableCount,behind:nullableCount,taskId:nullableText,taskTitle:nullableText,taskDiagnostic:nullableText,fileCount:nullableCount,changes:{type:'array',items:change},observedRevision:nullableText,readAt:text,coverage:closed({fileLimit:{type:'integer',minimum:0},truncated:{type:'boolean'}}),diagnostics:{type:'array',items:diagnostic}});
const syncStage = closed({status:{enum:['not-requested','succeeded','failed','unavailable','unknown']},message:string});
const syncResult = closed({source,readAt:text,branch:nullableText,head:nullableText,upstream:nullableText,status:{enum:['succeeded','failed','unavailable','unknown']},message:string,fetch:syncStage,rebase:syncStage,push:syncStage});
const gitMutation = {source,commit:closed({completed:{type:'boolean'},hash:nullableText,message:string,status:{enum:['not-started','succeeded','failed','unknown']}}),push:closed({status:{enum:['not-requested','succeeded','failed','unavailable','unknown']},target:nullableText,message:string,retry:{anyOf:[{type:'null'},closed({expectedHead:text,expectedPushRevision:text})]}}),sync:{anyOf:[{type:'null'},syncResult]},effects:closed({indexUpdated:{type:'boolean'},warnings:{type:'array',items:string}})};
const sourceControlSchema = schema('CodeSourceControl',{...readMeta,repositories:{type:'array',items:closed({id:text,code:text,name:text,location:string,available:{type:'boolean'},gitId:nullableText,source:{anyOf:[{type:'null'},source]},status:{enum:['complete','partial','unavailable']},clone:{anyOf:[{type:'null'},closed({state:{enum:['cloning','failed']},diagnostic:nullableText,startedAt:nullableText})]},branch:nullableText,head:nullableText,upstream:nullableText,ahead:nullableCount,behind:nullableCount,fileCount:nullableCount,changes:{type:'array',items:change},observedRevision:nullableText,diagnostics:{type:'array',items:diagnostic},worktrees:{type:'array',items:worktree},worktreeCount:nullableCount,worktreeCoverage:closed({limit:{type:'integer',minimum:0},total:nullableCount,read:{type:'integer',minimum:0},truncated:{type:'boolean'}})})},selectedRepositoryIds:{type:'array',items:text},selectedWorktreeIds:{type:'array',items:worktreeId},selectedWorktrees:{type:'array',items:closed({repositoryId:text,worktreeId})},worktreeCoverage:closed({limit:{type:'integer',minimum:0},total:nullableCount,read:{type:'integer',minimum:0},truncated:{type:'boolean'}}),scopeReason:string});
export const CODE_HTTP_SCHEMAS=Object.freeze({...CODE_FILE_SCHEMAS,
  sourceControlWatch:{...schema('CodeSourceControlWatch',{cursor:text,repositoryIds:{type:'array',maxItems:256,items:text},refsRepositoryIds:{type:'array',maxItems:256,items:text},refreshAll:{type:'boolean'},diagnostics:{type:'array',items:text}}),required:['cursor','repositoryIds','refreshAll']},
  editorFile:{...schema('CodeEditorFile',{...editorFileProperties,imageContext:closed({documentDigest:text,sourceIdentity:text})}),required:Object.keys(editorFileProperties)},
  saveFile:{...schema('CodeSaveFile',{...editorFileProperties,imageContext:closed({documentDigest:text,sourceIdentity:text})}),required:Object.keys(editorFileProperties)},
  openFolder:schema('CodeOpenFolder',{requested:{const:true}}),
  syncContext:schema('CodeSyncContext',{source,revision:text,head:nullableText,branch:nullableText,target:nullableText,available:{type:'boolean'},reason:nullableText,ahead:nullableCount,behind:nullableCount,hasChanges:{type:'boolean'}}),
  sync:schema('CodeSync',syncResult.properties),
  repositoryClone:schema('CodeRepositoryClone',{status:{enum:['started','already-running','ready','unavailable']},diagnostic:nullableText}),
  discardContext:schema('CodeDiscardContext',{source,revision:text,paths:{type:'array',items:text},removePaths:{type:'array',items:text}}),
  discardChanges:schema('CodeDiscardChanges',{source,status:{enum:['succeeded','partial']},paths:{type:'array',items:text},message:string}),
  commitContext:schema('CodeCommitContext',{source,revision:text,head:nullableText,branch:nullableText,hasChanges:{type:'boolean'},fileCount:{type:'integer',minimum:0},push:closed({revision:text,target:nullableText,available:{type:'boolean'},reason:nullableText,ahead:{type:'integer',minimum:0}})}),
  commitChanges:schema('CodeGitMutationResult',gitMutation),
  push:schema('CodePushResult',gitMutation),
  fetch:schema('CodeFetch',{readAt:text,repositories:{type:'array',items:closed({repositoryId:text,gitId:nullableText,status:{enum:['succeeded','failed','unavailable','unknown']},message:string,remotes:{type:'array',items:closed({name:text,status:{enum:['succeeded','failed','unavailable','unknown']},message:string})}})}}),
  sourceControl:sourceControlSchema,
  gitAttention:schema('CodeGitAttention',{
    incomplete:{type:'boolean'},
    items:{type:'array',items:closed({repositoryId:text,repositoryName:text,worktreeId,location:text,branch:nullableText,head:nullableText,
      upstream:nullableText,ahead:nullableCount,behind:nullableCount,operations:{type:'array',items:text},conflicts:{type:'array',items:text},
      conflictCount:{type:'integer',minimum:0},kind:{enum:['operation','diverged','ahead','no-upstream','unknown']}})},
  }),
  sourceControlInventory:{...sourceControlSchema, $id:'https://schemas.buildr.ai/http/code/CodeSourceControlInventory', title:'CodeSourceControlInventory'},
  history:schema('CodeHistory',{...readMeta,source,branches:{type:'array',items:branch},commits:{type:'array',items:commitValue}}),
  branches:schema('CodeBranches',{...readMeta,source,branches:{type:'array',items:branchEntry}}),
  authors:schema('CodeAuthors',{...readMeta,source,currentAuthor:{anyOf:[{type:'null'},closed({name:string,email:text})]},authors:{type:'array',items:closed({name:string,email:text})}}),
  branchSwitch:schema('CodeBranchSwitch',{source,branch:nullableText,head:nullableText,upstream:nullableText,observedRevision:text,readAt:text,effects:closed({switched:{type:'boolean'},createdLocalBranch:nullableText})}),
  commit:schema('CodeCommit',{...readMeta,source,commit:commitValue,baseHash:nullableText,files:{type:'array',items:change}}),
  diff:{...schema('CodeDiff',{...readMeta,source,area,file:change,patch:nullableText,binary:{type:'boolean'},baseHash:nullableText,imagePreview:closed({before:{anyOf:[{type:'null'},imageFile]},after:{anyOf:[{type:'null'},imageFile]}})}),required:[...Object.keys(readMeta),'source','area','file','patch','binary','baseHash']},
  sourceFile:schema('CodeSourceFile',{...fileProperties,...readMeta}),
});
/** Only read operations participate in automatic CLI and read-worker routing. */
export const CODE_HTTP_PATHS=Object.freeze({repositories:'repositories',directory:'directory',file:'file',search:'search',sourceControl:'source-control',sourceControlInventory:'source-control-inventory',gitAttention:'git-attention',discardContext:'discard-context',commitContext:'commit-context',syncContext:'sync-context',branches:'branches',authors:'authors',history:'history',commit:'commit',diff:'diff',sourceFile:'source-file'});
const CODE_EDITOR_OPERATIONS=([{name:'editorFile',method:'GET',path:'editor-file'},{name:'saveFile',method:'POST',path:'save-file'},{name:'openFolder',method:'POST',path:'open-folder'},{name:'sourceControlWatch',method:'GET',path:'source-control-watch'}] as const).map(({name,method,path})=>({id:'code.'+name,owner:'code',method,path:'/code/'+path,disposition:'migrated-json',responseKind:'json',requestSchemaId:CODE_HTTP_REQUESTS[name].$id,successSchemaId:CODE_HTTP_SCHEMAS[name].$id,errorSchemaId:'https://schemas.buildr.ai/http/local-app/error/response/v1'}));
export const CODE_HTTP_OPERATIONS=Object.freeze([...CODE_EDITOR_OPERATIONS,...Object.entries(CODE_HTTP_PATHS).map(([name,operationPath])=>({id:'code.'+name,owner:'code',method:'GET',path:'/code/'+operationPath,disposition:'migrated-json',responseKind:'json',requestSchemaId:CODE_HTTP_REQUESTS[name as keyof typeof CODE_HTTP_PATHS].$id,successSchemaId:CODE_HTTP_SCHEMAS[name as keyof typeof CODE_HTTP_PATHS].$id,errorSchemaId:'https://schemas.buildr.ai/http/local-app/error/response/v1'})),...([{name:'discardChanges',path:'discard-changes'},{name:'branchSwitch',path:'branch-switch'},{name:'commitChanges',path:'commit-changes'},{name:'push',path:'push'},{name:'fetch',path:'fetch'},{name:'sync',path:'sync'},{name:'repositoryClone',path:'repository-clone'}] as const).map(({name,path})=>({id:'code.'+name,owner:'code',method:'POST',path:'/code/'+path,disposition:'migrated-json',responseKind:'json',requestSchemaId:CODE_HTTP_REQUESTS[name].$id,successSchemaId:CODE_HTTP_SCHEMAS[name].$id,errorSchemaId:'https://schemas.buildr.ai/http/local-app/error/response/v1'}))]);
export const CODE_HTTP_VALIDATORS = compileJsonSchemaCatalog([...Object.values(CODE_HTTP_SCHEMAS),...Object.values(CODE_HTTP_REQUESTS)]);

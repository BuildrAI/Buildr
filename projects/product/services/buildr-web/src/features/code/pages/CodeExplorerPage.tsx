import { useReloadField } from '../../../lib/reload-view';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Empty, Select, Spin, Tag } from 'antd';
import { CloseOutlined, FolderOutlined, InfoCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAppShell } from '../../../app/AppShellContext';
import { ReadingToggle } from '../../../components/ReadingToggle';
import { ObjectTabStrip } from '../../../components/ObjectTabStrip';
import { tabElementId } from '../../../lib/tab-navigation';
import { RepositoryFileBrowser, type RepositoryPreviewFile, type RepositoryTreeScope } from '../../workspace/components/RepositoryFileBrowser';
import { CodeTreePane } from '../components/CodeTreePane';
import { CodeExplorerNotices } from '../components/CodeExplorerNotices';
import { codeExplorerNoticesForMode } from '../code-explorer-notices';
import { useCodeExplorer, type CodeEntryRecoveryReason } from '../hooks/useCodeExplorer';
import { codeEntryRestoreCandidates } from '../code-entry-restore';
import { codeApi } from '../api/code-api';
import { WORKSPACE_ROOT_REPOSITORY_ID } from '../code-file-read';
import { useEditableFile } from '../hooks/useEditableFile';
import { useFileEditingContext } from '../../../app/FileEditingContext';
import { WorkspaceViewActiveContext } from '../../../app/pageTabs';
import { FileEditingPane } from '../../../components/file-editing/FileEditingPane';
import type { MarkdownReadingPosition } from '../../../components/file-editing/markdown-reading-position';
import { codeBrowserKey, codeLocationKey, codeReturnTarget, relativeCodeLink, type CodeTaskEntry } from '../code-navigation';
import { sourceControlDecorations } from '../source-control-decorations';
import { codeRepositoryCode, codeRepositoryLabel, codeWorktreeLabel } from '../code-source-labels';
import { workspaceHref } from '../../../lib/labels';
import { selectPopupGuard } from '../../../lib/select-popup';
import type { MarkdownRenderOptions } from '../../../markdown';
import '../code-explorer.css';

type OpenFile = {repositoryId:string;checkoutId?:string|null;path:string;commitHash?:string|null;line?:number};
const entrySignature=(entry:CodeTaskEntry)=>JSON.stringify([entry.file?.repositoryId||'',entry.file?.checkoutId||'',entry.file?.path||'',entry.file?.commitHash||'',entry.file?.line??null,entry.taskId||'',entry.origin||'',entry.from?.pathname||'']);
const entryFileMatches=(file:CodeTaskEntry['file']|undefined,active:OpenFile|undefined)=>Boolean(file&&active&&file.path===active.path&&(file.checkoutId||'')===(active.checkoutId||'')&&(file.repositoryId||'')===active.repositoryId&&(file.commitHash||'')===(active.commitHash||'')&&file.line===active.line);

const entryRecoveryMessage=(reason:CodeEntryRecoveryReason)=>reason==='recovered'
  ? '原文件所在工作树已不存在，历史版本已改用当前工作树读取。'
  : reason==='replaced'
    ? '原文件所在工作树已被重建或移除。可用当前工作树打开同一路径。'
    : reason==='unconfirmed'
      ? '暂时无法确认原文件所在工作树（目录读取不完整或工作树关联未确认）。请重试后再判断。'
      : reason==='ambiguous'
        ? '原文件所在工作树已被重建或移除。请选择要用于打开该文件的工作树。'
        : '原文件所在工作树已被重建或移除。当前没有可确认的对应工作树，请选择同代码库的工作树打开。';

export function CodeExplorerPage() {
  const panelId = useId();
  const {workspaceId,workspace,setBreadcrumbParts}=useAppShell();
  const viewActive=useContext(WorkspaceViewActiveContext);
  const location=useLocation(),navigate=useNavigate(),{message}=App.useApp();
  const state=useCodeExplorer(workspaceId||'',workspace?.rootPath,viewActive,location.state?.codeEntry?location.key:undefined,Boolean(location.state?.codeEntry?.observationId));
  const [host,setHost]=useState<HTMLDivElement|null>(null),[treeHidden,setTreeHidden]=useReloadField<boolean>('explorer:treeHidden',window.innerWidth<680);
  const [sourcePickerOpen,setSourcePickerOpen]=useState(false);
  const [processed,setProcessed]=useState(''),[media,setMedia]=useState<Record<string,string>>({});
  const [selection,setSelection]=useState<{key:string;lines:[number,number]|null}>({key:'',lines:null});
  const [readQuery,setReadQuery]=useState('');
  useEffect(()=>{setBreadcrumbParts(['代码','资源管理器']);},[setBreadcrumbParts]);
  const active=state.active,file=active?state.files[active.key]:undefined;
  const writtenEntry=useRef(''),syncCursor=useRef<{active:string;location:string}|null>(null);
  useEffect(()=>{
    if(processed===location.key)return;
    setProcessed(location.key);
    const entry=location.state?.codeEntry as CodeTaskEntry|undefined;
    // This is the entry we just wrote for the open tab; re-applying it would only reopen it.
    if(entry&&entrySignature(entry)===writtenEntry.current)return;
    if(entry){
      if(location.state?.revealFileTree===true)setTreeHidden(false);
      void state.applyEntry(entry);
    }else state.clearEntry();
  },[location.key,location.state,processed,state.applyEntry,state.clearEntry]);
  // Keep the history entry describing the file actually open. Otherwise a reload
  // re-applies the stale entry from an earlier open and the file appears lost.
  // Only an in-page change is written here: an external navigation brings its own
  // entry, and a hidden retained page must not navigate the whole app.
  const workspaceRootName=workspace?.rootPath?.split(/[\\/]/).filter(Boolean).at(-1)||'工作空间目录';
  const workspaceSourceLocation={repositoryId:WORKSPACE_ROOT_REPOSITORY_ID};
  const workspaceBrowserId=codeBrowserKey(workspaceSourceLocation);
  const workspaceRootPrefix=state.directoryKey(workspaceSourceLocation,'');
  const workspaceRootDirectory=state.directories[workspaceRootPrefix];
  const workspaceRootError=state.directoryErrors[workspaceRootPrefix];
  const isWorkspaceActive=active?.repositoryId===WORKSPACE_ROOT_REPOSITORY_ID;
  const activeMember=active&&!isWorkspaceActive?state.catalog?.worktrees.find(member=>member.repositoryId===active.repositoryId&&member.id===active.checkoutId):undefined;
  useEffect(()=>{
    const signature=(active?.key||'')+':'+(active?.line??''),previous=syncCursor.current;
    syncCursor.current={active:signature,location:location.key};
    if(!viewActive||!previous||previous.active===signature||previous.location!==location.key)return;
    if(!active)return;
    if(!isWorkspaceActive&&(!active.checkoutId||!activeMember))return;
    const saved=location.state?.codeEntry as CodeTaskEntry|undefined;
    if(entryFileMatches(saved?.file,active))return;
    const entry:CodeTaskEntry=isWorkspaceActive
      ?{...(saved||{}),file:{repositoryId:WORKSPACE_ROOT_REPOSITORY_ID,path:active.path,line:active.line},taskId:saved?.taskId,from:saved?.from||{pathname:location.pathname,search:location.search,hash:location.hash,state:location.state}}
      :{...(saved||{}),file:{repositoryId:active.repositoryId,checkoutId:active.checkoutId!,path:active.path,commitHash:active.commitHash||undefined,line:active.line},taskId:saved?.taskId,from:saved?.from||{pathname:location.pathname,search:location.search,hash:location.hash,state:location.state}};
    writtenEntry.current=entrySignature(entry);
    navigate({pathname:location.pathname,search:location.search,hash:location.hash},{replace:true,state:{...location.state,codeEntry:entry}});
  },[viewActive,active?.key,active?.line,active?.repositoryId,active?.checkoutId,active?.commitHash,active?.path,isWorkspaceActive,activeMember?.id,location.key,location.state,location.pathname,location.search,location.hash,navigate]);
  const openActiveFolder = workspaceId && active && !active.commitHash && (isWorkspaceActive || active.checkoutId)
    ? () => codeApi.openFolder(workspaceId, {
        selector: isWorkspaceActive
          ? { kind: 'workspace', path: active.path }
          : { kind: 'code', repositoryId: active.repositoryId, checkoutId: active.checkoutId!, path: active.path },
      })
    : undefined;
  // The reader can unmount while the next tab is loading or uses another surface.
  const tabReadingPositions=useRef(new Map<string,MarkdownReadingPosition>());
  const editing=useFileEditingContext();
  const currentText=Boolean(active&&!active.commitHash&&(isWorkspaceActive||active.checkoutId)&&file&&!file.page&&!file.truncated&&(file.kind==='markdown'||file.kind==='text')&&!state.fileErrors[active.key]);
  const editableSelector=currentText&&active
    ?isWorkspaceActive
      ?{kind:'workspace' as const,path:active.path}
      :active.checkoutId
        ?{kind:'code' as const,repositoryId:active.repositoryId,checkoutId:active.checkoutId,path:active.path}
        :null
    :null;
  const editable=useEditableFile(workspaceId,editableSelector,file?.observedAt,file?.editorSnapshot);
  const editorSession=editable.file?editing.sessions[editable.file.id]:undefined;
  const markdownContent=editorSession?.content??file?.content??'';
  const imageHrefs=useMemo(()=>[...new Set([...markdownContent.matchAll(/!\[[^\]]*\]\(([^\s)]+)(?:\s+[^)]*)?\)/g)].map(match=>match[1]))].slice(0,8),[markdownContent]);
  const selectedRepo=!isWorkspaceActive?state.catalog?.repositories.find(r=>r.id===active?.repositoryId):undefined;
  const selectedMember=!isWorkspaceActive?state.catalog?.worktrees.find(member=>member.repositoryId===active?.repositoryId&&member.id===active?.checkoutId):undefined;
  const recoverySuccessor=state.entryRecovery?.successor;
  const recoveryMember=recoverySuccessor?state.catalog?.worktrees.find(member=>member.repositoryId===recoverySuccessor.repositoryId&&member.id===recoverySuccessor.checkoutId):undefined;
  const recoveryLabel=recoveryMember?codeWorktreeLabel(recoveryMember,state.catalog?.worktrees).name:'';
  const recoveryCandidates=state.entryRecovery&&state.entry?.file&&state.catalog&&(state.entryRecovery.reason==='ambiguous'||state.entryRecovery.reason==='missing')
    ?codeEntryRestoreCandidates(state.catalog,state.entryRecovery.repositoryId,state.entry.file,state.entry.taskId).flatMap(member=>{
      const label=codeWorktreeLabel(member,state.catalog!.worktrees);
      return [{value:member.id,label:label.name,role:[label.role,member.branch].filter(Boolean).join(' · '),title:member.path}];
    })
    :[];
  const treeRepositories=useMemo<RepositoryTreeScope[]>(()=>state.sources.map(({id,source,kind,member,location:sourcePath})=>{
    const prefix=state.directoryKey(source,'');
    const directories=Object.entries(state.directories).filter(([key])=>key.startsWith(prefix)).map(([,value])=>value);
    const items=new Map<string,RepositoryPreviewFile>();
    const decoration=sourceControlDecorations(state.sourceControl.data,source.repositoryId,source.checkoutId,kind==='workspace'||Boolean(source.commitHash));
    for(const directory of directories)for(const item of directory.entries)items.set(item.path,{path:item.path,content:'',kind:'text',directory:item.kind==='directory',link:item.kind==='link',ignored:item.ignored,status:item.kind==='directory'?undefined:decoration.files.get(item.path),hasChanges:item.kind==='directory'&&decoration.directories.has(item.path)});
    const observed=directories.find(dir=>dir.path==='');
    if(kind==='workspace'||!member){
      return {id,repositoryId:WORKSPACE_ROOT_REPOSITORY_ID,kind:'workspace' as const,name:workspaceRootName,fullName:workspace?.rootPath||workspaceRootName,
        location:observed?.source.location||sourcePath,locationLabel:'工作空间目录',version:observed?.source.version,files:[...items.values()],hasChanges:false};
    }
    const label=codeWorktreeLabel(member,state.catalog?.worktrees);
    const locationLabel=(source.commitHash?'历史提交 · ':'')+label.name,repository=state.catalog?.repositories.find(r=>r.id===member.repositoryId);
    return {id,repositoryId:member.repositoryId,kind:'repository' as const,name:repository?codeRepositoryCode(repository):member.repositoryId,fullName:repository?codeRepositoryLabel(repository):member.repositoryId,
      location:observed?.source.location||member.path,locationLabel,version:source.commitHash||observed?.source.version,files:[...items.values()],hasChanges:decoration.hasChanges};
  }),[state.sources.map(item=>item.id+':'+item.available).join(','),state.catalog,state.directories,state.showIgnored,state.directoryKey,state.sourceControl.data,workspace?.rootPath,workspaceRootName]);
  const loadedKeys=state.sources.flatMap(({id,source})=>{
    const prefix=state.directoryKey(source,'');
    return [...new Set([...Object.keys(state.directories),...Object.keys(state.directoryErrors)])].filter(key=>key.startsWith(prefix)).map(key=>id+'::'+key.slice(prefix.length));
  });
  const files:RepositoryPreviewFile[]=file?[{path:file.path,kind:file.kind,content:file.content,image:file.kind==='image'?file.content:undefined}]:[];
  const sourceName=(browserId:string)=>{
    if(browserId===workspaceBrowserId)return workspaceRootName;
    const item=state.sources.find(source=>source.id===browserId),repo=state.catalog?.repositories.find(r=>r.id===item?.source.repositoryId);
    return (repo?codeRepositoryLabel(repo):'')+(item?.member?' · '+codeWorktreeLabel(item.member,state.catalog?.worktrees).name:'')+(item?.source.commitHash?' · '+item.source.commitHash.slice(0,7):'');
  };
  const searchResults=state.searchResults.flatMap(result=>result.matches.map(match=>({path:match.path,kind:'text' as const,content:'',repositoryId:result.browserId,sourceRepositoryId:result.repositoryId,repositoryName:sourceName(result.browserId),line:match.line||undefined,excerpt:match.excerpt,occurrences:match.occurrences})));
  const searchPartial=state.searchResults.some(result=>result.truncated);
  const directoryFailures=state.sources.flatMap(({source,id,location:sourcePath})=>{
    const prefix=state.directoryKey(source,'');return Object.entries(state.directoryErrors).filter(([key])=>key.startsWith(prefix)).map(([key,error])=>sourceName(id)+' · '+sourcePath+(key.slice(prefix.length)?'/'+key.slice(prefix.length):'')+'：'+error);
  });
  const partial=state.sources.some(({source})=>Object.entries(state.directories).some(([key,dir])=>key.startsWith(state.directoryKey(source,''))&&dir.truncated));
  const returnTarget=codeReturnTarget(state.entry,workspaceHref(workspaceId,''));
  const returnToSource=()=>{if(!returnTarget)return;const {from}=returnTarget;navigate({pathname:from.pathname,search:from.search,hash:from.hash},{state:from.state});};
  const openFile=(id:string,path:string,line?:number,matchQuery?:string)=>{const source=state.locationFor(id);if(!source)return;state.open(source,path,line,false,matchQuery);if(window.innerWidth<680)setTreeHidden(true);};
  const onSearch=useCallback((query:string,mode:'name'|'content')=>{setReadQuery(mode==='content'?query:'');state.search(query,mode);},[state.search]);
  const markdownOptions: MarkdownRenderOptions = {
    allowRelativeLinks: true,
    allowParentRelativeLinks: true,
    imageResolver: href => media[href] ? { href: media[href] } : null,
    onRelativeLinkClick: href => {
      if (!active) return;
      const path = relativeCodeLink(active.path, href);
      if (path) state.open(active, path);
      else message.info('此链接不在当前代码库内。');
    },
  };
  // Resolve relative document media through the same repository/version reader; never construct filesystem URLs.
  useEffect(()=>{
    setMedia({});if(!active||file?.kind!=='markdown'||file.page||!workspaceId)return;
    const controller=new AbortController();let alive=true;
    void Promise.allSettled(imageHrefs.map(async href=>{const path=relativeCodeLink(active.path,href);if(!path)return;const image=await codeApi.file(workspaceId,{repositoryId:active.repositoryId,checkoutId:active.checkoutId,taskId:active.taskId,commitHash:active.commitHash,path},controller.signal);if(image.kind==='image'&&alive)setMedia(previous=>({...previous,[href]:image.content}));}));
    return()=>{alive=false;controller.abort();};
  },[workspaceId,active?.key,imageHrefs.join('\n')]);
  const fileTabs=state.tabs.map(tab=>{
    const name=tab.path.split('/').at(-1)||tab.path;
    const isWorkspaceTab=tab.repositoryId===WORKSPACE_ROOT_REPOSITORY_ID;
    const repo=!isWorkspaceTab?state.catalog?.repositories.find(r=>r.id===tab.repositoryId):undefined;
    const duplicate=state.tabs.some(other=>other.key!==tab.key&&other.path.split('/').at(-1)===name);
    const member=!isWorkspaceTab?state.catalog?.worktrees.find(item=>item.id===tab.checkoutId):undefined;
    const worktreeName=isWorkspaceTab?'工作空间目录':member?codeWorktreeLabel(member,state.catalog?.worktrees).name:'未知工作树';
    const sourceLabel=duplicate
      ?(isWorkspaceTab?workspaceRootName:repo?.code||repo?.name||tab.repositoryId)+' · '+worktreeName+(tab.commitHash?' · '+tab.commitHash.slice(0,7):'')
      :tab.commitHash?tab.commitHash.slice(0,7):'';
    return {key:tab.key,kind:/\.md$/i.test(tab.path)?'doc' as const:'svc' as const,
      title:(isWorkspaceTab?workspaceRootName:repo?codeRepositoryLabel(repo):'')+' / '+tab.path+' · '+worktreeName+' · '+(tab.commitHash||(isWorkspaceTab?workspace?.rootPath:member?.path)||'当前文件'),
      label:<>{name}{sourceLabel&&<Tag color={tab.commitHash?'gold':undefined}>{sourceLabel}</Tag>}</>,
      accessibleLabel:name+(sourceLabel?' '+sourceLabel:''),closeLabel:'关闭文件 '+tab.path};
  });
  const repositoryOptions=(state.catalog?.repositories||[]).map(repo=>({value:repo.id,label:codeRepositoryCode(repo),title:codeRepositoryLabel(repo)}));
  const singleRepository=state.scope.length===1;
  const worktreeMembers=(state.catalog?.worktrees||[]).filter(member=>singleRepository&&member.repositoryId===state.scope[0]);
  const selectedWorktree=singleRepository&&state.browseMode==='repositories'&&state.sources.length===1?state.sources[0].member:undefined;
  const worktreeOptions=worktreeMembers.map(member=>{
    const label=codeWorktreeLabel(member,worktreeMembers);
    return {value:member.id,label:label.name,role:[label.role,member.branch,member.available?'':'暂不可用'].filter(Boolean).join(' · '),title:member.path,disabled:!member.available};
  });
  const taskFallback=Boolean(state.entry?.taskId&&state.catalog&&!state.catalog.worktreeGroups.some(group=>group.kind==='task'&&group.taskId===state.entry!.taskId));
  const inScope=Boolean(active&&state.sources.some(item=>codeLocationKey(item.source)===codeLocationKey(active)));
  const includeActive=()=>{
    if(!active)return;
    if(active.repositoryId===WORKSPACE_ROOT_REPOSITORY_ID){state.resetToWorkspaceRoot();return;}
    const member=state.catalog?.worktrees.find(item=>item.id===active.checkoutId);
    if(!member){message.info('此文件的工作树暂不可确认，请从目录选择实际来源。');return;}
    state.setSourceFilters([active.repositoryId],'checkout:'+member.id);
  };
  const activeScopeLabel=useMemo(()=>{
    if(state.browseMode==='workspace')return `工作空间 · ${workspaceRootName}`;
    if(selectedWorktree&&singleRepository){
      const repo=state.catalog?.repositories.find(r=>r.id===state.scope[0]);
      return `${repo?codeRepositoryCode(repo):state.scope[0]} · ${codeWorktreeLabel(selectedWorktree,worktreeMembers).name}`;
    }
    if(state.scope.length===1){
      const repo=state.catalog?.repositories.find(r=>r.id===state.scope[0]);
      return repo?codeRepositoryCode(repo):state.scope[0];
    }
    if(state.scope.length>1)return `已选 ${state.scope.length} 个代码库`;
    if(state.catalog&&!state.catalog.repositories.length)return '未登记代码库';
    return state.catalog?`全部代码库 (${state.catalog.repositories.length})`:'代码库与工作树';
  },[state.browseMode,workspaceRootName,selectedWorktree,singleRepository,state.catalog,state.scope,worktreeMembers]);
  let treeEmpty: ReactNode;
  let readerEmpty: ReactNode;
  if(state.browseMode==='workspace'){
    if(!workspace?.rootPath){
      treeEmpty=<div className="repository-tree-status"><Spin size="small" /><span>正在读取工作空间目录…</span></div>;
      readerEmpty=<Empty description="正在读取工作空间目录…" />;
    }else if(!workspaceRootDirectory&&!workspaceRootError){
      readerEmpty=<Empty description="从目录选择一个文件" />;
    }else if(workspaceRootError&&!workspaceRootDirectory){
      treeEmpty=<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="工作空间目录暂不可读取" />;
      readerEmpty=<Empty description="工作空间目录暂不可读取" />;
    }else if(workspaceRootDirectory?.entries.length===0){
      readerEmpty=<Empty description="当前工作空间目录为空" />;
    }
  }else if(!state.catalog&&!state.catalogError){
    treeEmpty=<div className="repository-tree-status"><Spin size="small" /><span>正在读取代码库…</span></div>;
    readerEmpty=<Empty description="正在读取代码库…" />;
  }else if(state.catalogError&&!state.catalog){
    treeEmpty=<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="代码库目录读取失败" />;
    readerEmpty=<Empty description="代码库目录暂不可读取" />;
  }else if(state.catalog?.repositories.length===0){
    treeEmpty=<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无已登记代码库" />;
    readerEmpty=<Empty description="工作空间尚未登记代码库"><Button type="primary" onClick={()=>{state.resetToWorkspaceRoot();setSourcePickerOpen(false);}}>浏览工作空间目录</Button></Empty>;
  }else if(state.catalog&&state.catalog.repositories.length>0&&!state.sources.length){
    treeEmpty=<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的共同工作树" />;
    readerEmpty=<Empty description="所选代码库与工作树没有共同目录，请调整筛选。" />;
  }
  const context=<section className={`code-root-selectors directory-browse-source${state.browseMode==='repositories'?' is-selected':''}`} aria-label="浏览范围切换">
    <div className="directory-browse-source-row">
      <span className="directory-browse-source-current" title={state.browseMode==='workspace'?(workspace?.rootPath||'工作空间目录'):activeScopeLabel}>
        <FolderOutlined />
        <span>{activeScopeLabel}</span>
      </span>
      <div className="directory-browse-source-actions">
        <Button size="small" type="text" className="directory-browse-source-toggle" aria-expanded={sourcePickerOpen} onClick={()=>setSourcePickerOpen(open=>!open)}>
          {state.browseMode==='workspace'?(sourcePickerOpen?'收起':'切换代码库'):(sourcePickerOpen?'收起':'切换')}
        </Button>
        {state.browseMode==='repositories'&&<Button size="small" type="text" className="directory-browse-source-clear" icon={<CloseOutlined />} title="返回工作空间目录" aria-label="返回工作空间目录" onClick={()=>{state.resetToWorkspaceRoot();setSourcePickerOpen(false);}} />}
      </div>
    </div>
    {sourcePickerOpen&&<div className="directory-browse-source-fields">
      {state.browseMode==='workspace'&&state.catalogError&&<Alert type="warning" showIcon message={state.catalogError} action={<Button size="small" onClick={()=>void state.refreshCatalog().catch(error=>message.error(String(error)))}>重试</Button>} />}
      <label>
        <span>代码库</span>
        <Select mode="multiple" size="small" optionFilterProp="title" allowClear maxTagCount={1} classNames={{popup:{root:'code-source-picker-popup'}}} aria-label="筛选代码库" placeholder={repositoryOptions.length?'全部代码库':'暂无已登记代码库'} disabled={!repositoryOptions.length} value={state.browseMode==='repositories'?state.scope:[]} onChange={state.setScope} options={repositoryOptions} popupRender={selectPopupGuard} />
      </label>
      <label>
        <span>工作树</span>
        <Select allowClear showSearch size="small" optionFilterProp="label" classNames={{popup:{root:'code-source-picker-popup'}}} aria-label="筛选工作树" placeholder={singleRepository&&state.browseMode==='repositories'?"选择工作树":"先选择一个代码库"} disabled={state.browseMode!=='repositories'||!singleRepository} value={selectedWorktree?.id} onChange={id=>state.setWorktreeScope(id?'checkout:'+id:undefined)} options={worktreeOptions} popupRender={selectPopupGuard} optionRender={option=><div className="code-worktree-option" data-code-worktree-id={option.value} data-code-worktree-group={worktreeMembers.find(member=>member.id===option.value)?.groupId} title={option.data.title}><span>{option.data.label}</span>{option.data.role&&<small>{option.data.role}</small>}</div>} />
      </label>
      <div className="code-browse-source-footer">
        <small className="code-browse-source-hint">{taskFallback?'任务没有独立目录，可在上方选择其他目录。':!repositoryOptions.length&&state.catalog?'工作空间尚未登记代码库，当前浏览工作空间根目录。':'选择已登记代码库或工作树查看'}</small>
        {state.browseMode==='workspace'&&repositoryOptions.length>0&&<Button size="small" type="link" onClick={()=>state.enterRepositoriesMode()}>查看全部代码库</Button>}
        {state.browseMode==='repositories'&&<Button size="small" type="link" onClick={()=>{state.resetToWorkspaceRoot();setSourcePickerOpen(false);}}>返回工作空间目录</Button>}
      </div>
    </div>}
  </section>;
  return <div className="code-explorer-stage">
    <CodeTreePane hidden={treeHidden} onHost={setHost} storageKey={`buildr.code.tree-width.${workspaceId}`} />
    <div className="code-file-stage">
      <div className="code-file-tabstrip">
        <ObjectTabStrip panelId={panelId} className="code-open-files" label="打开的文件" tabs={fileTabs} active={active?.key} onActivate={key=>{const tab=state.tabs.find(item=>item.key===key);if(tab)state.activate(tab);}} onClose={key=>{tabReadingPositions.current.delete(key);state.close(key);}} />
        {returnTarget&&<Button size="small" type="text" onClick={returnToSource}>{returnTarget.label}</Button>}
        {(state.tabs.length > 0 || treeHidden) && <ReadingToggle iconOnly className="code-reading-toggle" expanded={treeHidden} onToggle={()=>setTreeHidden(value=>!value)} />}
      </div>
      {state.browseMode==='repositories'&&state.catalogError&&<Alert type="warning" message={state.catalogError} action={<Button onClick={()=>void state.refreshCatalog().catch(error=>message.error(String(error)))}>重试</Button>} />}
      {state.entryRecovery&&<Alert type="warning" showIcon message={entryRecoveryMessage(state.entryRecovery.reason)} description={state.entryRecovery.path} action={state.entryRecovery.reason==='unconfirmed'&&state.entry?<Button size="small" onClick={()=>void state.applyEntry(state.entry!)}>重试</Button>
        :recoverySuccessor?<Button size="small" onClick={()=>state.recoverEntry()}>{recoveryLabel?'用 '+recoveryLabel+' 打开':'用当前工作树打开'}</Button>
        :recoveryCandidates.length>0?<Select size="small" style={{minWidth:200}} placeholder="选择工作树打开" aria-label="选择用于恢复文件的工作树" classNames={{popup:{root:'code-source-picker-popup'}}} popupMatchSelectWidth={false} popupRender={selectPopupGuard} value={undefined} onChange={(id:string)=>state.recoverEntry(id)} options={recoveryCandidates} optionRender={option=><div className="code-worktree-option" data-code-worktree-id={option.value} title={option.data.title}><span>{option.data.label}</span>{option.data.role&&<small>{option.data.role}</small>}</div>} />
        :undefined} />}
      {active&&!inScope&&<div className="code-range-outside">当前文件不在筛选范围内。<Button type="link" size="small" onClick={includeActive}>加入范围</Button></div>}
      <div className="object-tab-panel" id={panelId} role={active ? 'tabpanel' : undefined} aria-labelledby={active ? tabElementId(panelId, active.key) : undefined} tabIndex={active ? 0 : undefined}>
      <RepositoryFileBrowser global contextInTree readerActive={viewActive} defaultCollapsedTree={state.browseMode!=='workspace'} revealSelectionRequest={state.selectionRequest} sidebarHost={host} treeRepositories={treeRepositories} files={files} repositoryName={isWorkspaceActive?workspaceRootName:selectedRepo?codeRepositoryCode(selectedRepo):undefined} repositoryTitle={isWorkspaceActive?(workspace?.rootPath||workspaceRootName):selectedRepo?codeRepositoryLabel(selectedRepo):undefined} repositoryId={active?.repositoryId} checkoutId={active?.checkoutId||undefined} observedDigest={currentText?undefined:file?.digest} observedRevision={currentText?editorSession?.file.revision||editable.file?.revision:file?.revision} observedAt={currentText?editorSession?.file.observedAt||editable.file?.observedAt:file?.observedAt} selectedRepositoryId={active?codeBrowserKey(active):undefined} selectedPath={active?.path||''} selectionKey={active?.key}
        treeEmpty={treeEmpty} readerEmpty={readerEmpty}
        readerSurface={currentText ? editable.file ? <FileEditingPane file={{...editable.file,locationLabel:isWorkspaceActive?'工作空间目录':selectedMember?codeWorktreeLabel(selectedMember,state.catalog?.worktrees).name:editable.file.locationLabel}} editing={editing} active={viewActive} htmlPreview={editable.file.kind === 'text' && /\.html?$/i.test(editable.file.path)} focusLine={active?.line} focusRequest={active?.focusRequest}
          onOpenFolder={openActiveFolder}
          toolbarEnd={<Button size="small" type="text" aria-label="刷新当前文件" icon={<ReloadOutlined />} loading={Boolean(active&&state.loading.includes(active.key))} onClick={()=>void state.refreshFile()} />}
          searchQuery={readQuery} onSelectLines={lines=>{if(active)setSelection({key:active.key,lines});}}
          markdownRevision={Object.keys(media).join(',')} markdownOptions={markdownOptions} markdownReadingPosition={active?{positions:tabReadingPositions.current,key:active.key}:undefined} /> : editable.error ? <Alert type="error" showIcon message={editable.error} action={<Button onClick={()=>void state.refresh()}>重试</Button>} /> : <div className="repository-reading-empty"><Spin />正在读取文件…</div> : undefined}
        readerContent={currentText?editorSession?.content:undefined} readerSelectedLines={selection.key===active?.key?selection.lines:null}
        onSelect={(path,line,matchQuery)=>active&&state.open(active,path,line,false,matchQuery)} onSelectRepositoryFile={openFile} context={context}
        location={file?.source.location||selectedMember?.path||(isWorkspaceActive?workspace?.rootPath||'':'')} version={file?.source.version||active?.commitHash||'当前文件'} historical={Boolean(active?.commitHash)} focusLine={active?.line} focusRequest={active?.focusRequest}
        readLoading={Boolean(active&&state.loading.includes(active.key))} readError={active?state.fileErrors[active.key]:undefined} readMessage={file?.message||undefined} readPage={file?.page} readMatchQuery={file?.observedMatch?.query} sizeBytes={file?.sizeBytes} onReadPage={state.readPage} canModify={Boolean(file&&!file.truncated&&file.kind!=='unsupported'&&!state.fileErrors[active?.key||''])} taskTitle={state.entry?.taskTitle}
        onOpenFolder={file && !state.fileErrors[active?.key || ''] ? openActiveFolder : undefined}
        onLoadDirectory={state.loadDirectory} onDirectoryExpansionChange={state.setExpandedDirectories} loadedDirectoryKeys={loadedKeys} onSearch={onSearch} onShowIgnored={state.setShowIgnored} searchResults={searchResults} searchLoading={state.searchLoading} searchIncomplete={searchPartial||state.searchErrors.length>0}
        treeNotice={<>
          {state.browseMode==='workspace'&&Boolean(workspace?.rootPath)&&!workspaceRootDirectory&&!workspaceRootError&&<div className="repository-tree-status"><Spin size="small" /><span>正在读取目录…</span></div>}
          {state.browseMode==='workspace'&&workspaceRootDirectory?.entries.length===0&&<div className="repository-tree-status"><span>当前工作空间目录为空</span></div>}
          {(searchPartial||partial)&&<div className="code-tree-coverage" role="status"><InfoCircleOutlined /><span>{searchPartial?'搜索未完整返回。每个工作树最多 100 个文件、200 条匹配行，请缩小关键词或范围。':'目录达到读取上限，显示部分文件。'}</span></div>}
          <CodeExplorerNotices notices={codeExplorerNoticesForMode(state.browseMode, {
            updateDiagnostics: state.sourceControl.updateDiagnostics,
            readDiagnostics: state.sourceControl.readDiagnostics,
            sourceDiagnostics: state.catalog?.diagnostics.map(d=>d.message)||[],
            searchDiagnostics: [...state.searchErrors,...state.searchResults.flatMap(result=>result.diagnostics.map(d=>d.message))],
            directoryDiagnostics: directoryFailures,
          })} onRetry={kind=>{
            if(kind==='updates'||kind==='status')state.sourceControl.retry();
            else if(kind==='sources')void state.refreshCatalog().catch(error=>message.error(String(error)));
            else void state.refresh().catch(error=>message.error(String(error)));
          }} />
        </>}
        onRefreshDirectories={state.refresh} onRetry={state.refreshFile} onViewCurrent={()=>{if(!active)return;if(active.repositoryId===WORKSPACE_ROOT_REPOSITORY_ID){state.open({repositoryId:WORKSPACE_ROOT_REPOSITORY_ID},active.path);return;}if(!active.checkoutId){message.info('此历史文件的当前工作树尚未确认，请从目录选择实际来源。');return;}state.open({repositoryId:active.repositoryId,checkoutId:active.checkoutId},active.path);}} onHideTree={()=>setTreeHidden(true)}
        markdownRevision={Object.keys(media).join(',')} markdownOptions={markdownOptions} />
      </div>
    </div>
  </div>;
}
export { CodeSourceControlPage } from './CodeSourceControlPage';

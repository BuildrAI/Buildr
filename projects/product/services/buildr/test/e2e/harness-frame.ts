import {WORKBENCH_APPLICATION} from '../../src/modules/workbench/module.ts';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import {buildWebDist} from '../../tools/build/web-dist.ts';
import {createRuntime as createFixture} from '../helpers/runtime-harness.ts';
import {createRuntime,runtimeProvide} from '../../src/bootstrap/runtime.ts';
import {WORKSPACE_APPLICATION} from '../../src/modules/workspace/module.ts';
import {AGENT_SERVICE_APPLICATION} from '../../src/modules/agent-service/module.ts';
import {createLocalWorkspaceServer} from '../../src/web/http/server.ts';
import {stopAgentProcess} from '@buildr-ai/buildr-harness';
import {launchTestBrowser} from './browser-launch.ts';
type Page = import('playwright-core').Page;
const currentMode = (page: Page, mode: '智能体'|'工作台') => page.locator(mode === '智能体'
  ? '.has-product-navigation.is-workbench' : '.has-product-navigation.is-workspace');
const sidebarToggle = (page: Page) => page.locator('.development-sidebar-toggle button');
async function showNavigation(page: Page) {
  await sidebarToggle(page).waitFor();
  if (await sidebarToggle(page).getAttribute('aria-pressed') !== 'true') await sidebarToggle(page).click();
}
async function switchMode(page: Page, mode: '智能体'|'工作台', behindDialog = false) {
  await sidebarToggle(page).waitFor();
  if (await currentMode(page,mode).isVisible()) return;
  const click = async (button: import('playwright-core').Locator) => {
    if (behindDialog) await button.evaluate((node:HTMLElement) => node.click());
    else await button.click();
  };
  const menu = page.locator('.development-mode-menu');
  if (!await menu.isVisible()) await click(sidebarToggle(page));
  await click(menu);
  await click(page.getByRole('menuitem',{name:mode,exact:true}));
  await currentMode(page,mode).waitFor();
}
async function buttonSettingsRoundTrip(page: Page) {
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('region',{name:'设置',exact:true}).waitFor();
  assert.equal(await page.locator('.development-engineering-region').isVisible(), false);
  await page.getByRole('button',{name:'返回应用',exact:true}).click();
}
async function openGoals(page: import('playwright-core').Page) {
  const panel = page.locator('.bot-workbench-tabs');
  if (!await panel.isVisible()) {
    await page.locator('.bot-main .bot-bar').getByRole('button', { name: '打开对话工作区', exact: true }).click();
  }
  if (await panel.isVisible()) await panel.getByRole('tab').filter({hasText:'目标'}).click();
  await page.locator('.goal-board').waitFor();
}
const root=process.env.BUILDR_SMOKE_ROOT;if(!root)throw new Error('isolated_workspace_runner_required');
const work=path.join(root,'workspace');
const fixture=createFixture();fixture.initializeWorkspace({targetRoot:work,name:'嵌套网页验收',description:'隔离工程现场',profile:'team',agent:null});
const workTwo=path.join(root,'workspace-two');fixture.initializeWorkspace({targetRoot:workTwo,name:'切换工作空间验收',description:'第二隔离现场',profile:'team',agent:null});
// A real isolated Git checkout proves file-source resolution; no user checkout is touched.
execFileSync('git',['init','--initial-branch=dev'],{cwd:work,stdio:'pipe'});
fs.writeFileSync(path.join(work,'surface-proof.md'),'# Preview fixture\n\n## 前缀选择\n\nsame-page file proof\n');
const proofImage=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5EsAAAAASUVORK5CYII=','base64');
fs.writeFileSync(path.join(work,'surface-proof.png'),proofImage);
execFileSync('git',['add','--','surface-proof.md'],{cwd:work});
execFileSync('git',['-c','user.name=Harness fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture'],{cwd:work,stdio:'pipe'});
fixture.createCatalogRepository(work,{revision:fixture.assetCatalog(work).revision,code:'surface-code',name:'同页文件验收',path:'.'});
fixture.createTask(work,{taskId:'frame-task',title:'框内关联任务',intent:'核对工程关联归属',status:'active',projects:[],services:[],changes:[]});
const runtime=createRuntime(),workspace=runtimeProvide(runtime,WORKSPACE_APPLICATION);
workspace.ensureRegisteredTarget(workTwo);
const staticRoot=process.env.BUILDR_BROWSER_WEB_DIST_ROOT??buildWebDist(path.join(root,'production-web-dist'));
const serverOptions={ensureRegisteredTarget:workspace.ensureRegisteredTarget,resolveRegisteredWorkspace:workspace.resolveRegisteredWorkspace,targetRoot:work,webProfile:{profile:'development',dataRoot:process.env.BUILDR_APP_DATA_DIR},staticRoot};
let activeApp=createLocalWorkspaceServer(runtime,serverOptions);
const browser=await launchTestBrowser();
try{
 const {url,initialWorkspaceId}=await activeApp.ready;
 const port=Number(new URL(url).port);
 const unauthorized=await fetch(url+'/harness/');assert.equal(unauthorized.status,403,'frame entry requires its navigation cookie');
 const catalog=await browser.newPage({viewport:{width:1440,height:1000}});
 try {
  await catalog.goto(url+'/?catalog=1');
  await currentMode(catalog,'工作台').waitFor();
  await switchMode(catalog,'智能体');
  const rail=catalog.locator('.development-sidebar-toggle button');
  const list=catalog.locator('.ac-product-navigation[data-expanded=true][data-floating=false]');
  for(const expanded of [true,false]){
   if (await list.isVisible() !== expanded) await rail.click();
   await list.waitFor({state:expanded?'visible':'hidden'});
   if (expanded) {
    await switchMode(catalog,'工作台');
    await catalog.waitForURL(url+'/?catalog=1');
    await catalog.reload();
    await switchMode(catalog,'智能体');
    await catalog.waitForURL(url+'/?catalog=1&mode=agent');
    assert.ok(await list.isVisible(),'工作台刷新后切回智能体保留列表选择');
   }
   await catalog.reload();
   await currentMode(catalog,'智能体').waitFor();
   await rail.waitFor();
   assert.equal(await list.isVisible(),expanded,'刷新保留从目录进入智能体后的列表选择');
   // Desktop reconnect loads the current URL as a new document, not a browser reload.
   await catalog.goto(catalog.url());
   await currentMode(catalog,'智能体').waitFor();
   assert.equal(await catalog.locator('.development-mode-navigation').count(),0);
   await rail.waitFor();
   assert.equal(await list.isVisible(),expanded,'同地址重连保留列表选择');
  }
  await catalog.getByRole('button',{name:'打开对话工作区',exact:true}).click();
  await catalog.reload();
  await catalog.getByRole('button',{name:'收起对话工作区',exact:true}).click();
  await switchMode(catalog,'工作台');
  await catalog.waitForURL(url+'/?catalog=1');
  await catalog.reload();
  await currentMode(catalog,'工作台').waitFor();
 } finally { await catalog.close(); }
 const landing=await browser.newPage({viewport:{width:1440,height:1000}});
 try{
  await landing.addInitScript(() => Object.defineProperty(window, 'buildrMacTitleBar', {value:true}));
  await landing.goto(url+'/');
  await landing.locator('.models-page').waitFor();
  await landing.locator('.mw-rail-footer button').filter({hasText:'添加供应商'}).click();
  await landing.locator('.setup-wizard').getByRole('button').first().waitFor();
  await landing.getByLabel('关闭供应商配置').first().click();
  await landing.locator('.mw-rail-footer button').filter({hasText:'执行器管理'}).click();
  await landing.locator('.ac-program-updates').waitFor();
  await landing.locator('#product-navigation .product-models').click();
  await landing.locator('.models-page .mw-main').waitFor();
  await landing.locator('#product-navigation .ac-new-conversation').click();
  const landingFrame=landing;
  const landingInput=landingFrame.getByRole('textbox',{name:'对话输入',exact:true});
  await landingInput.waitFor({timeout:30000});
  assert.equal(await landing.locator('.development-engineering-region').isVisible(),false,'fresh root entry starts with Harness, not the engineering catalog');
  await landingInput.fill('根入口未发送草稿');
  await landing.locator('.harness-conversation-surface').evaluate(node=>node.setAttribute('data-root-frame','retained'));
  await switchMode(landing,'工作台');
  await landing.locator('.development-engineering-region .app-shell').waitFor({state:'visible'});
  assert.equal(await landing.locator('.harness-workspace-bar').count(),0);
  assert.equal(await landing.getByRole('button',{name:'添加工作空间',exact:true}).isVisible(),true,'real existing engineering catalog is mounted');
  await landing.getByRole('button',{name:'展开当前对话',exact:true}).click();
  const resize=landing.getByRole('separator',{name:'调整对话宽度',exact:true});
  await resize.focus();await resize.press('ArrowLeft');
  assert.equal(await resize.getAttribute('aria-valuenow'),'636','existing keyboard resize and preference remain available');
  assert.equal(Math.round((await landing.locator('#agent-conversation-panel').boundingBox())!.width),636);
  assert.equal(Math.round((await landing.locator('.development-conversation-slot').boundingBox())!.width),688);
  await landing.locator('.development-engineering-region .app-shell').evaluate(node=>node.setAttribute('data-engineering-identity','retained'));
  if(process.env.BUILDR_SCREENSHOT_DIR)await landing.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'harness-development-mounted.png')});
  await switchMode(landing,'智能体');
  assert.equal(await landing.locator('.development-engineering-region').isVisible(),false);
  await switchMode(landing,'工作台');
  assert.equal(await landing.locator('.development-engineering-region .app-shell').getAttribute('data-engineering-identity'),'retained');
  assert.equal(await landing.locator('.harness-conversation-surface').getAttribute('data-root-frame'),'retained');
  assert.equal(await landingInput.inputValue(),'根入口未发送草稿');
  // Browse both scopes without changing product mode, replacing the conversation or sending a draft.
  await switchMode(landing,'智能体');
  const changeScope = async (key: string) => {
    await landing.getByRole('button',{name:'切换工作空间',exact:true}).click();
    await landing.locator(`[data-workspace-navigation="${key}"]:visible`).click();
  };
  await showNavigation(landing);
  await landing.locator('.product-workspaces').filter({hasText: /^工作空间$/}).click();
  const management = landing.getByRole('main',{name:'工作空间管理'});
  await management.locator('.wm-row').first().waitFor();
  assert.equal(await management.locator('a.workspace-card-main').count(),0);
  await landing.locator('.product-workspaces[aria-pressed=true]').waitFor();
  const topbar = await landing.locator('.development-topbar').boundingBox();
  assert.ok((await management.boundingBox())!.y >= topbar!.y + topbar!.height - 1);
  await landingInput.waitFor({state:'hidden',timeout:3000});
  const search = management.getByRole('textbox',{name:'搜索工作空间'});
  await search.fill('not-a-workspace-8491982');
  await management.getByText('清除搜索').click();
  await management.locator('.wm-row .plan-main').first().click();
  const details = landing.getByRole('dialog', {name:'工作空间详情'});
  await details.getByRole('button',{name:'编辑工作空间'}).click();
  await landing.locator("#workspace-name").waitFor();
  if(process.env.BUILDR_SCREENSHOT_DIR)await landing.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'edit.png')});
  await landing.locator('#workspace-name').fill('未保存的测试名称');
  await landing.locator('.workspace-settings-actions button').first().click();
  await landing.getByText('放弃修改').click();
  await details.getByRole('button',{name:'关闭', exact:true}).click();
  if(process.env.BUILDR_SCREENSHOT_DIR)await landing.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'workspace-manager.png')});
  await landing.locator('.product-plans').click();
  await landing.getByRole('region', {name:'计划',exact:true}).waitFor();
  await landing.locator('.product-workspaces').click();
  await management.locator('.wm-row').first().waitFor();
  await landing.keyboard.press('Escape');
  await management.waitFor({state:'hidden'});
  assert.equal(await landingInput.inputValue(),'根入口未发送草稿');
  await landing.getByRole('button',{name:'打开对话工作区',exact:true}).click();
  await changeScope(initialWorkspaceId);
  await landing.waitForURL(u=>u.pathname==='/workspaces/'+initialWorkspaceId+'/tasks');
  await currentMode(landing,'智能体').waitFor();
  const area=landing.locator('.development-engineering-region');
  await area.locator('.development-tool-tab',{hasText:'软件开发'}).click();
  await area.getByRole('button',{name:'打开工作区模块'}).click();
  await area.getByRole('navigation',{name:'工作区内容'}).getByRole('button',{name:/资源管理器/}).click();
  await landing.waitForURL(u=>u.pathname.endsWith('/code/explorer'));
  await switchMode(landing,'工作台');
  await area.locator('.development-engineering-content').waitFor();
  assert.equal(await area.locator('.harness-workspace-bar').count(),0);
  await landing.getByRole('button',{name:'切换工作空间',exact:true}).click();
  await landing.getByRole('menuitem',{name:'工作空间管理'}).click();
  await management.locator('.wm-row').first().waitFor();
  await showNavigation(landing);
  await landing.locator('.development-mode-menu').click();
  await landing.getByRole('menuitem',{name:'工作台',exact:true}).click();
  await area.locator('.development-engineering-content').waitFor();
  assert.ok(landing.url().endsWith('/code/explorer'));
  await landing.locator('.ant-dropdown:visible').first().waitFor({state:'hidden'});
  if(process.env.BUILDR_SCREENSHOT_DIR)await landing.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'returned.png')});
  await switchMode(landing,'智能体');
  await area.locator('.development-tool-tab',{hasText:'软件开发'}).click();
  await landing.waitForURL(u=>u.pathname==='/workspaces/'+initialWorkspaceId+'/tasks');
  await area.getByRole('button',{name:'关闭资源管理器标签'}).click();
  await switchMode(landing,'工作台');
  await changeScope('all');
  await landing.waitForURL(url+'/?catalog=1');
  await currentMode(landing,'工作台').waitFor();
  assert.equal(await landingInput.inputValue(),'根入口未发送草稿');
  assert.equal(await landing.locator('.harness-conversation-surface').getAttribute('data-root-frame'),'retained');
  await switchMode(landing,'智能体');
  await landing.getByRole('button',{name:'收起对话工作区',exact:true}).click();
  await landing.setViewportSize({width:390,height:844});
  await switchMode(landing,'智能体');
  await landingInput.fill('窄屏根入口草稿');
  await showNavigation(landing);
  assert.equal(await landing.locator('.bot-directory-entry .ac-pinned-surface').count(),0);
  await landing.getByRole('button',{name:'创建 V2 助手',exact:true}).click();
  const createAssistantDialog = landing.getByRole('dialog',{name:'创建助手'});
  await createAssistantDialog.getByLabel('助手名称').fill('窄屏助手');
  await createAssistantDialog.getByRole('button',{name:/创\s*建/}).click();
  await landing.getByLabel('给助手发消息').fill('助手未发草稿');
  const landingBots = runtimeProvide(runtime, WORKBENCH_APPLICATION).bots;
  const [landingBot] = landingBots.list();
  landingBots.open(landingBot!).goals.create({title:'助手接续目标', expected:'保留原始要求与执行关联', status:'active'});
  await openGoals(landing);
  await buttonSettingsRoundTrip(landing);
  assert.equal(await landing.getByLabel('给助手发消息').inputValue(),'助手未发草稿');
  assert.ok(await landing.locator('.goal-board').isVisible());
  await landing.locator('.goal-open').filter({hasText:'助手接续目标'}).click();
  await landing.getByRole('heading',{name:'助手接续目标',exact:true}).waitFor();
  await landing.getByRole('button',{name:'目标列表',exact:true}).click();
  await landing.locator('.goal-entry').filter({hasText:'助手接续目标'}).getByRole('button',{name:'引用',exact:true}).click();
  await landing.getByText('引用目标：助手接续目标',{exact:true}).waitFor();
  await landing.getByRole('button',{name:'取消引用'}).click();
  assert.equal(await landing.locator('.goal-reference').count(),0);
  assert.equal(await landing.getByLabel('给助手发消息').inputValue(),'助手未发草稿');
  assert.equal(await landing.locator('.goal-entry').filter({hasText:'助手接续目标'}).isVisible(),true);
  await landing.getByRole('button',{name:'收起目标',exact:true}).click();
  assert.equal(await landing.getByRole('textbox',{name:'对话输入',exact:true,includeHidden:true}).inputValue(),'窄屏根入口草稿');
  await switchMode(landing,'工作台');
  assert.equal(await landing.locator('.development-engineering-region').isVisible(),true);
  await landing.evaluate(()=>localStorage.setItem('buildr.harness-panel-full','true'));
  await landing.goto(url+'/?catalog=1');
  await landing.locator('.development-engineering-region .app-shell').waitFor({state:'visible'});
  assert.equal(new URL(landing.url()).searchParams.get('catalog'),'1','explicit engineering catalog is not hidden by a saved conversation focus');
 }finally{await landing.close();}
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(url+'/workspaces/'+initialWorkspaceId+'/overview');
 await page.locator('.development-engineering-region .app-shell').waitFor({state:'visible'});
 assert.equal(await page.locator('#agent-conversation-panel').isVisible(),false,'fresh engineering deep link keeps the original full engineering width');
 assert.equal(await page.locator('.development-harness-rail').count(),0);
 assert.equal(await page.locator('.development-conversation-slot').evaluate(node=>Math.round(node.getBoundingClientRect().width)),52);
 const frame=page;
 const historyList=page.getByRole('region',{name:'对话列表',exact:true});
 const openConversation=async(id:string)=>{
  const target=page.locator('.ac-history-list .ac-history-row-main[data-conversation-id="'+id+'"]:visible');
  if(!await historyList.isVisible())await page.locator('.development-sidebar-toggle button').click();
  await historyList.waitFor();
  const closeSearch=historyList.getByRole('button',{name:'关闭对话搜索',exact:true});
  if(await closeSearch.isVisible())await closeSearch.click();
  await target.first().click();
 };

 await page.getByRole('button',{name:'新聊天',exact:true}).click();
 assert.equal(await page.getByRole('dialog',{name:'选择新对话的工作空间'}).count(),0,'new conversation stays in place');
 assert.equal(await page.locator('.development-harness-frame>header').count(),0,'no duplicate outer toolbar');
 assert.equal(await page.getByRole('separator',{name:'调整对话宽度',exact:true}).count(),1,'single split divider owned by Harness');
 await frame.getByRole('textbox',{name:'对话输入',exact:true}).waitFor({timeout:30000});
 await page.reload();
 await page.locator('#agent-conversation-panel').waitFor({state:'visible'});
 await frame.getByRole('textbox',{name:'对话输入',exact:true}).waitFor({timeout:30000});
 assert.equal(await page.locator('iframe[title="Buildr Harness"]').count(),0,'first-party complete conversation is in the same page');
 await page.locator('.harness-conversation-surface').evaluate((node:HTMLElement)=>{node.dataset.acceptanceIdentity='retained';});
 await frame.locator('.ac-welcome').getByRole('combobox',{name:'新对话工作空间',exact:true}).waitFor();
 const workspaceBounds=await frame.getByRole('button',{name:'对话信息与工作空间',exact:true}).boundingBox();assert.ok(workspaceBounds&&workspaceBounds.y+workspaceBounds.height<=1000,'workspace metadata remains within viewport');
 const input=frame.getByRole('textbox',{name:'对话输入',exact:true});await input.fill('不会发送的验收草稿');
 // Forged protocol/source must not switch or submit the actual conversation.
 await page.evaluate(()=>window.postMessage({protocol:'buildr.harness-frame/v1',event:'selection',workspaceId:'forged',conversationId:'forged'},location.origin));
 await switchMode(page,'智能体');await page.locator('.development-harness-frame.is-full').waitFor();if(process.env.BUILDR_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'development-harness-focused.png')});assert.equal(await page.locator('.harness-conversation-surface').getAttribute('data-acceptance-identity'),'retained');assert.equal(await input.inputValue(),'不会发送的验收草稿');
 await switchMode(page,'工作台');await page.locator('.development-harness-frame.is-full').waitFor({state:'hidden'});assert.equal(await input.inputValue(),'不会发送的验收草稿');
 await frame.getByRole('button',{name:'更多对话操作',exact:true}).click();await frame.getByText('收起对话',{exact:true}).click();await page.locator('#agent-conversation-panel').waitFor({state:'hidden'});if(process.env.BUILDR_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'development-harness-collapsed.png')});assert.equal(await page.locator('#agent-conversation-panel').isVisible(),false);assert.equal(await page.locator('.development-harness-rail').count(),0);assert.equal(await page.locator('.ac-collapsed-rail').evaluate(node=>Math.round(node.getBoundingClientRect().width)),52);assert.equal(await page.locator('.development-conversation-slot').evaluate(node=>Math.round(node.getBoundingClientRect().width)),52);await page.reload();await page.locator('.ac-collapsed-rail').waitFor({state:'visible'});assert.equal(await page.locator('#agent-conversation-panel').isVisible(),false);assert.equal(await page.locator('.development-conversation-slot').evaluate(node=>Math.round(node.getBoundingClientRect().width)),52);await page.locator('.harness-conversation-surface').evaluate((node:HTMLElement)=>{node.dataset.acceptanceIdentity='retained';});
 const collapsedRail=page.locator('.ac-collapsed-rail');
 const collapsedCurrent=collapsedRail.getByRole('button',{name:'展开当前对话',exact:true}), collapsedQuota=page.getByRole('button',{name:'供应商额度',exact:true}), collapsedSettings=page.getByRole('button',{name:'设置',exact:true});
 // The fixed navigation rail stays available: both actions work without opening the conversation dock.
 await collapsedSettings.click();
 await page.getByRole('region',{name:'设置',exact:true}).getByRole('button',{name:'返回应用',exact:true}).click();
 await collapsedCurrent.waitFor();
 assert.equal(await page.locator('#agent-conversation-panel').isVisible(),false,'设置返回不强制打开侧聊');
 await collapsedCurrent.hover();
 const peekingPanel=page.locator('#agent-conversation-panel.is-peeking');
 await peekingPanel.waitFor({state:'visible'});
 const peekBox=await peekingPanel.boundingBox();
 assert.ok(peekBox&&peekBox.width>=560,'collapsed rail hover opens full-width peek panel');
 await page.locator('#workbench-overview').hover();
 await peekingPanel.waitFor({state:'hidden'});
 const collapsedPreview=page.getByTestId('account-quota-overview');
 await collapsedQuota.hover();await page.waitForTimeout(350);
 assert.equal(await collapsedPreview.isVisible(),false,'悬停额度不打开浮窗');
 assert.equal(await peekingPanel.isVisible(),false,'悬停额度不触发侧聊暂看');
 await collapsedQuota.click();
 await collapsedPreview.waitFor({state:'visible'});
 const collapsedPreviewBounds=await collapsedPreview.boundingBox();
 assert.ok(collapsedPreviewBounds&&collapsedPreviewBounds.x>=0&&collapsedPreviewBounds.x+collapsedPreviewBounds.width<=1440,'collapsed quota overview fits within viewport');
 const collapsedPage=page.getByRole('region',{name:'设置',exact:true});
 assert.equal(await collapsedPage.isVisible(),false,'点击额度不进入设置');
 await page.locator('#workbench-overview').hover();await page.waitForTimeout(400);
 assert.equal(await collapsedPreview.isVisible(),true,'移出后仍可操作账单');
 await collapsedQuota.click();
 await collapsedPreview.waitFor({state:'hidden'});
 assert.equal(await page.locator('.harness-conversation-surface').getAttribute('data-acceptance-identity'),'retained');
 await collapsedCurrent.waitFor();
 assert.equal(await page.locator('#agent-conversation-panel').isVisible(),false,'查看额度不强制打开侧聊');
 await collapsedCurrent.click();await page.locator('#agent-conversation-panel').waitFor({state:'visible'});assert.equal(await input.inputValue(),'不会发送的验收草稿');

 const conversation=await page.evaluate(async(workspaceId)=>{const token=document.querySelector('meta[name="buildr-session"]')!.getAttribute('content')!;const response=await fetch(`/api/v1/workspaces/${workspaceId}/agent-conversations`,{method:'POST',headers:{'content-type':'application/json','x-buildr-session':token},body:'{}'});const value=await response.json();if(!response.ok)throw Error(JSON.stringify(value));return value;},initialWorkspaceId);
 // Empty records are deliberately absent from real history. Expose only this
 // controlled setup record in the list fixture; selection/read/PATCH still use real HTTP.
 await page.route('**/api/v1/app/agent-service/conversations?*',async route=>{
  const target=new URL(route.request().url());
  if(target.searchParams.get('query')||target.searchParams.get('workspaceId')&&target.searchParams.get('workspaceId')!==initialWorkspaceId)return route.continue();
  const response=await route.fetch();if(response.status()!==200)return route.fulfill({response});
  const body=await response.json();
  if(!body.conversations.some((row:{id:string})=>row.id===conversation.id)){body.conversations.unshift(conversation);body.total=(body.total??0)+1;}
  await route.fulfill({response,json:body});
 });

 // The global list is independent of the movable conversation.
 await showNavigation(page);
 await frame.locator('.ac-history').waitFor({state:'visible'});
 assert.ok(await page.locator('.development-engineering-region').isVisible());
 const splitGroup=frame.locator('.ac-history [data-history-workspace]').filter({has:page.getByRole('button',{name:'在切换工作空间验收新建对话',exact:true})});
 await splitGroup.waitFor({state:'visible'});
 await splitGroup.locator('.ac-history-group-toggle').click();
 assert.equal(await splitGroup.locator('.ac-history-group-toggle').getAttribute('aria-expanded'),'false');
 await splitGroup.getByRole('button',{name:'在切换工作空间验收新建对话',exact:true}).click();
 await page.waitForFunction(()=>document.activeElement?.id==='agent-conversation-input');
 assert.equal(await frame.getByRole('button',{name:'对话信息与工作空间',exact:true}).innerText(),'切换工作空间验收');
 assert.equal(await frame.locator('#agent-conversation-panel').getAttribute('data-conversation-id'),null);
 await showNavigation(page);
 assert.equal(await splitGroup.locator('.ac-history-group-toggle').getAttribute('aria-expanded'),'false');
 await splitGroup.locator('.ac-history-group-toggle').click();
 assert.equal(await splitGroup.locator('.ac-history-group-toggle').getAttribute('aria-expanded'),'true');
 await sidebarToggle(page).click();
 await frame.locator('.ac-history').waitFor({state:'hidden'});
 await page.locator('.ac-engineering-context').waitFor({state:'hidden'});
 await openConversation(conversation.id);
 await page.getByRole('button',{name:'关联任务',exact:true}).click();
 await page.locator('.ac-association-search input').fill('框内');
 const saved=page.waitForResponse(response=>response.request().method()==='PATCH'&&response.url().endsWith('/agent-conversations/'+conversation.id));
 await page.locator('.ac-association-candidate').filter({hasText:'框内关联任务'}).click();const savedResponse=await saved;assert.equal(savedResponse.status(),200);const savedView=await savedResponse.json();assert.ok(savedView.taskLinks.some((link:{taskId:string})=>link.taskId==='frame-task'));
 await page.waitForFunction(async({workspaceId,id})=>{const token=document.querySelector('meta[name="buildr-session"]')!.getAttribute('content')!;const response=await fetch(`/api/v1/workspaces/${workspaceId}/agent-conversations/${id}`,{headers:{'x-buildr-session':token}});const value=await response.json();return value.taskLinks?.some((link:{taskId:string})=>link.taskId==='frame-task');},{workspaceId:initialWorkspaceId,id:conversation.id});
 assert.equal(await page.locator('.ac-engineering-context').getByRole('button',{name:'关联任务',exact:true}).count(),1,'Development renders its own controls in the semantic context slot');
 const waitForLinkedTask=async()=>{
  await page.waitForURL(url=>url.pathname===`/workspaces/${initialWorkspaceId}/tasks`);
  await page.locator('#task-detail-main[data-task-id="frame-task"]').getByRole('heading',{name:'框内关联任务',exact:true}).waitFor({state:'visible'});
 };
 await page.locator('[data-associated-task="frame-task"]').click();
 await waitForLinkedTask();
 assert.equal(await page.locator('.harness-conversation-surface').getAttribute('data-acceptance-identity'),'retained','engineering navigation never remounts the original conversation');
 assert.equal(await page.locator('.development-engineering-region').isVisible(),true,'task navigation expands the real engineering environment');
 assert.equal(await page.locator('.development-harness-frame').getAttribute('data-selected-workspace'),initialWorkspaceId,'browsing task retains the exact original conversation scope');
 await page.locator('#task-more-actions').click();await page.locator('#task-edit-action').click();
 await page.locator('#task-edit-title').fill('工作环境隐藏后保留的草稿');
 // Exercise an external shell visibility transition while the modal owns pointer focus.
 await switchMode(page,'智能体',true);
 await page.locator('#task-edit-title').waitFor({state:'hidden'});
 await switchMode(page,'工作台');
 await page.locator('#task-edit-title').waitFor({state:'visible'});
 assert.equal(await page.locator('#task-edit-title').inputValue(),'工作环境隐藏后保留的草稿');
 await page.keyboard.press('Escape');if(process.env.BUILDR_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'development-harness-embedded.png')});
 const splitRail=frame.locator('#product-navigation'), splitGear=splitRail.getByRole('button',{name:'设置',exact:true}), splitQuota=splitRail.getByRole('button',{name:'供应商额度',exact:true});
 const splitSettings=page.getByRole('region',{name:'设置',exact:true}), splitPreview=page.getByTestId('account-quota-overview');
 const [splitQuotaBox, splitGearBox]=await Promise.all([splitQuota.boundingBox(), splitGear.boundingBox()]);
 assert.ok(splitQuotaBox && splitGearBox && (splitQuotaBox.y<splitGearBox.y || splitQuotaBox.x<splitGearBox.x));
 await splitGear.hover();await page.waitForTimeout(260);assert.equal(await splitPreview.isVisible(),false,'gear does not open quota overview in split mode');
 await splitGear.click();await splitSettings.waitFor();
 assert.equal(await splitSettings.getByRole('button',{name:'程序接入',exact:true}).getAttribute('aria-current'),'page');
 await splitSettings.getByRole('button',{name:'系统提示词',exact:true}).click();
 await splitSettings.getByRole('button',{name:'关闭设置',exact:true}).click();await splitSettings.waitFor({state:'hidden'});
 await splitQuota.click();await splitPreview.waitFor({state:'visible'});
 const splitPreviewBounds=await splitPreview.boundingBox();
 assert.ok(splitPreviewBounds&&splitPreviewBounds.x>=0&&splitPreviewBounds.x+splitPreviewBounds.width<=1440,'split quota overview fits within viewport');
 assert.equal(await splitSettings.isVisible(),false,'分屏中点击额度不进入设置');
 await splitGear.click();await splitSettings.waitFor();await splitPreview.waitFor({state:'hidden'});
 assert.equal(await splitSettings.locator('.ac-focus-settings-nav button').filter({hasText:/^(模型|智能体)$/}).count(),0);
 assert.equal(await splitSettings.getByRole('button',{name:'系统提示词',exact:true}).getAttribute('aria-current'),'page');
 await splitSettings.evaluate(async (node:HTMLElement)=>{await Promise.all(node.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});
 if(process.env.BUILDR_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'development-split-settings.png')});
 await splitSettings.getByRole('button',{name:'关闭设置',exact:true}).click();await splitSettings.waitFor({state:'hidden'});
 await splitGear.click();
 await splitSettings.waitFor();
 assert.equal(await page.locator('#task-detail-main').isVisible(), false);
 await page.keyboard.press('Escape');await splitSettings.waitFor({state:'hidden'});
 await page.locator('#task-detail-main').getByRole('button',{name:'关联对话'}).click();
 const externalNewTaskChat=page.getByRole('button',{name:'新建任务对话',exact:true});
 await externalNewTaskChat.waitFor({state:'visible'});
 await externalNewTaskChat.click();
 await splitSettings.waitFor({state:'hidden'});
 await openConversation(conversation.id);
 await input.waitFor();
 await input.fill('重启恢复草稿');
 const oldOuterToken=await page.evaluate(()=>document.querySelector('meta[name="buildr-session"]')?.getAttribute('content'));
 const oldFrameToken=await frame.locator('meta[name="buildr-session"]').getAttribute('content');
 assert.ok(oldOuterToken&&oldFrameToken);
 await activeApp.shutdown();
 activeApp=createLocalWorkspaceServer(runtime,{...serverOptions,port});
 const restarted=await activeApp.ready;
 assert.equal(restarted.url,url);
 assert.notEqual(restarted.sessionToken,oldOuterToken);
 const staleFrameRes=await fetch(url+'/harness/',{headers:{cookie:'buildr-frame='+oldFrameToken}});
 assert.equal(staleFrameRes.status,403,'stale frame cookie remains rejected on direct /harness/ navigation');
 await showNavigation(page);
 await historyList.getByRole('button',{name:'搜索对话',exact:true}).click();
 const recoveredHistoryRead=page.waitForResponse(response=>response.request().method()==='GET'&&response.url().includes('/api/v1/app/agent-service/conversations')&&new URL(response.url()).searchParams.get('query')==='恢复核验'&&response.status()===200);
 await historyList.getByRole('textbox',{name:'搜索对话',exact:true}).fill('恢复核验');
 await recoveredHistoryRead;
 assert.equal(await frame.getByText(/Buildr Web session 已失效/).count(),0);
 await openConversation(conversation.id);
 await input.waitFor();
 assert.equal(await input.inputValue(),'重启恢复草稿');
 assert.equal(await page.locator('.harness-conversation-surface').getAttribute('data-acceptance-identity'),'retained');
 await page.getByRole('button',{name:'关联任务',exact:true}).click();
 const patchAfterRestart=page.waitForResponse(response=>response.request().method()==='PATCH'&&response.url().endsWith('/agent-conversations/'+conversation.id)&&response.status()===200);
 await page.getByRole('button',{name:'解除关联 frame-task',exact:true}).click();
 await patchAfterRestart;
 await page.waitForFunction((expected:string)=>{
   const outer=document.querySelector('meta[name="buildr-session"]')?.getAttribute('content');
   return outer===expected;
 },restarted.sessionToken);
 assert.equal(await page.getByText(/Buildr Web session 已失效/).count(),0);
 assert.equal(await frame.getByText(/Buildr Web session 已失效/).count(),0);

 // Focus mode + open conversation list persists across reload (including under saturated localStorage source-control cache), workspace switching in new conversation keeps it open, and rail button exits history cleanly.
 await page.evaluate(()=>{
  const chunk='x'.repeat(1_000_000);
  for(let i=0;i<16;i+=1){try{localStorage.setItem(`buildr:source-control-cache:v1:fill-${i}`,chunk);}catch{break;}}
 });
 await switchMode(page,'智能体');
 await page.locator('.development-harness-frame.is-full').waitFor();
 await showNavigation(page);
 await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').waitFor({state:'visible'});
 await page.locator('.ac-engineering-context').waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>localStorage.getItem('buildr.harness-panel-full')),'true');
 await page.reload();
 await page.locator('.development-harness-frame.is-full').waitFor({state:'visible'});
 await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').waitFor({state:'visible'});
 await frame.locator('#product-navigation .ac-new-conversation').click();
 await frame.locator('.ac-welcome .ant-select').filter({has:frame.getByRole('combobox',{name:'新对话工作空间',exact:true})}).click();
 assert.equal(await frame.locator('.ac-panel-popup .ant-select-item-option').filter({hasText:'默认工作空间'}).count(),0,'workspace selector omits default workspace option');
 await frame.locator('.ac-panel-popup .ant-select-item-option').filter({hasText:'切换工作空间验收'}).click();
 assert.equal(await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').isVisible(),true,'switching workspace while creating a conversation preserves open history list');
 await frame.locator('.ac-welcome .ac-workspace-select').hover();
 await frame.locator('.ac-welcome .ac-workspace-select .ant-select-clear').click();
 await page.waitForFunction(()=>document.querySelector('[aria-label="对话信息与工作空间"]')?.textContent?.trim()==='默认工作空间');
 assert.equal(await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').isVisible(),true,'clearing workspace back to default preserves open history list');
 const rail=frame.locator('#product-navigation'), settings=frame.getByRole('region',{name:'设置',exact:true});
 const gear=rail.getByRole('button',{name:'设置',exact:true}), quota=rail.getByRole('button',{name:'供应商额度',exact:true});
 const preview=page.getByTestId('account-quota-overview');
 await input.fill('设置往返保留的草稿');
 await gear.hover();assert.equal(await preview.isVisible(),false);
 await gear.click();await settings.waitFor();
 assert.equal(await rail.isVisible(),false,'完整设置页隐藏导航');
 assert.equal(await page.locator('.development-topbar').isVisible(),false);
 assert.equal(await page.locator('.development-engineering-region').isVisible(),false);


 assert.equal(await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').isVisible(),false,'专注全屏设置隐藏左侧对话列表');

 if(process.env.BUILDR_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.BUILDR_SCREENSHOT_DIR,'development-focus-settings.png')});
 await settings.locator('.ac-focus-settings-nav').getByRole('button',{name:'系统提示词',exact:true}).click();
 await settings.getByRole('button',{name:'关闭设置',exact:true}).click();await settings.waitFor({state:'hidden'});
 assert.equal(await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').isVisible(),true,'退出设置恢复对话列表');
 assert.equal(await input.inputValue(),'设置往返保留的草稿');
 await gear.click();await settings.waitFor();
 await page.keyboard.press('Escape');await settings.waitFor({state:'hidden'});
 assert.equal(await page.locator('.development-harness-frame.is-full').isVisible(),true,'退出设置不收起主对话');
 await quota.click();await preview.waitFor();
 assert.equal(await settings.isVisible(),false,'专注模式点击额度不进入设置');
 await page.keyboard.press('Escape');await preview.waitFor({state:'hidden'});
 await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').waitFor({state:'visible'});
 const group=frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false] [data-history-workspace]').filter({has:page.getByRole('button',{name:'在切换工作空间验收新建对话',exact:true})});
 await group.locator('.ac-history-group-toggle').click();
 await group.getByRole('button',{name:'在切换工作空间验收新建对话',exact:true}).click();
 await page.waitForFunction(()=>document.activeElement?.id==='agent-conversation-input');
 assert.equal(await frame.getByRole('button',{name:'对话信息与工作空间',exact:true}).innerText(),'切换工作空间验收');
 assert.equal(await group.locator('.ac-history-group-toggle').getAttribute('aria-expanded'),'false');
 assert.equal(await frame.locator('#agent-conversation-panel').getAttribute('data-conversation-id'),null);

 await input.fill('列表开合不丢草稿');
 const retainedInput=await input.elementHandle();
 const listToggle=sidebarToggle(page);
 await listToggle.click();
 await input.hover();
 // Opening a full page from the rail keeps the same collapsed state and composer.
 await gear.click();
 await settings.getByRole('button',{name:'关于 Buildr',exact:true}).click();
 await settings.getByRole('region',{name:'安装信息'}).getByText(/当前版本/).waitFor();
 await settings.getByRole('button',{name:'返回应用',exact:true}).click();
 await listToggle.waitFor();
 assert.equal(await listToggle.getAttribute('aria-pressed'),'false');
 assert.equal(await input.inputValue(),'列表开合不丢草稿');
 await listToggle.click();
 await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').waitFor({state:'visible'});
 await rail.getByRole('button',{name:'隐藏与归档',exact:true}).click();
 await rail.getByRole('button',{name:'返回最近',exact:true}).click();
 assert.ok(await retainedInput?.evaluate(node=>node.isConnected));
 assert.equal(await input.inputValue(),'列表开合不丢草稿');
 await input.fill('');
 await listToggle.click();
 await frame.locator('.ac-product-navigation[data-expanded=true][data-floating=false]').waitFor({state:'hidden'});
 assert.equal(await page.locator('.development-harness-frame.is-full').isVisible(),true,'clicking history rail exits history view without collapsing focus panel');

 // Rendered Mermaid diagrams in stream fit proportionally without scrollbars and open in Development top-level fullscreen modal in the same page.
 const mermaidRoute=`**/api/v1/workspaces/${initialWorkspaceId}/agent-conversations/${conversation.id}`;
 await page.route(mermaidRoute,async route=>{
  if(route.request().method()!=='GET')return route.continue();
  const response=await route.fetch();
  const body=await response.json();
  body.entries=[...(body.entries??[]),{id:'mermaid-preview-entry',kind:'message',role:'assistant',text:'流程图：\n\n```mermaid\nsequenceDiagram\nparticipant U as 鲜虾小程序终端\nparticipant W as 微信支付通道\nparticipant S as 扫呗聚合收银台\nparticipant B as 鲜虾后端服务系统\nparticipant C as 财务清分中心\nU->>W: 发起聚合下单与支付授权\nW->>S: 推送支付交易结果通知\nS->>B: 向 notify_url 异步通知支付成功\nB->>B: 验签核对金额并落库收款记录\nB-->>S: 返回规定成功应答\nU->>B: 主动轮询查单并刷新履约状态\nB->>C: 写入应收结算待确认账单\n```\n',createdAt:new Date().toISOString()}];body.entries.push({id:'surface-links',kind:'message',role:'assistant',text:'![Development 验收图片](surface-proof.png)\n\n[验收文件](surface-proof.md#前缀选择)\n\n[不确定文件](../outside.md)\n\n[工程任务](@task/frame-task)',createdAt:new Date().toISOString()});body.entries.push({id:'reading-retention-entry',kind:'message',role:'assistant',text:Array.from({length:80},(_,index)=>'独立验收段落 '+index).join('\n\n'),createdAt:new Date().toISOString()});
  await route.fulfill({response,json:body});
 });
 await openConversation(conversation.id);
 const zoomDiagram=frame.locator('#agent-conversation-panel .markdown-diagram[data-mermaid-state="rendered"] button[data-zoom-diagram]');
 await zoomDiagram.waitFor({timeout:30000});
 const streamBoxMetrics=await frame.locator('#agent-conversation-panel .markdown-diagram-view').evaluate(node=>({clientW:node.clientWidth,scrollW:node.scrollWidth,clientH:node.clientHeight,scrollH:node.scrollHeight}));
 assert.ok(streamBoxMetrics.scrollW<=streamBoxMetrics.clientW&&streamBoxMetrics.scrollH<=streamBoxMetrics.clientH,`embedded stream Mermaid diagram must fit without scrollbars: ${JSON.stringify(streamBoxMetrics)}`);
 await zoomDiagram.click();
 const diagramDialog=page.getByRole('dialog',{name:'流程图预览',exact:true});
 await diagramDialog.waitFor({state:'visible'});
 const zoomBefore=await diagramDialog.getByLabel('当前缩放比例',{exact:true}).textContent();
 await diagramDialog.getByRole('button',{name:'放大流程图',exact:true}).click();
 const zoomAfter=await diagramDialog.getByLabel('当前缩放比例',{exact:true}).textContent();
 assert.notEqual(zoomAfter,zoomBefore);
 await diagramDialog.getByRole('button',{name:'导出图片',exact:true}).waitFor({state:'visible'});
 await diagramDialog.getByRole('button',{name:'复制源码',exact:true}).waitFor({state:'visible'});
 await page.keyboard.press('Escape');
 await diagramDialog.waitFor({state:'hidden'});
 await page.waitForFunction(()=>[...document.images].some(img=>img.alt==='Development 验收图片'&&img.naturalWidth===1));
 await page.getByRole('button',{name:'查看大图：Development 验收图片',exact:true}).click();
 const imageDialog=page.getByRole('dialog',{name:'图片预览',exact:true});
 await imageDialog.waitFor();
 assert.equal(await imageDialog.locator('img').getAttribute('src'),`data:image/png;base64,${proofImage.toString('base64')}`);
 await imageDialog.getByRole('button',{name:'关闭预览',exact:true}).click();
 await page.locator('#agent-conversation-panel').getByRole('link',{name:'不确定文件',exact:true}).click();
 await page.getByText('不能确认文件的准确工程来源。',{exact:true}).waitFor();
 const proofLink=page.locator('#agent-conversation-panel').getByRole('link',{name:'验收文件',exact:true});
 const beforePreviewUrl=page.url();
 await page.evaluate(()=>{
  const original=Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView=function(options){
   if(this.id==='前缀选择')this.setAttribute('data-preview-anchor-reached','true');
   return original.call(this,options);
  };
 });
 await proofLink.click();
 const previewDialog=page.getByRole('dialog',{name:'surface-proof.md',exact:true});
 await previewDialog.waitFor({state:'visible'});
 await previewDialog.getByText('same-page file proof',{exact:true}).waitFor();
 await previewDialog.locator('h2[id="前缀选择"][data-preview-anchor-reached="true"]').waitFor();
 assert.equal(page.url(),beforePreviewUrl,'默认点击代码库文件链接保持就地弹窗预览，不跳转页面');
 await previewDialog.locator('.ant-modal-close').click();
 await previewDialog.waitFor({state:'hidden'});
 const fileReads:string[]=[];
 const countFileReads=(request:{url():string})=>{const target=new URL(request.url());if(target.pathname.endsWith('/code/repositories'))fileReads.push(target.searchParams.has('targetPath')?'target':'catalog');else if(target.searchParams.get('filePath')==='surface-proof.md')fileReads.push(target.pathname.split('/').at(-1)!);};
 // A first source-control observation intentionally revalidates a cached body.
 // Hold it alongside catalog enrichment to measure the initial navigation only.
 const catalogRoute=/\/code\/(?:repositories|source-control|source-control-inventory)(?:\?|$)/;
 let releaseCatalog!:()=>void;
 const holdCatalog=new Promise<void>(resolve=>{releaseCatalog=resolve;});
 await page.route(catalogRoute,async route=>{if(!new URL(route.request().url()).searchParams.has('targetPath'))await holdCatalog;await route.fallback();});
 page.on('request',countFileReads);
 try{
  await page.mouse.move(10,10);
  await proofLink.hover();
  const reveal=page.locator('#agent-conversation-panel').getByRole('button',{name:'在资源管理器中打开',exact:true});
  await reveal.waitFor({state:'visible'});
  fileReads.length=0;
  const full=page.waitForResponse(response=>{const target=new URL(response.url());return target.pathname.endsWith('/code/repositories')&&!target.searchParams.has('targetPath');});
  full.catch(()=>{});
  await reveal.click();
  await page.waitForURL('**/code/explorer');
  const body=page.locator('.code-explorer-stage .file-editing-pane').getByText('same-page file proof',{exact:false});
  await body.waitFor();
  assert.deepEqual(fileReads.filter(read=>read!=='catalog'),['target','editor-file'],'正文只依赖准确目标和一次正文读取');
  releaseCatalog();assert.equal((await full).status(),200);
  await body.waitFor();
 }finally{releaseCatalog();page.off('request',countFileReads);await page.unroute(catalogRoute);}
 assert.equal(await page.locator('.development-harness-frame').getAttribute('data-selected-conversation'),conversation.id,'opening a real file does not retarget conversation');
 await currentMode(page,'工作台').waitFor();
 await page.locator('#agent-conversation-panel').getByRole('link',{name:'工程任务',exact:true}).click();
 await waitForLinkedTask();
 await switchMode(page,'智能体');
 const stream=page.locator('#agent-conversation-panel .ac-stream');
 // A reader scroll interrupts latest-message following; a layout-induced scroll does not.
 await stream.hover();
 const beforeWheel=await stream.evaluate(node=>node.scrollTop);
 await page.mouse.wheel(0,-420);
 await page.waitForFunction((before:number)=>{
   const node=document.querySelector('#agent-conversation-panel .ac-stream');
   return node && node.scrollTop<before && node.scrollHeight-node.clientHeight-node.scrollTop>100;
 },beforeWheel);
 const reopened: string[] = [];
 const observeSelection = (request: import('playwright-core').Request) => {
   if (request.method()==='GET' && new URL(request.url()).pathname.endsWith('/agent-conversations/'+conversation.id)) reopened.push(request.url());
 };
 page.on('request',observeSelection);
 const readingTop=await stream.evaluate(node=>node.scrollTop);assert.ok(readingTop>0);
 await switchMode(page,'工作台');
 await currentMode(page,'工作台').waitFor();
 await switchMode(page,'智能体');
 await currentMode(page,'智能体').waitFor();
 page.off('request',observeSelection);
 assert.equal(reopened.length,0,'切换模式不得重新读取原对话');
 assert.equal(await stream.evaluate(node=>node.scrollTop),readingTop,'switching the product mode preserves stream reading position');
 await page.unrouteAll({behavior:'wait'});
 await page.evaluate(()=>{
  const chunk='y'.repeat(1_000_000);
  for(let i=0;i<16;i+=1){try{localStorage.setItem(`buildr:source-control-cache:v1:split-${i}`,chunk);}catch{break;}}
 });
 await switchMode(page,'工作台');
 await page.locator('.development-harness-frame.is-full').waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>localStorage.getItem('buildr.harness-panel-full')),'false');
 await page.reload();
 await page.locator('.development-harness-frame').waitFor({state:'visible'});
 assert.equal(await page.locator('.development-harness-frame.is-full').isVisible(),false,'split mode must stay active across reload without re-entering focus mode');

 // Split mode left/right dock changes the real shell order, adapts the unique divider, and persists across reload.
 await frame.getByRole('button',{name:'更多对话操作',exact:true}).click();
 await frame.getByRole('menuitem',{name:'将对话栏移到左侧',exact:true}).click();
 await page.locator('.development-work-environment-shell.is-conversation-left').waitFor({state:'visible'});
 const leftConvBox=await page.locator('.development-conversation-slot').boundingBox();
 const leftEnvBox=await page.locator('.development-engineering-region').boundingBox();
 assert.ok(leftConvBox&&leftEnvBox&&leftConvBox.x+leftConvBox.width<=leftEnvBox.x+1,'left-docked split conversation precedes engineering environment');
 const leftResize=page.getByRole('separator',{name:'调整对话宽度',exact:true});
 const beforeLeftWidth=Number(await leftResize.getAttribute('aria-valuenow'));
 await leftResize.focus();
 await leftResize.press('ArrowRight');
 assert.equal(await leftResize.getAttribute('aria-valuenow'),String(beforeLeftWidth+16));
 assert.equal(Math.round((await page.locator('#agent-conversation-panel').boundingBox())!.width),beforeLeftWidth+16);
 assert.equal(Math.round((await page.locator('.development-conversation-slot').boundingBox())!.width),beforeLeftWidth+16+52);
 await leftResize.dblclick();
 await page.reload();
 await page.locator('#agent-conversation-panel').waitFor({state:'visible'});
 await page.locator('.development-work-environment-shell.is-conversation-left').waitFor({state:'visible'});
 const reloadedLeftConvBox=await page.locator('.development-conversation-slot').boundingBox();
 const reloadedLeftEnvBox=await page.locator('.development-engineering-region').boundingBox();
 assert.ok(reloadedLeftConvBox&&reloadedLeftEnvBox&&reloadedLeftConvBox.x+reloadedLeftConvBox.width<=reloadedLeftEnvBox.x+1,'left-docked split mode persists across reload');
 await frame.getByRole('button',{name:'更多对话操作',exact:true}).click();
 await frame.getByRole('menuitem',{name:'将对话栏移到右侧',exact:true}).click();
 await page.locator('.development-work-environment-shell.is-conversation-left').waitFor({state:'detached'});
 const rightConvBox=await page.locator('.development-conversation-slot').boundingBox();
 const rightEnvBox=await page.locator('.development-engineering-region').boundingBox();
 assert.ok(rightConvBox&&rightEnvBox&&rightEnvBox.x+rightEnvBox.width<=rightConvBox.x+1,'right-docked split conversation follows engineering environment');

 await page.close();
 await assistantJourney(restarted.url,initialWorkspaceId);
 assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',checks:['assistant-deletion','scope-and-work-area-roundtrip','discussion-with-development','assistant-discussion-open-return','assistant-v2-switch-draft-send','assistant-chat-image-dispatch','authenticated-surface','same-complete-component','workspace-selection','embedded-focused-draft-retention','expanded-and-collapsed-reload-preference','focus-history-reload-persistence','split-mode-reload-persistence','quota-eviction-preference-persistence','new-conversation-workspace-keeps-history','embedded-rail-exits-history-only','stream-diagram-fit-no-scrollbars','mermaid-top-layer-zoom-preview','no-window-bridge-execution','settings-in-surface','development-task-association-and-navigation','in-place-restart-session-recovery','collapsed-unique-rail-peek-and-quota','sidebar-history-group-new-and-back','full-page-settings-restore-workbench','split-left-right-dock-persistence'],realModelCalls:0}));
}finally{await browser.close();await activeApp.shutdown();await runtimeProvide(runtime,AGENT_SERVICE_APPLICATION).close();await stopAgentProcess({dataRoot:process.env.BUILDR_APP_DATA_DIR!,mode:'stop-owned'});}

// Serve the production UI and real inbox. Only the downstream model and executor are local fixtures.
async function assistantJourney(url: string, scope: string) {
  const { createAgentService } = await import('@buildr-ai/buildr-harness');
  const { fake, connected } = await import('../../../buildr-harness/test/support/conversations-fixture.ts');
  const ex = fake('codex', { images: true });
  Object.assign(ex.executor.descriptor.capabilities, {
    permissionModes: ['default', 'full-access'],
    restrictedSessions: { providers: ['fixture'], steer: false, images: true },
  });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaGAAAAEEAIFw9selAAAAAElFTkSuQmCC';
  const roles: string[] = [], instanceRoles: string[] = [];
  const service = createAgentService({
    dataRoot: path.join(root!, 'assistant-profile'),
    executors: [ex.executor],
    resolveWorkspace(id) {
      if (id === primaryId) return { rootPath: bots.workspace(primaryId)! };
      assert.equal(id, scope);
      return { rootPath: work };
    },
    assertTask() {
      throw Error('unexpected formal task');
    },
    modelProviders: [
      {
        id: 'fixture',
        label: 'Local',
        async open() {
          return {
            protocol: 'responses',
            async inspect() {
              return {
                status: 'ready',
                models: [{ id: 'local', label: 'Local', images: true, tools: true, contextWindow: 500000,
                  reasoningEfforts: ['low', 'medium', 'high', 'xhigh'].map(id => ({id, label:id})),
                  defaultReasoningEffort: 'medium' }],
              };
            },
            async beginLogin() {},
            async cancelLogin() {},
            async close() {},
            async infer({ body, context }) {
              const role = context.conversationId.split(':')[1];
              (JSON.stringify(body.input).includes('新助手单独收到') ? instanceRoles : roles).push(role);
              assert.equal(context.agentId, 'codex');
              assert.equal((body.tools as unknown[] | undefined)?.length ?? 0, 0);
              const request = JSON.stringify(body.input);
              const picture = request.includes(png);
              if (picture) {
                assert.ok(role === 'answer' || role === 'decision');
                assert.match(request, /input_image/);
                assert.ok(request.includes('data:image/png;base64,' + png));
                assert.match(request, /你好，已收到消息/);
              }
              const text =
                request.includes('仅识别用户是否明确指定')
                  ? JSON.stringify({ useModel: null })
                  : role === 'answer'
                  ? request.includes('goal_report') ? '已核对测试证据，说明符合要求。' : picture
                    ? '已收到图像'
                    : '你好，已收到消息'
                  : request.includes('review_result')
                    ? JSON.stringify({ adopt: true })
                  : request.includes('goal_review')
                    ? JSON.stringify({ verdict: 'deliver', summary: '已核对测试证据',retention:'ready',missingRequired:[],
                        deliveryConditions:[{scope,platforms:['测试环境'],remaining:['等待交付']}],
                        coverage:JSON.parse(request.replaceAll('\\"','"').match(/"coverageKeys":(\[[^\]]+\])/u)?.[1] ?? '[]')
                          .map((key:string)=>({key,status:'met',basis:'已核对说明及适用证据'})) })
                    : request.includes('请在嵌套网页验收核对说明')
                    ? JSON.stringify({
                        actions: [{ kind: 'new', title: '测试目标', expected: '检查说明', brief: '阅读材料', scope }],
                      })
                    : JSON.stringify({ actions: [] });
              return Response.json({
                id: 'resp_fixture',
                object: 'response',
                status: 'completed',
                model: 'local',
                output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
              });
            },
          };
        },
      },
    ],
  });
  const app = runtimeProvide(runtime, AGENT_SERVICE_APPLICATION);
  const original = app.assistantPort;
  const bots = runtimeProvide(runtime, WORKBENCH_APPLICATION).bots;
  const primaryId = crypto.randomUUID();
  bots.create(primaryId);
  const assistant = bots.open(primaryId).assistant;
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  try {
    await connected(service, 'codex');
    const account = await service.models.accounts.add({ provider: 'fixture' });
    const checked = await service.models.accounts.check(account.id);
    await service.models.accounts.preferences(account.id, {
      expectedRevision: checked.revision,
      models: [{ id: 'local', enabled: true }],
    });
    const m = (await service.models.catalog.list()).models[0]!;
    const tiny = {
      ...m,
      id: 'tiny::local',
      accountId: 'tiny',
      accountIdentity: 'tiny-identity',
      accountLabel: '窗口过小',
      contextWindow: 500,
    };
    app.assistantPort = async () =>
      ({
        catalog: async () => ({ models: [tiny, m] }),
        connections: { list: async () => service.connections.list() },
        // Check resident routing at the port, then run the isolated responses provider instead of a native process.
        generate: ({restricted, ...request}: Parameters<typeof service.models.generate>[0]) => {
          assert.equal(restricted?.role, request.conversationId.split(':')[1]);
          return service.models.generate(request);
        },
        // Keep model calls isolated, but exercise deletion through the real process transport.
        conversations: {...service.conversations, retireAssistant:(await original()).conversations.retireAssistant},
      }) as unknown as Awaited<ReturnType<typeof original>>;
    runtimeProvide(runtime, WORKBENCH_APPLICATION).bots.start();
    await page.goto(url + '/');
    await page.evaluate(
      ({saved, primaryId}) =>
        localStorage.setItem(
          'buildr.assistant.choices:' +
            document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content') + ':v2:' + primaryId,
          JSON.stringify({ assistant: saved }),
        ),
      { primaryId, saved: { model: tiny.id, identity: tiny.accountIdentity } },
    );
    await showNavigation(page);
    const directory=page.getByRole('navigation',{name:'助手列表'});
    const chooseBot = (label: string | RegExp) => directory.locator('.bot-directory-entry .ac-pinned-surface').and(page.getByRole('button',{name:label})).click();
    const newBot = async (name:string) => {
      await directory.getByRole('button',{name:'创建 V2 助手',exact:true}).click();
      const dialog = page.getByRole('dialog',{name:'创建助手'});
      await dialog.getByLabel('助手名称').fill(name);
      const created=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/agent-bot-v2/instances'));
      await dialog.getByRole('button',{name:/创\s*建/}).click();
      assert.equal((await created).status(),201);
      await page.locator('.bot-main .bot-bar b').filter({hasText:name}).waitFor();
      await directory.getByRole('button',{name,pressed:true}).waitFor();
      return name;
    };
    const primaryLabel = '助手 V2 · ' + primaryId.slice(0,6);
    await newBot('删除验证');
    await page.locator('#assistant-settings').click();
    await page.getByRole('button',{name:'删除助手',exact:true}).click();
    const removal = page.getByRole('dialog',{name:'删除助手',exact:true});
    const confirm = removal.getByRole('button',{name:'永久删除'});
    await removal.getByLabel('确认助手名称').fill('错误');
    assert.equal(await confirm.isDisabled(),true);
    await removal.getByLabel('确认助手名称').fill('删除验证');
    await confirm.click();
    await removal.waitFor({state:'hidden'});
    await directory.getByRole('button',{name:'删除验证'}).waitFor({state:'hidden'});
    assert.equal(bots.records().filter((item:{state:string})=>item.state==='deleted').length,1);
    assert.ok(bots.list().includes(primaryId));
    await newBot('独立助手');
    await sidebarToggle(page).click();
    await directory.getByRole('button',{name:primaryLabel}).click();
    await page.locator('.bot-main .bot-bar b').filter({hasText:primaryLabel}).waitFor();
    await directory.getByRole('button',{name:'独立助手'}).click();
    await page.locator('.bot-main .bot-bar b').filter({hasText:'独立助手'}).waitFor();
    await showNavigation(page);
    // An assistant without discussion history can be targeted directly, without sending a turn.
    const emptyHistory = directory.locator('.bot-directory-group').filter({has:page.getByRole('button',{name:primaryLabel})});
    await emptyHistory.getByRole('button',{name:'新建讨论',exact:true}).click();
    await page.getByRole('dialog',{name:'深度讨论', exact:true}).waitFor();
    await page.getByRole('button', {name:'返回主聊', exact:true}).click();
    await page.locator('.bot-main .bot-bar b').filter({hasText:primaryLabel}).waitFor();
    const send = page.getByRole('button', { name: '发送给助手' }),
      input = page.getByLabel('给助手发消息');
    await input.fill('你好');
    await page.getByText(/当前窗口只有 500 tokens/).waitFor();
    assert.equal(await send.isDisabled(), true);
    await page.locator('#assistant-settings').click();
    await page.locator('#assistant-model').click();
    await page.locator('.ac-model-picker:visible').click();
    const model = page.locator(
      '.ac-model-list-popup:visible .ant-select-item-option:not(.ant-select-item-option-disabled)',
    );
    const availableModel=model.and(page.locator('[title*="500,000"]'));
    await availableModel.click();
    await page.locator('.ac-model-picker:visible').click();
    await availableModel.getByRole('button', {name:/的 Harness/}).click();
    await availableModel.locator('.ac-row-routes button[aria-pressed=true]').click();
    await page.locator('.bot-model-settings strong').first().click();
    await page.locator('.ac-model-picker:visible').waitFor({state:'hidden'});
    await page.locator('#assistant-executor').click();
    await page.locator('.ac-model-picker:visible').click();
    await model.and(page.locator('[title*="500,000"]')).click();
    await page.locator('.ac-depth-labels:visible').getByRole('button', {name:'极高', exact:true}).click();
    await page.locator('.bot-model-settings strong').first().click();
    const discussionEffort = page.locator('.bot-effort-setting').filter({hasText:'深度讨论推理强度'});
    await discussionEffort.getByText('跟随任务', {exact:true}).waitFor();
    await discussionEffort.locator('.ant-select').click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/^高$/}).click();
    await page.getByRole('dialog', { name: '助手设置', exact: true }).getByRole('button',{name:/完\s*成/}).click();
    await page.getByRole('dialog', {name: '助手设置', exact: true}).waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '你好');
    await input.press('Enter');
    await page.getByText('你好，已收到消息', { exact: true }).waitFor();
    const firstBot=await newBot('创作助手');
    assert.equal(await page.getByText('你好，已收到消息',{exact:true}).count(),0);
    await page.locator('#assistant-settings').click();
    await page.locator('#assistant-model').click();
    await page.locator('.ac-model-picker:visible').click();
    await availableModel.click();
    await page.getByRole('dialog',{name:'助手设置',exact:true}).getByRole('button',{name:/完\s*成/}).click();
    await page.getByRole('dialog',{name:'助手设置',exact:true}).waitFor({state:'hidden'});
    await input.fill('新助手单独收到');
    const receiptV2=page.waitForResponse(r=>r.request().method()==='POST' && r.url().includes('/agent-bot-v2/instances/') && r.url().endsWith('/assistant/messages'));
    await input.press('Enter');
    const responseV2=await receiptV2;
    assert.equal(responseV2.status(),202);
    const messageV2=responseV2.request().postDataJSON().id;
    assert.equal(assistant.accepted(messageV2),false);
    await page.getByText('你好，已收到消息',{exact:true}).waitFor();
    await input.fill('仅属于甲的草稿');
    const secondBot=await newBot('游戏开发助手');
    assert.notEqual(firstBot,secondBot);
    assert.equal(await page.getByText('新助手单独收到',{exact:true}).count(),0);
    assert.equal(await input.inputValue(),'');
    await input.fill('仅属于乙的草稿');
    // Goals share one manual range across assistants; their conversation drafts stay separate.
    await openGoals(page);
    const selectedWorkspace = page.locator('.goal-board [data-workspace-filter][aria-pressed=true]');
    const goalListRequest = () => page.waitForRequest(request => {
      const target = new URL(request.url());
      return target.pathname.startsWith('/api/v1/agent-bot-v2/instances/') &&
        target.pathname.endsWith('/tasks') && target.searchParams.has('workspace');
    });
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), 'all');
    await page.locator(`.goal-board [data-workspace-filter="${scope}"]`).click();
    const clearGoals = page.locator('.goal-board').getByRole('button', {name:'清除筛选'});
    await clearGoals.waitFor();
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), scope);
    await chooseBot(firstBot);
    await page.locator('.bot-main .bot-bar b').filter({hasText:firstBot}).waitFor();
    assert.equal(await input.inputValue(),'仅属于甲的草稿');
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), scope);
    await clearGoals.waitFor();
    const [restoredList] = await Promise.all([goalListRequest(), page.reload()]);
    assert.equal(new URL(restoredList.url()).searchParams.get('workspace'), scope);
    await page.locator('.bot-main .bot-bar b').filter({hasText:firstBot}).waitFor();
    assert.equal(await input.inputValue(),'仅属于甲的草稿');
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), scope);
    // The previous empty result (including its clear button) stays visible while refreshing.
    // Observe this read before listening for the separate clear action below.
    const [unassignedList] = await Promise.all([
      goalListRequest(), page.locator('.goal-board [data-workspace-filter="unassigned"]').click(),
    ]);
    assert.equal(new URL(unassignedList.url()).searchParams.get('workspace'), 'unassigned');
    await clearGoals.waitFor();
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), 'unassigned');
    const [clearedList] = await Promise.all([goalListRequest(), clearGoals.click()]);
    assert.equal(new URL(clearedList.url()).searchParams.get('workspace'), 'all');
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), 'all');
    await chooseBot(secondBot);
    await page.locator('.bot-main .bot-bar b').filter({hasText:secondBot}).waitFor();
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), 'all');
    assert.equal(await input.inputValue(),'仅属于乙的草稿');
    await page.locator('#assistant-settings').click();
    await page.getByLabel('助手显示名称').fill(firstBot);
    await page.getByRole('dialog',{name:'助手设置',exact:true}).getByRole('button',{name:/完\s*成/}).click();
    await page.getByRole('dialog',{name:'助手设置',exact:true}).waitFor({state:'hidden'});
    await directory.getByRole('button',{name:/创作助手.*[a-f0-9]{6}/,pressed:false}).click();
    await directory.getByRole('button',{name:/创作助手.*[a-f0-9]{6}/,pressed:true}).waitFor();
    await page.getByText('新助手单独收到',{exact:true}).waitFor();
    assert.equal(await input.inputValue(),'仅属于甲的草稿');
    await chooseBot(primaryLabel);
    await page.getByText('你好，已收到消息', {exact:true}).waitFor();
    assert.equal(await input.inputValue(),'');
    await input.evaluate((el, data) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(data), (x) => x.charCodeAt(0))], 'paste.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, png);
    const pasted = page.locator('.bot-composer img[alt="paste.png"][src]');
    const verifyPaste = async () => {
      await pasted.evaluate((el: HTMLImageElement) => el.decode());
      assert.equal(await pasted.getAttribute('src'), 'data:image/png;base64,' + png);
      assert.equal(await page.getByText(/待恢复附件|附件无法读取|暂时无法读取/).count(), 0);
    };
    await verifyPaste();
    await switchMode(page,'工作台');
    await switchMode(page,'智能体');
    await verifyPaste();
    for (let i = 0; i < 3; i++) {
      await page.reload();
      await verifyPaste();
    }
    if (await page.locator('.goal-board').isVisible()) await page.getByLabel('收起目标').click();
    await page.setViewportSize({ width: 390, height: 845 });
    await page.locator('.ac-panel[data-can-split-history=false]').waitFor();
    await send.click();
    await page.getByText('已收到图像', { exact: true }).waitFor();
    await page.reload();
    await page.getByText('已收到图像', { exact: true }).waitFor();
    assert.equal(await pasted.count(), 0);
    assert.equal(await page.getByText(/待恢复附件|附件无法读取|暂时无法读取/).count(), 0);
    assert.equal(ex.sends.length, 0);
    await page.setViewportSize({ width: 1440, height: 920 });
    await input.fill('请在嵌套网页验收核对说明');
    await send.click();
    const report = page.locator('.bot-message.assistant').filter({ hasText: '已核对测试证据，说明符合要求。' });
    await report.waitFor({ timeout: 30000 });
    assert.match(await report.locator('.bot-quote').innerText(), /请在嵌套网页验收核对说明/);
    const openReadyGoals = async () => {
      await openGoals(page);
      await page.locator('.goal-board').getByRole('tab', { name: '待交付', exact: true }).click();
    };
    await openReadyGoals();
    await page.locator('.goal-open').filter({hasText:'测试目标'}).click();
    await page.getByRole('heading',{name:'测试目标',exact:true}).waitFor();
    const records = page.getByRole('tab', {name:'目标记录', exact:true});
    const overview = page.getByRole('tab', {name:'目标概览', exact:true});
    assert.equal(await overview.getAttribute('aria-selected'), 'true');
    await records.click();
    const history = page.getByRole('region',{ name:'目标记录' });
    await history.getByText('已核对测试证据',{exact:false}).first().waitFor();
    await history.getByRole('button',{name:'从头读'}).click();
    const mine = history.getByRole('button',{name:'只看我的要求'});
    await mine.click();
    await history.getByText('请在嵌套网页验收核对说明',{exact:true}).waitFor();
    assert.equal(await history.locator('.bot-message.assistant').count(),0);
    await overview.click();
    await page.locator('.goal-job .bot-row').first().click();
    await page.locator('.bot-task-heading:visible').getByRole('button',{ name:'所属目标：测试目标' }).click();
    await records.click();
    await mine.waitFor();
    assert.equal(await mine.getAttribute('aria-pressed'),'true');
    await mine.click();
    await history.getByRole('button',{name:'回到最新'}).click();
    assert.equal(ex.sends.length, 1);
    assert.match(ex.sends[0].text, /核对说明/);
    assert.equal(ex.sends[0].reasoningEffort, 'xhigh');
    assert.equal(ex.sends[0].permissionMode, 'full-access');
    assert.deepEqual(instanceRoles, ['answer','decision']);
    assert.deepEqual(roles, ['answer', 'decision', 'answer', 'decision', 'answer', 'decision', 'decision', 'decision', 'answer']);
    await page.getByRole('button',{name:'目标列表',exact:true}).click();
    const row = page.locator('.goal-entry').filter({hasText:'测试目标'});
    await row.getByRole('button', { name: '测试目标 的 1 个执行任务', exact: true }).hover();
    const {id: jobId, title: jobTitle} = assistant.view().jobs[0]!;
    const entry = page.locator('.goal-peek').getByRole('button', { name: `进入对话：${jobTitle}`, exact: true });
    await entry.waitFor();
    assert.equal(await entry.locator('b').innerText(), jobTitle);
    await input.hover();
    await page.locator('.goal-peek').waitFor({state:'hidden'});
    // The report can appear one poll before closeout advances the goal revision.
    // Start the discussion against the settled goal, not a stale revision.
    const closeout = AbortSignal.timeout(15000);
    for (;;) {
      const state = assistant.view();
      if (state.jobs.some((job: {id: string; closedRevision?: number}) => job.id === jobId && job.closedRevision)) break;
      assert.ok(!closeout.aborted, '执行回报尚未登记到目标');
      await assistant.waitForActivity(state.activityRevision, closeout);
    }
    // Session navigation must work even when the isolated conversation body is unavailable.
    await row.getByRole('button', { name: '测试目标 的 1 个执行任务', exact: true }).hover();
    await entry.click();
    const heading = page.locator('.bot-task-heading:visible');
    await heading.getByText(jobTitle, { exact: true }).waitFor();
    await heading.getByRole('button', { name: '返回目标列表' }).click();
    await row.getByRole('button', { name: '测试目标 的 1 个执行任务', exact: true }).click();
    await entry.click();
    await heading.getByRole('button', { name: '返回目标列表' }).click();
    await entry.click();
    await heading.getByRole('button', { name: '查看任务列表' }).click();
    const sessions = page.locator('.bot-tasks-list-view:visible');
    const searchButton = sessions.getByRole('button', { name: '搜索任务', exact: true });
    const taskSearch = sessions.getByRole('textbox', { name: '搜索任务' });
    const counts = () => sessions.locator('.goal-tabs small').allTextContents();
    const existingTask = sessions.getByRole('button', { name: jobTitle, exact: true });
    await existingTask.waitFor();
    const browsing = await counts();
    await searchButton.click();
    const workspacePicker = (name: string) => sessions.getByRole('button', { name: `任务列表工作空间：${name}`, exact: true });
    await workspacePicker('全部').waitFor();
    assert.deepEqual(await counts(), browsing);
    await workspacePicker('全部').click();
    await page.getByRole('menuitem', { name: '助手工作空间', exact: true }).click();
    await existingTask.waitFor({ state: 'hidden' });
    const narrowed = await counts();
    await taskSearch.press('Escape');
    await searchButton.waitFor();
    assert.deepEqual(await counts(), narrowed);
    await workspacePicker('助手工作空间').click();
    await page.getByRole('menuitem', { name: '全部', exact: true }).click();
    await existingTask.waitFor();
    assert.deepEqual(await counts(), browsing);
    await searchButton.click();
    const [defaultSearch] = await Promise.all([
      page.waitForRequest(request => {
        const url = new URL(request.url());
        return url.pathname.endsWith(`/instances/${primaryId}/assistant/task-search`) &&
          url.searchParams.get('query') === '新助手单独收到';
      }),
      taskSearch.pressSequentially('新助手单独收到'),
    ]);
    assert.equal(new URL(defaultSearch.url()).searchParams.has('workspace'), false);
    await sessions.getByText('没有匹配的任务').waitFor();
    await taskSearch.fill('请在嵌套网页验收核对说明');
    const messageMatch = sessions.locator('.bot-task-snippet mark').filter({ hasText: '嵌套网页验收核对说明' });
    await messageMatch.waitFor();
    await sessions.getByRole('button', { name: /已归档/ }).click();
    await sessions.getByText('没有匹配的任务').waitFor();
    await sessions.getByRole('button', { name: /活跃/ }).click();
    await messageMatch.waitFor();
    await sessions.getByRole('button', { name: jobTitle, exact: true }).click();
    await heading.getByText(jobTitle, { exact: true }).waitFor();
    await heading.getByRole('button', { name: '返回任务列表' }).click();
    await taskSearch.press('Escape');
    await taskSearch.waitFor({ state: 'hidden' });
    await sessions.getByRole('button', { name: /已归档/ }).click();
    await sessions.getByRole('button', { name: /活跃/ }).click();
    await sessions.getByRole('button', { name: `任务操作：${jobTitle}` }).click();
    await page.getByRole('menuitem', { name: '定位原始要求' }).click();
    await page.locator('.bubble-row.user').getByText('请在嵌套网页验收核对说明', { exact: true }).first().waitFor();
    await sessions.getByRole('button', { name: jobTitle, exact: true }).click();
    await heading.getByRole('button', { name: '所属目标：测试目标' }).click();
    await page.getByRole('heading', { name: '测试目标', exact: true }).waitFor();
    await page.getByRole('button', { name: '目标列表', exact: true }).click();
    assert.equal(ex.sends.length, 1, '追溯要求及目标往返不派发');
    // Header and bubble entries share a draft. Only the explicit first send starts a discussion.
    const beforeDiscussion = assistant.view().messages.map((m: {id: string}) => m.id);
    const discussionMenu = page.locator('.bot-main .bot-bar').getByRole('button',{name:'深度讨论',exact:true});
    await discussionMenu.click();
    await page.getByRole('menuitem',{name:'新建讨论',exact:true}).click();
    const discussion = page.getByRole('dialog', {name:'深度讨论', exact:true});
    await discussion.locator('.ant-select').first().click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'嵌套网页验收'}).click();
    const draftQuestion = discussion.getByLabel('讨论问题');
    await draftQuestion.fill('返回后继续的讨论草稿');
    await discussion.locator('.ac-workspace-select').click();
    await page.locator('.ac-panel-popup:visible').getByRole('button', {name:/新\s*增/}).click();
    await page.locator('#workspace-add-name:visible').waitFor();
    await page.locator('#workspace-choose-directory:visible').waitFor();
    await page.locator('.workspace-add-dialog .ant-modal:visible').getByRole('button', {name:/取\s*消/}).click();
    await discussion.locator('.ac-workspace-select .ant-select-selection-item[title="嵌套网页验收"]').waitFor();
    assert.equal(await draftQuestion.inputValue(), '返回后继续的讨论草稿');
    assert.equal(ex.sends.length, 1, '添加工作空间往返不发送讨论');
    await draftQuestion.fill('');
    await discussion.getByRole('button', {name:'返回主聊'}).click();
    const fromUser = page.locator('.bot-main .bubble-row.user').filter({hasText:'你好'}).first();
    await fromUser.hover();
    await fromUser.getByRole('button',{name:'讨论',exact:true}).click();
    await discussion.locator('.message-preview').filter({hasText:'你好'}).waitFor();
    await discussion.getByRole('button',{name:'取消讨论引用'}).click();
    await discussion.getByRole('button',{name:'返回主聊'}).click();
    const fromAnswer = page.locator('.bot-main .bubble-row.assistant').filter({has:report});
    await fromAnswer.hover();
    await fromAnswer.getByRole('button',{name:'讨论',exact:true}).click();
    const picker = discussion.locator('.ac-workspace-select');
    await picker.locator('.ant-select-selection-item[title="嵌套网页验收"]').waitFor();
    await picker.hover();
    await picker.locator('.ant-select-clear').click();
    await discussion.getByLabel('讨论问题').fill('有哪些备选阅读方式？');
    await discussion.locator('button[aria-label=开始讨论]:enabled').waitFor();
    // The isolated assistant port uses its own conversation service. Check the actual selection
    // request and keep the same discussion slot even if reading its body is temporarily unavailable.
    const reads: string[] = [];
    const captureRead = (request: import('playwright-core').Request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' && path.startsWith('/api/v1/workspaces/'+primaryId+'/agent-conversations/')) reads.push(path);
    };
    page.on('request', captureRead);
    const opening = page.waitForResponse(r => r.url().endsWith('/assistant/discussion') && r.request().method() === 'POST');
    await discussion.getByRole('button', {name:'开始讨论'}).click();
    const opened = await opening;
    assert.ok(opened.ok(), await opened.text());
    const handoff = page.locator('.bot-discussion-bar').getByRole('button', {name:'给助手执行', exact:true});
    await handoff.waitFor();
    try {
      await page.waitForFunction(() => !!document.querySelector('.bot-discussion-bar .ant-btn-primary:enabled'));
    } catch (error) {
      const job = assistant.view().jobs.find((item: {discussion?: unknown}) => item.discussion);
      console.error('Discussion readiness', {phase: job?.phase, bound: !!job?.conversation, requests: job?.requests.length});
      throw error;
    }
    await handoff.click();
    const confirmation = page.getByRole('dialog', { name: '交给助手执行', exact:true });
    await confirmation.getByRole('button', { name: /取\s*消/ }).click();
    await confirmation.waitFor({state:'hidden'});
    assert.equal(ex.sends.length, 2, '取消交办不得派发任务');
    // The covered chat cannot receive input, but the assistant toolbar stays interactive.
    assert.equal(await input.evaluate(node => !!node.closest('[inert]')), true);
    await discussionMenu.click();
    const newDiscussion = page.getByRole('menuitem', {name:'新建讨论', exact:true});
    await newDiscussion.waitFor();
    await page.keyboard.press('Escape');
    await newDiscussion.waitFor({state:'hidden'});
    await discussion.waitFor();
    assert.ok(assistant.view().jobs.some((j: {discussion?: unknown; conversation?: string; phase: string}) => j.discussion && j.conversation && j.phase === 'restored'));
    const discussionId = assistant.view().jobs.find((j: {discussion?: unknown}) => !!j.discussion)!.conversation;
    assert.equal(opened.request().postDataJSON().scope, primaryId);
    assert.equal(ex.sends[1].reasoningEffort, 'high');
    assert.match(ex.sends[1].text, /已核对测试证据，说明符合要求。[\s\S]*有哪些备选阅读方式？/);
    const source = '/api/v1/workspaces/'+primaryId+'/agent-conversations/'+discussionId;
    // The isolated assistant owns this conversation, not the separate process used by the shell.
    await page.route(target => target.pathname === source, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      await route.fulfill({json: await service.conversations.read(primaryId, discussionId!)});
    });
    // The task row reopens the discussion's own binding, never the execution session.
    await discussion.getByRole('button', {name:'返回主聊', exact:true}).click();
    await page.locator('.bot-workbench-tabs').getByRole('tab').filter({hasText:'任务'}).click();
    await heading.getByRole('button', { name: '返回任务列表' }).click();
    const originalDiscussion = sessions.locator('.bot-task-name').filter({has: page.getByRole('img', {name:'深度讨论', exact:true})});
    await originalDiscussion.waitFor();
    assert.equal(reads.filter(path => path === source).length, 1);
    const reopened = page.waitForRequest(r => r.method() === 'GET' && new URL(r.url()).pathname === source);
    await originalDiscussion.click();
    await reopened;
    const managed = page.locator('.bot-task-detail-view:visible');
    await managed.getByRole('button', {name:'给助手执行', exact:true}).waitFor();
    await managed.getByText('有哪些备选阅读方式？', {exact:false}).first().waitFor();
    assert.equal(await discussion.count(), 0);
    await heading.getByRole('button', {name:'返回任务列表'}).click();
    await originalDiscussion.waitFor();
    await discussionMenu.click();
    await page.locator('.bot-discussion-option .bot-discussion-label').click();
    await discussion.waitFor();
    assert.equal(ex.sends.length, 2, '从任务打开讨论不派发新要求');
    await openGoals(page);
    const slot = await page.locator('.bot-focus-thread').elementHandle();
    assert.ok(slot);
    await page.locator('.goal-board').waitFor();
    await page.getByRole('button',{name:'打开工作区模块'}).click();
    await page.getByRole('button',{name:'切换工作空间',exact:true}).click();
    await page.locator(`[data-workspace-navigation="${scope}"]:visible`).click();
    await page.waitForURL(u=>u.pathname==='/workspaces/'+scope+'/tasks');
    await page.locator('.development-tool-tab',{hasText:'软件开发'}).click();
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), 'all', '外层空间不能改写隐藏的目标列表');
    await switchMode(page,'工作台');
    await page.getByRole('button',{name:'展开当前对话',exact:true}).click();
    await page.locator('.bot-discussion-bar').waitFor();
    assert.ok(await slot.evaluate(node=>node.isConnected && node.getClientRects().length > 0));
    await switchMode(page,'智能体');
    page.off('request', captureRead);
    assert.equal(reads.filter(path => path === source).length,3,'mode changes must not reopen the managed conversation');
    assert.ok(await slot.evaluate(node=>node.isConnected && node.getClientRects().length > 0));
    await page.getByRole('button', {name:'返回主聊', exact:true}).click();
    await input.waitFor();
    assert.deepEqual(assistant.view().messages.map((m: {id: string}) => m.id), beforeDiscussion);
    const historyBar = page.locator('.ac-history-toggle:visible');
    await historyBar.click();
    const conversations = page.getByRole('region', {name:'对话列表', exact:true});
    await conversations.getByRole('button', {name:'搜索对话', exact:true}).click();
    const conversationSearch = conversations.getByRole('textbox', {name:'搜索对话', exact:true});
    await conversationSearch.fill('不存在的普通对话');
    await conversations.getByText('没有匹配的对话', {exact:true}).waitFor();
    await conversationSearch.press('Escape');
    assert.equal(await historyBar.getAttribute('aria-expanded'), 'false', '搜索不修改普通对话的折叠偏好');
    await chooseBot('独立助手');
    await directory.getByRole('button',{name:'独立助手',pressed:true}).waitFor();
    const returning = page.waitForRequest(r => r.method() === 'GET' && new URL(r.url()).pathname === source);
    await directory.locator('.bot-directory-discussion').click();
    await returning;
    await page.locator('.bot-discussion-bar').waitFor();
    assert.equal(await historyBar.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(assistant.view().messages.map((m: {id: string}) => m.id), beforeDiscussion);
    // Incoming main-chat replies must not be consumed by the overlaid discussion.
    const replies: string[] = [];
    const chatChoice = opened.request().postDataJSON().assistant;
    for (const text of ['第一条主聊来信','第二条主聊来信']) {
      const id = crypto.randomUUID();
      assistant.accept({id,text,mode:'chat',assistant:chatChoice,scopes:[]});
      replies.push('answer:'+id);
      const deadline = AbortSignal.timeout(12000);
      while (!assistant.view().messages.some((m:{id:string})=>m.id==='answer:'+id)) {
        const status = assistant.view();
        assert.ok(!deadline.aborted, JSON.stringify([status.issue,status.messages.slice(-3)]));
        await assistant.waitForActivity(status.activityRevision,deadline).catch(()=>{});
      }
      await page.locator(`.bot-main [data-message-id="answer:${id}"]`).waitFor({state:'attached'});
    }
    await historyBar.click();
    const shade = page.locator('.bot-focus-shade');
    const [mask, sheet] = await Promise.all([shade.boundingBox(), discussion.boundingBox()]);
    assert.ok(mask && sheet && sheet.y > mask.y);
    await shade.click({position:{x:mask.width / 2, y:(sheet.y - mask.y) / 2}});
    await discussion.waitFor({state:'hidden'});
    await input.waitFor();
    assert.equal(await input.evaluate(node => !!node.closest('[inert]')), false);
    await page.locator(`.bot-main [data-message-id="${replies[0]}"] .bot-new-output`).waitFor();
    assert.equal(await page.locator('.bot-main .bot-new-output').count(),1);
    await openReadyGoals();
    await row.getByRole('button',{name:'测试目标 的 1 个执行任务',exact:true}).waitFor();
    // Test transport retries against a stable goal, not a concurrent automatic review.
    assistant.stop();
    await page.getByRole('button', { name: '搜索目标', exact: true }).click();
    const search = page.getByRole('textbox', { name: '搜索目标' });
    const selectedStatus = page.locator('.goal-board [data-task-status][aria-selected=true]');
    assert.equal(await selectedStatus.getAttribute('data-task-status'), 'ready');
    const allMatches = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith(`/instances/${primaryId}/tasks`) &&
        url.searchParams.get('q') === '测试目标' && url.searchParams.get('status') === 'all';
    });
    await search.pressSequentially('测试目标');
    assert.ok((await allMatches).ok());
    await row.waitFor();
    assert.equal(await selectedStatus.getAttribute('data-task-status'), 'all');
    await page.locator('.goal-board [data-task-status=live]').click();
    await search.fill('测试目');
    await clearGoals.waitFor();
    assert.equal(await selectedStatus.getAttribute('data-task-status'), 'live');
    await page.locator('.goal-board [data-workspace-filter=unassigned]').click();
    await search.fill('');
    await row.waitFor();
    assert.equal(await selectedStatus.getAttribute('data-task-status'), 'ready');
    assert.equal(await selectedWorkspace.getAttribute('data-workspace-filter'), 'all');
    const add = row.getByRole('button', { name: '引用', exact:true });
    const reference = page.locator('.goal-reference');
    await search.fill('测试目标');
    await input.fill('补充核查说明');
    // The developer tab was originally selected via the workspace switcher. Coming back from
    // another module and a goal should activate it once, preserving the assistant's own filters.
    const workspacePane = page.locator('.development-engineering-region');
    const split = page.getByRole('separator',{name:'调整助手与工作区宽度',exact:true});
    const historyPane = page.locator('.ac-product-navigation[data-expanded=true][data-floating=false]');
    const historyToggle = page.locator('.development-sidebar-toggle button');
    // The list opened to choose the assistant survives the intervening mode and scope changes.
    await historyPane.waitFor();
    await historyToggle.click();
    await historyPane.waitFor({state:'hidden'});
    const originalSplit = await split.getAttribute('aria-valuenow');
    await split.press('ArrowRight');
    const adjusted = await split.getAttribute('aria-valuenow');
    assert.notEqual(adjusted, originalSplit);
    await workspacePane.getByRole('button',{name:'打开工作区模块'}).click();
    await workspacePane.getByRole('navigation',{name:'工作区内容'}).getByRole('button',{name:/源代码管理/}).click();
    await page.waitForURL(u=>u.pathname.endsWith('/code/source-control'));
    assert.equal(await split.getAttribute('aria-valuenow'), adjusted, 'Git 沿用当前助手的分栏');
    await openGoals(page);
    const tasksTab = workspacePane.locator('.bot-workbench-tabs').getByRole('tab').filter({hasText:'任务'});
    await tasksTab.click();
    await workspacePane.locator('.development-tool-tab',{hasText:'软件开发'}).click();
    await page.waitForURL(u=>u.pathname==='/workspaces/'+scope+'/tasks');
    await workspacePane.locator('.development-engineering-content').waitFor();
    assert.equal(await split.getAttribute('aria-valuenow'), adjusted, '从任务进入软件开发不切换分栏偏好');
    assert.equal(await input.inputValue(), '补充核查说明');
    await historyToggle.click();
    await historyPane.waitFor();
    await tasksTab.click();
    assert.ok(await historyPane.isVisible(), '切回助手标签不收起对话列表');
    await switchMode(page,'工作台');
    await workspacePane.locator('.development-engineering-content').waitFor();
    await switchMode(page,'智能体');
    await historyPane.waitFor();
    const desktop = page.viewportSize()!;
    await page.setViewportSize({width:1000,height:845});
    await historyPane.waitFor({state:'hidden'});
    await input.waitFor();
    const assistantInput=await input.elementHandle();
    await historyToggle.click();
    await page.locator('.ac-product-navigation[data-floating=true] > .ac-history').waitFor();
    assert.ok(await input.isVisible());
    assert.equal(await input.inputValue(),'补充核查说明');
    assert.ok(await assistantInput?.evaluate(node=>node.isConnected));
    await sidebarToggle(page).click();
    await page.setViewportSize({width:390,height:845});
    await historyPane.waitFor({state:'hidden'});
    await input.waitFor();
    await page.setViewportSize(desktop);
    await historyPane.waitFor();
    assert.equal(await input.inputValue(), '补充核查说明');
    await historyToggle.click();
    await historyPane.waitFor({state:'hidden'});
    // The shell releases the history minimum after the conversation reports the closed list.
    await split.and(page.locator(`[aria-valuenow="${adjusted}"]`)).waitFor();
    await workspacePane.locator('.development-tool-tab',{hasText:'软件开发'}).click();
    await switchMode(page,'工作台');
    await workspacePane.locator('.development-engineering-content').waitFor();
    await switchMode(page,'智能体');
    await openGoals(page);
    assert.equal(await search.inputValue(), '测试目标');
    assert.equal(await input.inputValue(), '补充核查说明');
    await switchMode(page,'智能体');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/agent-bot-v2/instances/${primaryId}/tasks/*`, async route => {
      await gate;
      await route.continue();
    }, { times: 1 });
    try {
      await add.click();
      assert.equal(await send.isDisabled(), true);
      await input.press('Enter');
      assert.equal(await input.inputValue(), '补充核查说明');
    } finally {
      release();
    }
    await reference.waitFor();
    assert.equal(await search.isVisible(), true);
    assert.equal(await search.inputValue(), '测试目标');
    await page.getByRole('button', { name: '取消引用' }).click();
    await reference.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), '补充核查说明');
    await page.setViewportSize({ width: 390, height: 845 });
    await page.getByRole('button', { name: '收起目标' }).waitFor();
    const originalGoal = assistant.view().jobs[0]!.goal;
    await add.click();
    await reference.waitFor();
    assert.equal(await row.isVisible(), true);
    assert.equal(await input.isVisible(), true);
    assert.ok(await send.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), '窄屏引用后发送按钮应直接可点击，无需滚动');
    const messagesRoute = '**/assistant/messages';
    await page.route(messagesRoute, route => route.fulfill({ status: 503, json: { error: { message: '测试发送失败' } } }), { times: 1 });
    const failed = page.waitForResponse(r => r.url().endsWith('/assistant/messages') && r.status() === 503);
    const accepted = page.waitForResponse(r => r.url().endsWith('/assistant/messages') && r.request().method() === 'POST' && r.status() !== 503);
    await send.click();
    const retry = (await failed).request().postDataJSON();
    await page.locator('.bot-main textarea:enabled').first().waitFor();
    await reference.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), '');
    await input.fill('下一条普通消息');
    const response = await accepted;
    assert.ok(response.ok(), `${response.status()} ${await response.text()}`);
    const sent = response.request().postDataJSON();
    assert.equal(sent.id, retry.id);
    assert.equal(sent.goal, originalGoal);
    assert.ok(Number.isInteger(sent.goalRevision));
    assert.equal(sent.task, undefined);
    const received = assistant.view().messages.find((event: { id: string }) => event.id === sent.id);
    assert.ok(received, '重试后服务端收到同一条消息');
    assert.equal(received.text, '补充核查说明');
    assert.equal(received.goal, undefined, '普通补充仅携带目标提示，未确定归属时不得自动绑定');
    assert.deepEqual(received.goalReference, { id: originalGoal, revision: sent.goalRevision, title: '测试目标' });
    await reference.waitFor({ state: 'detached' });
    assert.equal(await search.inputValue(), '测试目标');
    assert.equal(await input.inputValue(), '下一条普通消息');
    const next = page.waitForResponse(r => r.url().endsWith('/assistant/messages') && r.request().method() === 'POST');
    await input.press('Enter');
    const response2 = await next;
    const ordinary = response2.request().postDataJSON();
    assert.ok(response2.ok(), `${response2.status()} ${await response2.text()}`);
    for (const key of ['goal', 'goalRevision', 'task', 'material']) assert.equal(ordinary[key], undefined);
    assert.equal(ordinary.mode, 'auto');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.bot-message.user').filter({ hasText: '补充核查说明' })
      .getByRole('button', { name: '引用目标：测试目标', exact: true }).click();
    await page.getByRole('heading', { name: '测试目标', exact: true }).waitFor();
  } finally {
    runtimeProvide(runtime, WORKBENCH_APPLICATION).bots.stop();
    assistant.stop();
    app.assistantPort = original;
    await page.close();
    await service.close();
  }
}

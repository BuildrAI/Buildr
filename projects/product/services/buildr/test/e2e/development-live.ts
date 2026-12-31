import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createRuntime as createFixture} from '../helpers/runtime-harness.ts';
import {stopAgentProcess} from '@buildr-ai/buildr-harness';
import {materializeCleanProductSource} from '../helpers/clean-product-source.ts';
import {launchTestBrowser} from './browser-launch.ts';
const serviceRoot=path.resolve(import.meta.dirname,'../..');
const smoke=process.env.BUILDR_SMOKE_ROOT!,workspace=process.env.BUILDR_SMOKE_WORKSPACE_ROOT!;
assert.ok(smoke&&workspace,'Use run-isolated-workspace-check.ts.');
const controller=materializeCleanProductSource(serviceRoot,path.join(smoke,'source'));
// Sharing immutable dependency caches is sufficient. The prepared Harness package
// is writable build output and must be owned by this fixture, not a symlink to
// another checkout's node_modules.
fs.unlinkSync(path.join(controller.root,'node_modules'));fs.mkdirSync(path.join(controller.root,'node_modules'));
for(const entry of fs.readdirSync(path.join(serviceRoot,'node_modules'))){
  if(entry==='@buildr-ai'){fs.mkdirSync(path.join(controller.root,'node_modules',entry));fs.cpSync(path.join(serviceRoot,'node_modules/@buildr-ai/buildr-harness'),path.join(controller.root,'node_modules/@buildr-ai/buildr-harness'),{recursive:true});}
  else fs.symlinkSync(path.join(serviceRoot,'node_modules',entry),path.join(controller.root,'node_modules',entry),'dir');
}
for(const service of ['buildr-web','buildr-harness','buildr-harness-web']){
  const from=path.resolve(serviceRoot,'..',service),to=path.resolve(controller.root,'..',service);fs.mkdirSync(to);
  for(const name of fs.readdirSync(from)){
    if(['node_modules','web-dist','dist','build','.git'].includes(name))continue;
    fs.cpSync(path.join(from,name),path.join(to,name),{recursive:true});
  }
  fs.symlinkSync(path.join(from,'node_modules'),path.join(to,'node_modules'),'dir');
  if(service==='buildr-web'&&fs.existsSync(path.join(from,'build/generated')))fs.cpSync(path.join(from,'build/generated'),path.join(to,'build/generated'),{recursive:true});
  if(service==='buildr-harness-web')fs.cpSync(path.join(from,'dist'),path.join(to,'dist'),{recursive:true});
  if(service==='buildr-harness')fs.cpSync(path.join(from,'build'),path.join(to,'build'),{recursive:true});
}
fs.copyFileSync(path.resolve(serviceRoot,'../../.node-version'),path.resolve(controller.root,'../../.node-version'));
createFixture().initializeWorkspace({targetRoot:workspace,name:'live-development',description:'跨版本验证',profile:'team',agent:null});
const listener=net.createServer();await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));const port=(listener.address() as net.AddressInfo).port;await new Promise<void>(resolve=>listener.close(()=>resolve()));
const origin=`http://127.0.0.1:${port}`,statusFile=path.join(process.env.BUILDR_APP_DATA_DIR!,'development-live.json'),instanceFile=path.join(process.env.BUILDR_APP_DATA_DIR!,'instance.json');
const workbench = path.join(controller.root,'src/modules/workbench/application/development-workbench.ts');
const compatible = fs.readFileSync(workbench,'utf8');
const legacy = compatible.replace('!Object.hasOwn(taskViews, status)', "((process.env.BUILDR_DEV_LIVE === '0' && status === 'live') || !Object.hasOwn(taskViews, status))");
if (!process.argv.includes('--recovery')) fs.writeFileSync(workbench,legacy);
let output='';
const child=spawn(process.execPath,[path.join(controller.root,'tools/development/dev-live.ts'),'--target',workspace,'--port',String(port),'--no-open'],{cwd:controller.root,env:process.env,stdio:['ignore','pipe','pipe']});
child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{output+=chunk;});
const read=(file:string)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
async function until(predicate:()=>boolean|Promise<boolean>,message:string,timeout=60_000){const deadline=Date.now()+timeout;while(Date.now()<deadline){if(await predicate())return;if(child.exitCode!==null)throw new Error(`${message}: supervisor exited ${child.exitCode}\n${output.slice(-12000)}`);await new Promise(resolve=>setTimeout(resolve,100));}throw new Error(`${message}\n${output.slice(-12000)}`);}
const recoveryOnly = process.argv.includes('--recovery');
let browser:Awaited<ReturnType<typeof launchTestBrowser>>|undefined;
try{
  // The receipt can become ready before the supervisor registers its source watchers.
  const startupAnnouncement = `Buildr dev: ${origin} (same-origin source + API + HMR)`;
  await until(() => read(statusFile)?.phase === 'ready' && output.includes(startupAnnouncement), 'live host and source watcher startup');
  await new Promise(resolve => setTimeout(resolve, 300));
  const initial=read(instanceFile),runtimeFile=path.join(process.env.BUILDR_APP_DATA_DIR!,'agent-service/process/instance.json'),generation=read(runtimeFile).identity.generation;
  assert.equal(initial.url,origin);
  if (!recoveryOnly) {
    browser = await launchTestBrowser();
    const page = await browser.newPage();
    const errors: string[] = [];
    const socketFrames: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('websocket', socket => socket.on('framereceived', ({payload}) => {
      if (typeof payload === 'string') socketFrames.push(payload);
    }));
    await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 60000});
    await page.locator('#root > *').first().waitFor({state: 'attached', timeout: 30000});
    await until(() => socketFrames.some(frame => frame.includes('"type":"connected"')), 'Vite HMR socket did not connect', 15000);
    const stylesheet = page.locator('style[data-vite-dev-id$="/src/styles.css"]').first();
    await stylesheet.waitFor({state: 'attached', timeout: 15000});
    const mainStyle = path.resolve(controller.root, '../buildr-web/src/styles.css');
    const navigation = await page.evaluateHandle(() => document.documentElement);
    try {
      fs.appendFileSync(mainStyle, '\n:root{--buildr-live-proof:main-updated;}\n');
      await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--buildr-live-proof').trim() === 'main-updated', null, {timeout: 15000});
      assert.equal(await page.evaluate(previous => previous === document.documentElement, navigation), true);
    } catch (error) {
      throw new Error('Development stylesheet update not observed; recent HMR frames: ' + JSON.stringify(socketFrames.slice(-8)), {cause: error});
    }
    assert.equal(read(instanceFile).pid, initial.pid, 'frontend HMR must not restart the host');
    const reads: number[] = [];
    page.on('response', response => {
      if (response.url().includes('/agent-bot-v2/instances/') && response.url().includes('/tasks?') && response.url().includes('status=live')) reads.push(response.status());
    });
    await page.setViewportSize({width:390,height:844});
    const navigationToggle = page.locator('.development-sidebar-toggle button');
    await navigationToggle.waitFor();
    if (await navigationToggle.getAttribute('aria-pressed') !== 'true') await navigationToggle.click();
    const create = page.waitForResponse(r => r.request().method()==='POST' && r.url().endsWith('/agent-bot-v2/instances'));
    await page.getByRole('button',{name:'创建 V2 助手',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'创建助手'});
    await dialog.getByLabel('助手名称').fill('更新检查');
    await dialog.getByRole('button',{name:/创\s*建/}).click();
    const primaryId = (await (await create).json()).id;
    await page.locator('.bot-main .bot-bar').waitFor();
    if (!await page.locator('.bot-workbench-tabs').isVisible())
      await page.locator('.bot-main .bot-bar').getByRole('button',{name:'打开对话工作区',exact:true}).click({timeout:10000});
    const warning = page.getByText('状态筛选或返回数量无效。');
    // V2 goals and their wakeups are served by the resident host. Only the
    // standalone workbench query goes through the replaceable API generation.
    await page.getByText('暂无活跃目标').waitFor({timeout:15000});
    assert.equal(reads.at(-1),200);
    const queryGeneration = () => page.evaluate(async () => {
      const token = document.querySelector('meta[name="buildr-session"]')!.getAttribute('content')!;
      const r = await fetch('/api/v1/development-workbench/tasks?status=live', {headers:{'x-buildr-session':token}});
      return {id:r.headers.get('x-buildr-api-generation'),status:r.status};
    });
    const firstGeneration = await queryGeneration();
    assert.ok(firstGeneration.id);
    assert.equal(firstGeneration.status,400);
    assert.equal(await page.locator('.goal-table .ant-skeleton').count(),0);
    const operation = await page.evaluate(async primaryId => {
      const id = crypto.randomUUID();
      const token = document.querySelector('meta[name="buildr-session"]')!.getAttribute('content')!;
      const result = await fetch(`/api/v1/agent-bot-v2/instances/${primaryId}/assistant/discard`, {
        method: 'POST', headers: {'x-buildr-session':token,'x-buildr-operation':id,'content-type':'application/json'},
        body: JSON.stringify({id: crypto.randomUUID()}),
      });
      if (!result.ok) throw Error(`discard: ${result.status}`);
      return id;
    },primaryId);
    // A missing account must produce a terminal notice. No model, polling step,
    // manual assistant startup or second submission is needed to wake the queue.
    const botId = await page.evaluate(() => crypto.randomUUID());
    const checkWake = async (index: number) => {
      const result = await page.evaluate(async ({botId,index}) => {
        const base = '/api/v1/agent-bot-v2/instances';
        const headers = {'x-buildr-session':document.querySelector('meta[name="buildr-session"]')!.getAttribute('content')!, 'content-type':'application/json'};
        const post = async (url:string, body:unknown) => (await fetch(url,{method:'POST',headers,body:JSON.stringify(body)})).status;
        if (index===1 && await post(base,{id:botId})!==201) throw Error('V2 create failed');
        const endpoint = `${base}/${botId}/assistant/`;
        const id = crypto.randomUUID();
        const status = await post(endpoint+'messages',{id,text:'你好',mode:'chat',scopes:[],assistant:{model:'missing::offline',identity:'missing'}});
        if (status!==202) throw Error(`V2 accept: ${status}`);
        const deadline = Date.now()+8000;
        for (;;) {
          const state = await (await fetch(endpoint+'state',{headers})).json();
          if (!state.pending || Date.now()>=deadline) return {
            pending:state.pending, messages:state.messages.length, jobs:state.jobs.length,
            original:state.messages.filter((m:{id:string})=>m.id===id).length,
            notices:state.messages.filter((m:{role:string})=>m.role==='notice').length,
          };
          await new Promise(resolve=>setTimeout(resolve,100));
        }
      },{botId,index});
      assert.deepEqual(result,{pending:0,messages:2*index,jobs:0,original:1,notices:index},'V2 accepted input must wake the resident consumer');
    };
    await checkWake(1);
    const first = reads.length;
    await page.waitForTimeout(3400);
    assert.equal(reads.length,first,'no same-generation retry');
    fs.writeFileSync(workbench,legacy+'\n// another incompatible generation\n');
    const switched = (id:string|null)=>{const state=read(statusFile);return state?.phase==='ready' && state.current!==id && state.current===state.target;};
    await until(()=>switched(firstGeneration.id),'second generation');
    const secondGeneration = await queryGeneration();
    assert.notEqual(secondGeneration.id,firstGeneration.id);
    assert.equal(secondGeneration.status,400);
    fs.writeFileSync(workbench,compatible);
    await until(()=>switched(secondGeneration.id),'compatible generation');
    const compatibleGeneration = await queryGeneration();
    assert.notEqual(compatibleGeneration.id,secondGeneration.id);
    assert.equal(compatibleGeneration.status,200);
    await page.getByText('暂无活跃目标').waitFor({timeout:30000});
    assert.equal(reads.at(-1),200);
    const receipt = await page.evaluate(async ({primaryId,id}) => {
      const token = document.querySelector('meta[name="buildr-session"]')!.getAttribute('content')!;
      return (await fetch(`/api/v1/agent-bot-v2/instances/${primaryId}/assistant/operation-receipt?id=${id}`, {headers:{'x-buildr-session':token}})).json();
    },{primaryId,id:operation});
    assert.deepEqual(receipt,{id:operation,confirmed:true});
    await checkWake(2);
    assert.equal(await warning.count(),0);
    assert.equal(await page.evaluate(previous => previous === document.documentElement, navigation), true);
    assert.equal(read(instanceFile).pid,initial.pid);
    assert.deepEqual(errors, [], 'the source page must mount without browser errors');
    console.log(JSON.stringify({status: 'passed', checks: ['v2-wake-before-and-after-api-switch','development-browser-hmr', 'frontend-no-backend-restart','cross-generation-operation-receipt','idle-two-api-updates','no-same-generation-retry'], origin}));
  } else {
    const firstSnapshot=read(statusFile).current;
    const backend=path.join(controller.root,'src/web/http/session.ts'),original=fs.readFileSync(backend,'utf8');
    fs.writeFileSync(backend,original+'\nexport const = broken;\n');
    await until(()=>read(statusFile)?.phase==='failed','bad edit must be rejected before stopping');
    assert.equal(read(instanceFile).pid,initial.pid);assert.equal((await fetch(origin)).status,200);
    fs.writeFileSync(backend,original+'\n// valid latest backend edit\n');
    await until(()=>read(statusFile)?.phase==='ready'&&read(statusFile)?.current!==firstSnapshot,'fixed edit automatically adopted');
    const good=read(instanceFile),goodSnapshot=read(statusFile).current;
    const serverFile=path.join(controller.root,'src/web/http/server.ts'),serverSource=fs.readFileSync(serverFile,'utf8');
    fs.writeFileSync(serverFile,serverSource.replace("  if (typeof ensureRegisteredTarget", "  if (apiChild) throw new Error('injected-development-startup-failure');\n  if (typeof ensureRegisteredTarget"));
    await until(()=>read(statusFile)?.phase==='failed','startup failure restores last runnable snapshot');
    assert.equal(read(statusFile).current,goodSnapshot);assert.equal(read(instanceFile).pid,good.pid);assert.equal((await fetch(origin)).status,200);
    assert.equal(read(runtimeFile).identity.generation,generation,'host restarts and rollback must not switch or stop Harness execution');
    fs.writeFileSync(serverFile,serverSource);fs.writeFileSync(backend,original);
    await until(()=>read(statusFile)?.phase==='ready','source repair returns to normal updates');
    const sourceProfile=path.resolve(controller.root,'../buildr-harness/src/profile.ts'),profileText=fs.readFileSync(sourceProfile,'utf8');
    fs.writeFileSync(sourceProfile,profileText+'\n// latest harness edit\n');
    await until(()=>read(statusFile)?.phase==='ready'&&read(runtimeFile).identity.generation!==generation,'Harness update and automatic contract generation',90_000);
    const state=read(instanceFile),pageResponse=await fetch(origin),html=await pageResponse.text(),token=/name="buildr-session" content="([^"]+)"/.exec(html)![1]!;
    const status=await fetch(origin+'/api/v1/development/status',{headers:{'x-buildr-session':token}});assert.equal(status.status,200);assert.equal((await status.json()).hostSnapshot,read(statusFile).current);
    assert.equal(state.pid,initial.pid);
    const manager=read(statusFile).manager;
    fs.appendFileSync(path.join(controller.root,'tools/development/dev-live.ts'),'\n// manager upgrade\n');
    await until(()=>read(statusFile)?.phase==='ready' && read(statusFile)?.manager!==manager,'manager handoff');
    assert.equal(read(instanceFile).pid,initial.pid);
    assert.equal(read(statusFile).harness.generation,read(runtimeFile).identity.generation);
    console.log(JSON.stringify({status:'passed',checks:['syntax-failure-retains-host','automatic-recovery','startup-rollback','execution-backend-retained','harness-contract-update','current-version-status'],origin}));
  }
}catch(error){process.stderr.write(output.slice(-16000)+'\n');throw error;}
finally{
  await browser?.close();
  if(child.exitCode===null){child.kill('SIGTERM');const deadline=Date.now()+30_000;while(child.exitCode===null&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));assert.notEqual(child.exitCode,null,'supervisor cleanup must settle');}
  await stopAgentProcess({dataRoot:process.env.BUILDR_APP_DATA_DIR!,profileId:'development',mode:'if-idle'});
  assert.equal(fs.existsSync(instanceFile),false,'owned host receipt must be released');
  assert.equal(read(statusFile).phase,'stopped');
}

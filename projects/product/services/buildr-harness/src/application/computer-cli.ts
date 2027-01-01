import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {driver,preference,inspectDriver} from './computer.ts';
import {privateDirectory} from '../process/ownership.ts';

const actions = ['click','set_value','type_text','press_key','scroll'];
const tools = ['list_windows','get_window_state','run_steps'];
const positive = (n:unknown) => Number.isSafeInteger(n) && Number(n)>0;
export function windowRequest(tool:string,args:Record<string,any>,revision:string){
  if(tool==='list_windows'){
    if(positive(args.pid)) return {pid:args.pid};
    if(typeof args.app==='string' && args.app.trim()) return {app:args.app.trim()};
    throw Error('请指定应用或进程。');
  }
  if(!positive(args.pid)||!positive(args.window_id)) throw Error('请先确认窗口。');
  const target = {session:'buildr-'+revision.slice(0,12)+'-'+args.pid+'-'+args.window_id,pid:args.pid,window_id:args.window_id};
  if(tool==='get_window_state'){
    const {include_accessibility_tree,include_screenshot,query,max_elements,max_depth} = args;
    return {...target,include_accessibility_tree,include_screenshot,query,max_elements,max_depth};
  }
  if(tool!=='run_steps'||!Array.isArray(args.steps)||!args.steps.length||args.steps.length>8)
    throw Error('仅支持同一窗口内的 1–8 步操作。');
  for(const step of args.steps){
    if(!actions.includes(step?.tool)||!step.args||Object.keys(step).some(k=>!['tool','args'].includes(k))||
       ['session','pid','window_id','app','delivery_mode','foreground_fallback','observe','screenshot_out_file'].some(k=>k in step.args))
      throw Error('不支持该操作或跨窗口目标。');
  }
  return {...target,steps:args.steps,delivery_mode:'background',foreground_fallback:false,observe:{since:null,include_screenshot:false}};
}

async function main(){
  const [root,revision,tool,name] = process.argv.slice(2);
  const check = () => {
    const current = preference(root);
    if(!current.enabled||current.revision!==revision) throw Error('电脑操作已关闭或配置已变化，请重新发起对话轮次。');
  };
  check();
  const describe = tool==='describe' && [...actions,...tools].includes(name);
  if(!describe && !tools.includes(tool)) throw Error('不支持的电脑操作。');
  const input = describe ? '' : JSON.stringify(windowRequest(tool,JSON.parse(fs.readFileSync(0,'utf8')),revision));
  const status = await inspectDriver(true);
  if(!status.accessibility||!status.screenRecording) throw Error(status.diagnostic||'请在电脑操作设置中检查授权。');
  check();
  const result = spawnSync(driver,describe?['describe',name]:['call',tool],{input,encoding:'utf8',timeout:75000,maxBuffer:24000000});
  if(result.error) throw Error('驱动结果未知，请先读回窗口，勿重复操作。');
  if(result.status!==0) throw Error(result.stderr || result.stdout || '驱动调用未确认。');
  if(describe) return process.stdout.write(result.stdout);
  const data = JSON.parse(result.stdout);
  if(data.screenshot_png_b64){
    const directory = path.join(root,'agent-service','computer-capture');
    privateDirectory(directory);
    const latest = path.join(directory,'latest.png');
    const temp = latest+'.'+process.pid;
    fs.writeFileSync(temp,Buffer.from(data.screenshot_png_b64,'base64'),{mode:0o600,flag:'wx'});
    fs.renameSync(temp,latest);
    delete data.screenshot_png_b64;
    data.screenshot_file_path = latest;
  }
  console.log(JSON.stringify(data));
}
if(process.argv[1]===import.meta.filename) main().catch(error=>{console.error(error.message);process.exitCode=1;});

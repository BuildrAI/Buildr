import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {AgentServiceError,fail} from '../domain/agent-state.ts';

const exec=promisify(execFile);
const bundle='/Applications/CuaDriver.app';
const binary=(app:string)=>path.join(app,'Contents/MacOS/cua-driver');
const options={timeout:12000,maxBuffer:128*1024};
const requirement='anchor apple generic and identifier "com.trycua.driver" and certificate leaf[subject.OU] = "YCK386LBJ7"';
const maximum=160*1024*1024;
const repo='trycua/cua';
const curl=['-q','--proto','=https','--proto-redir','=https','--fail','--silent','--show-error','--location','--max-redirs','4','--connect-timeout','10'];

export type InstallRequest={current:string;latest:string;digest:string};
type Asset={name:string;digest:string;size:number};
type Release={tag_name:string;draft:boolean;assets:Asset[]};

export function newer(a:string,b:string){
  if(!b)return true;
  const parts=b.split('.').map(Number);
  for(const [i,n] of a.split('.').map(Number).entries())if(n!==parts[i])return n>parts[i]!;
  return false;
}

// The upstream repository also publishes other products and marks some stable tags prerelease.
export function selectRelease(releases:Release[],arch:string){
  let latest='';
  let assets:Asset[]=[];
  for(const release of releases){
    const version=/^cua-driver-rs-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
    if(!release.draft&&version&&newer(version,latest)){latest=version;assets=release.assets;}
  }
  const stem='cua-driver-rs-'+latest+'-darwin-'+arch;
  const asset=assets.find(a=>a.name===stem+'.tar.gz');
  if(!latest||!asset||!/^sha256:[a-f0-9]{64}$/.test(asset.digest)||!Number.isSafeInteger(asset.size)||asset.size<=0||asset.size>maximum)
    fail('computer_release_missing','找不到可验证的 CuaDriver 稳定版，请稍后重新检查。',502);
  return {latest,stem,digest:asset.digest,size:asset.size};
}

async function release(){
  if(process.platform!=='darwin'||!['arm64','x64'].includes(process.arch))
    fail('computer_platform','仅支持 Apple 芯片和 Intel Mac。');
  const result=await exec('/usr/bin/curl',[...curl,'--max-time','25','--max-filesize','12582912',
    'https://api.github.com/repos/'+repo+'/releases?per_page=30'],{timeout:30000,maxBuffer:12582912});
  return selectRelease(JSON.parse(result.stdout),process.arch==='arm64'?'arm64':'x86_64');
}

export async function signedVersion(app:string){
  if(!fs.lstatSync(app,{throwIfNoEntry:false}))return '';
  try{
    if(!fs.lstatSync(app).isDirectory()||fs.realpathSync(binary(app))!==binary(app))throw Error();
    await exec('/usr/bin/codesign',['--verify','--deep','--strict','-R='+requirement,app],options);
    const result=await exec(binary(app),['--version'],options);
    const version=/^cua-driver (\d+\.\d+\.\d+)$/.exec(result.stdout.trim())?.[1];
    if(version)return version;
  }catch{}
  fail('computer_identity','无法确认 CuaDriver 的签名或版本，已停止安装。',409);
}

export async function checkComputerRelease(){
  try{
    const {latest,digest}=await release();
    const current=await signedVersion(bundle);
    return {latest,current,digest,available:newer(latest,current),checkedAt:new Date().toISOString()};
  }catch(error){
    if(error instanceof AgentServiceError)throw error;
    fail('computer_check_failed','无法从 GitHub 检查更新，请检查网络或稍后重试。',502);
  }
}

export async function downloadComputer(stage:string,request:InstallRequest){
  const {latest,stem,digest,size}=await release();
  if(request.latest!==latest||request.digest!==digest||!newer(latest,request.current))
    fail('computer_changed','版本已变化或无需升级，请重新检查。',409);
  const archive=path.join(stage,'release.tar.gz');
  const url='https://github.com/'+repo+'/releases/download/cua-driver-rs-v'+latest+'/'+stem+'.tar.gz';
  await exec('/usr/bin/curl',[...curl,'--max-time','150','--max-filesize',String(size),'-o',archive,url],{timeout:155000});
  if(fs.statSync(archive).size!==size||'sha256:'+createHash('sha256').update(await fs.promises.readFile(archive)).digest('hex')!==digest)
    fail('computer_digest','下载文件校验失败，未替换驱动。',502);
  await exec('/usr/bin/tar',['-xzf',archive,'-C',stage,'--strip-components','1',stem+'/CuaDriver.app'],{timeout:30000});
  const candidate=path.join(stage,'CuaDriver.app');
  if(await signedVersion(candidate)!==latest)fail('computer_version','下载版本与目标不符。',409);
  return candidate;
}

async function stopDaemon(bundle:string){
  const {stdout}=await exec(binary(bundle),['permissions','status','--json'],options);
  const status=JSON.parse(stdout);
  if(status.daemon_running===false)return;
  const source=status.source;
  if(source?.responsible_executable!==binary(bundle)||!Number.isSafeInteger(source.pid)||source.pid<1)
    fail('computer_owner','无法确认正在运行的驱动归属，未进行替换。',409);
  const result=await exec(binary(bundle),['sessions','--json'],options);
  if(JSON.parse(result.stdout).sessions.some((s:{recording_active:boolean;idle_seconds:number})=>s.recording_active||!(s.idle_seconds>=30)))
    fail('computer_busy','驱动正在录制或刚被使用，请结束操作并等待 30 秒后重试。',409);
  await exec(binary(bundle),['stop','--expected-pid',String(source.pid)],options);
  for(let i=0;i<50;i++){
    try{process.kill(source.pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')return;throw error;}
    await delay(100);
  }
  fail('computer_busy','驱动尚未退出，未替换应用。',409);
}

// The service passes only the validated request. Tests use an isolated applications directory.
export async function installComputer(request:InstallRequest,applications='/Applications'){
  const bundle=path.join(applications,'CuaDriver.app');
  if(process.platform!=='darwin')fail('computer_platform','仅支持 macOS。');
  const lock=path.join(applications,'.buildr-cua-install');
  try{fs.mkdirSync(lock,{mode:0o700});}catch(error){
    if((error as NodeJS.ErrnoException).code==='EEXIST')fail('computer_locked','已有安装或待恢复的驱动，请核对应用程序目录。',409);
    fail('computer_access','无法写入应用程序目录，请检查本机权限。',403);
  }
  const previous=path.join(lock,'previous.app');
  try{
    const candidate=await downloadComputer(lock,request);
    const staged=fs.lstatSync(candidate);
    if(await signedVersion(bundle)!==request.current)fail('computer_changed','本机驱动已变化，请重新检查。',409);
    if(request.current){
      await stopDaemon(bundle);
      if(await signedVersion(bundle)!==request.current)fail('computer_changed','驱动已被其他程序更换。',409);
      fs.renameSync(bundle,previous);
    }
    try{
      if(fs.lstatSync(bundle,{throwIfNoEntry:false}))throw Error();
      fs.renameSync(candidate,bundle);
      if(await signedVersion(bundle)!==request.latest)throw Error();
    }catch(error){
      const active=fs.lstatSync(bundle,{throwIfNoEntry:false});
      if(active?.ino===staged.ino&&active.dev===staged.dev&&!fs.existsSync(candidate))fs.renameSync(bundle,candidate);
      if(request.current&&!fs.existsSync(bundle))fs.renameSync(previous,bundle);
      throw error;
    }
    if(request.current)fs.rmSync(previous,{recursive:true});
  }catch(error){
    if(fs.existsSync(previous))fail('computer_recovery','安装未完成，原应用已保留在 '+previous+'，请核对后恢复。',409);
    if(error instanceof AgentServiceError)throw error;
    fail('computer_install_failed','下载或安装未确认，请检查网络和应用程序目录，再重新检查版本。',502);
  }finally{
    if(!fs.existsSync(previous))fs.rmSync(lock,{recursive:true,force:true});
  }
}

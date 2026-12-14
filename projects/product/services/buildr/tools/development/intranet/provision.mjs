import {readFileSync} from 'node:fs';
import {openState} from './state.mjs';
const s=openState(process.argv[2]);
try{
  const {username,password,role,taskId}=JSON.parse(readFileSync(0,'utf8'));
  if(!['admin','owner','member'].includes(role)||(role==='admin')!==(username===s.config.admin)
    ||(role==='owner'&&!s.task(taskId)))throw Error('无效的初始化参数');
  const account=await s.accounts.provision(username,password);
  if(!account)throw Error('该账号已存在');
  if(role!=='admin')s.accounts.grantProjectMembership(s.scope,account.id);
  if(role==='owner')s.accounts.assignTaskOwner({...s.scope,taskId},account.id);
  s.log('setup','登记账号',username);
}finally{s.close()}

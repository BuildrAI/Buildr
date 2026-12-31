import { Button } from 'antd';
import type { ConnectionView } from './types.ts';

export function ConversationConnectionNotice({ready,loading,error,connection,models,onSettings}:{
  models?:boolean;ready?:boolean;loading?:boolean;error?:string;connection?:ConnectionView;onSettings:()=>void;
}){
  if(connection?.enabled)return null;
  if(error&&!models)return <small role="status">{error}</small>;
  if(!error&&(ready===false||loading))return null;
  return <div className="ac-connect-notice"><span>{error||(connection?'运行组件尚未就绪':'请先连接模型')}</span><Button type="link" size="small" onClick={onSettings}>{models?'管理模型':'前往设置'}</Button></div>;
}

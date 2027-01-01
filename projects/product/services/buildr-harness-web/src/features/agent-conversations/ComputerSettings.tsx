import {useEffect,useState} from 'react';
import {Alert,Button,Card,Flex,Space,Switch,Tag,Typography} from 'antd';
import {ReloadOutlined} from '@ant-design/icons';
import {useAgentConversations} from './AgentConversationsContext.tsx';
import type {ComputerComputer} from '../../../build/generated/agent-service-http-dto';

export function ComputerSettings(){
  const {api}=useAgentConversations();
  const [view,setView]=useState<ComputerComputer>();
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    api.readComputer().then(value=>{if(live)setView(value);},e=>{if(live)setError(e.message);})
      .finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;};
  },[api]);
  async function update(enabled?:boolean){
    setBusy(true);
    setError('');
    try{
      setView(enabled===undefined||!view ? await api.readComputer() :
        await api.saveComputer({enabled,expectedRevision:view.revision}));
    }catch(e){setError(e instanceof Error?e.message:'状态未确认，请重新检查。');}
    finally{setBusy(false);}
  }
  const ready=view?.accessibility&&view.screenRecording&&!view.diagnostic;
  const permission=(label:string,granted:boolean)=><Flex justify="space-between" align="center">
    <span>{label}</span><Tag color={granted?'success':'warning'}>{granted?'已授权':'待授权'}</Tag>
  </Flex>;
  return <Card title="自动操作电脑" extra={<Switch aria-label="自动操作电脑" checked={!!view?.enabled}
    disabled={busy||(!view?.enabled&&!ready)} onChange={enabled=>void update(enabled)}/>}>
    <Space direction="vertical" size="middle" style={{width:'100%'}}>
      <Typography.Text type="secondary">允许本机支持命令执行和系统指令的智能体通过 CuaDriver 读取窗口、截屏、点击和输入。开启后从下一轮对话生效。关闭后停止接受新的内置操作，系统授权保持不变。</Typography.Text>
      <Flex justify="space-between" align="center"><strong>系统授权</strong>
        <Button size="small" icon={<ReloadOutlined/>} loading={busy} onClick={()=>void update()}>重新检查</Button>
      </Flex>
      {error&&<Alert type="error" message={error}/>}
      {view&&(view.diagnostic?<Alert type="warning" message={view.diagnostic}/>:<>
        {permission('辅助功能（控制 Mac）',view.accessibility)}
        {permission('屏幕录制',view.screenRecording)}
        {!ready&&<Alert type="info" message="请在 macOS 系统设置的“隐私与安全性”中为 CuaDriver 授权，然后重新检查。"/>}
      </>)}
      <Typography.Text type="secondary">{view?.version} · 使用本机驱动。窗口截图会覆盖保存在本机的上一张截图。</Typography.Text>
    </Space>
  </Card>;
}

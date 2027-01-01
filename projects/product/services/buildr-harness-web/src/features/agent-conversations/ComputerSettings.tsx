import {useEffect,useState} from 'react';
import {Alert,Button,Card,Divider,Flex,Modal,Space,Switch,Tag,Typography} from 'antd';
import {DownloadOutlined,ReloadOutlined} from '@ant-design/icons';
import {useAgentConversations} from './AgentConversationsContext.tsx';
import type {ComputerComputer,CuaComputerRelease} from '../../../build/generated/agent-service-http-dto';

export function ComputerSettings(){
  const {api}=useAgentConversations();
  const [view,setView]=useState<ComputerComputer>();
  const [release,setRelease]=useState<CuaComputerRelease>();
  const [confirm,setConfirm]=useState(false);
  const [pending,setPending]=useState('read');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const busy=!!pending;
  useEffect(()=>{
    let live=true;
    api.readComputer().then(value=>{if(live)setView(value);},e=>{if(live)setError(e.message);})
      .finally(()=>{if(live)setPending('');});
    return ()=>{live=false;};
  },[api]);
  async function update(action:'read'|'check'|'install'|'switch'){
    if(busy)return;
    setPending(action);
    setError('');
    setNotice('');
    setConfirm(false);
    try{
      if(action==='check'){
        const info=await api.checkComputer();
        setRelease(info);
        if(!info.current)setConfirm(true);
        if(view?.version!==(info.current?'cua-driver '+info.current:''))setView(await api.readComputer());
      }else if(action==='install'&&release){
        const {current,latest,digest}=release;
        const next=await api.installComputer({current,latest,digest});
        setView(next);
        setRelease(undefined);
        if(next.version!=='cua-driver '+latest)throw Error('安装版本尚未确认，请重新检查。');
        setNotice((current?'已更新至 ':'已安装 ')+next.version);
      }else if(action==='switch'&&view){
        setView(await api.saveComputer({enabled:!view.enabled,expectedRevision:view.revision}));
      }else{
        setRelease(undefined);
        setView(await api.readComputer());
      }
    }catch(e){
      setRelease(undefined);
      setError(e instanceof Error?e.message:'状态未确认，请重新检查。');
      if(action==='install')setView(await api.readComputer().catch(()=>undefined));
    }finally{setPending('');}
  }
  const ready=view?.accessibility&&view.screenRecording&&!view.diagnostic;
  const permission=(label:string,granted:boolean)=><Flex justify="space-between" align="center">
    <span>{label}</span><Tag color={granted?'success':'warning'}>{granted?'已授权':'待授权'}</Tag>
  </Flex>;
  return <Card title="自动操作电脑" extra={<Switch aria-label="自动操作电脑" checked={!!view?.enabled}
    disabled={busy||(!view?.enabled&&!ready)} onChange={()=>void update('switch')}/>}>
    <Space direction="vertical" size="middle" style={{width:'100%'}}>
      <Typography.Text type="secondary">允许智能体通过 CuaDriver 读取窗口、截屏、点击和输入。开启后从下一轮对话生效。关闭后停止接受新的内置操作，系统授权保持不变。</Typography.Text>
      <Flex justify="space-between" align="center"><strong>系统授权</strong>
        <Button size="small" icon={<ReloadOutlined/>} disabled={busy} loading={pending==='read'} onClick={()=>void update('read')}>重新检查</Button>
      </Flex>
      <Typography.Text type="secondary">macOS 将权限授予实际操作电脑的 CuaDriver。在“隐私与安全性”中查找 CuaDriver 即可，无需单独添加 Buildr 或 Buildr Dev。</Typography.Text>
      {view&&(view.diagnostic?<Alert type="warning" message={view.diagnostic}/>:<>
        {permission('辅助功能（控制 Mac）',view.accessibility)}
        {permission('屏幕录制',view.screenRecording)}
        {!ready&&<Alert type="info" message="请为 CuaDriver 授权，然后重新检查。"/>}
      </>)}
      <Divider style={{margin:0}}/>
      <Flex wrap gap="small" align="center" justify="space-between">
        <strong>{view?.version||'CuaDriver'}</strong>
        <Space wrap>
          {(release?.available||!view?.version)&&<Button size="small" type="primary" icon={<DownloadOutlined/>}
            disabled={busy||!view} loading={pending==='install'||(!view?.version&&pending==='check')}
            onClick={()=>release?.available?setConfirm(true):void update('check')}>
            {pending==='install'?'正在下载并校验…':release?.current?'更新至 '+release.latest:'下载并安装'}
          </Button>}
          {view?.version&&<Button size="small" icon={<ReloadOutlined/>} disabled={busy} loading={pending==='check'}
            onClick={()=>void update('check')}>检查更新</Button>}
        </Space>
      </Flex>
      {release&&<Typography.Text type="secondary">{release.available?'发现新版本 '+release.latest:'当前无需更新'} · 上次检查 {new Date(release.checkedAt).toLocaleString()}</Typography.Text>}
      {notice&&<Alert type="success" message={notice}/>}
      {error&&<Alert type="error" message={error}/>}
      <Typography.Text type="secondary">使用本机共享驱动。窗口截图会覆盖保存在本机的上一张截图。</Typography.Text>
    </Space>
    <Modal open={confirm} title={(release?.current?'更新至':'下载并安装')+' CuaDriver '+release?.latest}
      okText={release?.current?'确认更新':'确认安装'} cancelText="取消" onCancel={()=>setConfirm(false)} onOk={()=>void update('install')}>
      <p>从 GitHub 官方发行页下载并校验签名，安装到 /Applications/CuaDriver.app。</p>
      {release?.current&&<p>将重启共享驱动，使用它的其他应用也会受影响。请先结束电脑操作。更新后如权限失效，请重新授权。</p>}
    </Modal>
  </Card>;
}

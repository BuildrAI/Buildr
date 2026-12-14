param([ValidateSet('Start','Stop','Accounts','Status')][string]$Action='Status',[switch]$Quiet)
$ErrorActionPreference='Stop'
$env:PSModulePath="$PSHOME\Modules;$env:PSModulePath"
$state=$PSScriptRoot
$config=Get-Content "$state\config.json" -Raw -Encoding UTF8|ConvertFrom-Json
$node=$config.node
$env:Path="$(Split-Path $node);$($config.gitPath);$env:Path"
$entry="$state\code\tools\development\intranet"
$url="http://127.0.0.1:$($config.localPort)"
function Get-TeamService($name){
  $arg="$entry\$name.mjs"
  Get-CimInstance Win32_Process -Filter "Name='node.exe'"|Where-Object {$_.ExecutablePath -eq $node -and $_.CommandLine.Contains($arg)}
}
function Show-Notice($message){
  if($Quiet){Write-Output $message;return}
  Add-Type -AssemblyName PresentationFramework
  [void][Windows.MessageBox]::Show($message,'Buildr 内网版')
}
try{
  if($Action -eq 'Accounts'){
    Add-Type -AssemblyName System.Security
    Add-Type -AssemblyName System.Windows.Forms
    $form=New-Object Windows.Forms.Form
    $form.Text='Buildr 内网版 · 仅本机管理'
    $form.StartPosition='CenterScreen'
    $form.ClientSize=New-Object Drawing.Size(500,240)
    $form.Font=New-Object Drawing.Font('Microsoft YaHei UI',10)
    $y=12
    foreach($text in @("本机管理   $url","员工入口   https://$($config.lan.ip):$($config.lan.port)")){
      $label=New-Object Windows.Forms.Label
      $label.Text=$text
      $label.SetBounds(16,$y,470,29)
      $form.Controls.Add($label)
      $y+=30
    }
    foreach($name in 'lan-admin','lan-owner','lan-member'){
      $label=New-Object Windows.Forms.Label
      $label.Text=@{'lan-admin'='本机管理员';'lan-owner'='负责人';'lan-member'='成员'}[$name]+"     $name"
      $label.SetBounds(16,8+$y,290,36)
      $copy=New-Object Windows.Forms.Button
      $copy.Text='复制密码'
      $copy.Tag=$name
      $copy.SetBounds(330,$y,135,39)
      $copy.Add_Click({
        param($sender,$eventArgs)
        $cipher=[IO.File]::ReadAllBytes("$state\$($sender.Tag).bin")
        $bytes=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        try{[Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString($bytes));$sender.Text='已复制'}finally{[Array]::Clear($bytes,0,$bytes.Length)}
      })
      $form.Controls.AddRange(@($label,$copy))
      $y+=52
    }
    [void]$form.ShowDialog();$form.Dispose();return
  }
  $mutex=[Threading.Mutex]::new($false,'Local\BuildrTeam4470')
  if(!$mutex.WaitOne(0)){throw '已有启停操作进行中'}
  try{
    if($Action -eq 'Stop'){
      foreach($name in 'web','worker'){[IO.File]::WriteAllText("$state\stop-$name",'stop')}
      for($i=0;$i -lt 50;$i++){if(!(Get-TeamService server) -and !(Get-TeamService worker)){Show-Notice '团队入口和执行机已停止';return};Start-Sleep -Milliseconds 500}
      throw '尚未确认停止，请检查日志'
    }
    if($Action -eq 'Start'){
      foreach($name in 'server','worker'){
        if(Get-TeamService $name){continue}
        $flag=if($name -eq 'server'){'web'}else{'worker'}
        if(Test-Path "$state\stop-$flag"){Remove-Item -LiteralPath "$state\stop-$flag"}
        $proc=Start-Process -FilePath $node -WorkingDirectory $state -WindowStyle Hidden -ArgumentList ('"'+$entry+'\'+$name+'.mjs" "'+$state+'\config.json"') -RedirectStandardOutput "$state\$name.log" -RedirectStandardError "$state\$name.err" -PassThru
        Start-Sleep -Milliseconds 1200
        if($proc.HasExited){throw "启动失败，请检查 $state\$name.err"}
      }
    }
    $web=Get-TeamService server
    if(!$web -or !(Get-TeamService worker)){throw '服务未运行'}
    foreach($port in $config.localPort,$config.lan.port){
      if((Get-NetTCPConnection -LocalPort $port -State Listen).OwningProcess -ne $web.ProcessId){throw '端口与内网版服务不匹配'}
    }
    if($Action -eq 'Start' -and !$Quiet){Start-Process -FilePath $url}else{Show-Notice "Ready $url"}
  }finally{$mutex.ReleaseMutex();$mutex.Dispose()}
}catch{Show-Notice $_.Exception.Message;exit 1}

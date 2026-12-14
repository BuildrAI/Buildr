#requires -Version 7
param([Parameter(Mandatory)][string]$Ip,[Parameter(Mandatory)][string]$Cidr,[Parameter(Mandatory)][string]$OpenSSL,[string]$Task='local-team-smoke')
$ErrorActionPreference='Stop'
$root=(git -C $PSScriptRoot rev-parse --show-toplevel)
$root=(Resolve-Path $root).Path
$svc="$root\projects\product\services\buildr"
$state="$root\.git\team-lan"
if(Test-Path $state){throw '已有内网部署，请先备份并检查，不覆盖'}
if((node -p process.version) -ne 'v24.15.0'){throw '需要 Windows Node 24.15.0'}
if($Ip -notmatch '^\d+\.\d+\.\d+\.\d+::Parse($Ip).Equals([Net.IPAddress]::Parse((Get-NetIPAddress -IPAddress $Ip).IPAddress))){throw 'IP 不匹配'}
if(Get-NetTCPConnection -LocalPort 4470,4471 -State Listen -ErrorAction SilentlyContinue){throw '端口占用'}
$workspace=((Get-Content "$root\.buildr\workspace.yml"|Select-String '^id: ').Line -replace '^id: ','').Trim()
New-Item -ItemType Directory $state | Out-Null
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls.exe $state /inheritance:r /grant:r "*$($sid):(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
if($LASTEXITCODE){throw '目录授权失败'}
foreach($dir in 'src\modules\task\application','src\modules\task\persistence','tools\development\intranet'){
  New-Item -ItemType Directory -Force -Path "$state\code\$dir"|Out-Null
}
foreach($file in 'application\team-run-worker.ts','application\team-run-application.ts','persistence\pilot-accounts.ts','persistence\team-run-store.ts'){
  Copy-Item "$svc\src\modules\task\$file" "$state\code\src\modules\task\$file"
}
Copy-Item "$PSScriptRoot\*" "$state\code\tools\development\intranet" -Include *.js,*.mjs,*.html,*.css
Get-Content "$PSScriptRoot\control.ps1" -Raw | Set-Content "$state\control.ps1" -Encoding utf8BOM
$config=@{root=$root;workspaceId=$workspace;projectId='product';repositoryId='buildr-source';baseCommit=(git -C $root rev-parse HEAD);workerId=$env:COMPUTERNAME;admin='lan-admin';node=(Get-Command node.exe).Source;gitPath=(Split-Path (Get-Command git.exe).Source);localPort=4471;lan=@{ip=$Ip;port=4470;networks=@($Cidr)};targets=@(@{name='GitHub';url='https://github.com/BuildrAI/Buildr'},@{name='npm';url='https://registry.npmjs.org/'})}
$config|ConvertTo-Json -Depth 5|Set-Content "$state\config.json" -Encoding utf8NoBOM
& $OpenSSL req -x509 -newkey rsa:3072 -nodes -days 90 -sha256 -subj "/CN=$Ip" -addext "subjectAltName=IP:$Ip" -addext 'basicConstraints=critical,CA:FALSE' -addext 'extendedKeyUsage=serverAuth' -addext 'keyUsage=critical,digitalSignature,keyEncipherment' -out "$state\server.crt" -keyout "$state\server.key" 2> "$state\cert.log"
if($LASTEXITCODE){throw '证书生成失败'}
& $OpenSSL x509 -in "$state\server.crt" -noout -fingerprint -sha256 -dates
if($LASTEXITCODE){throw '证书检查失败'}
foreach($role in 'admin','owner','member'){
  $name="lan-$role"
  $pass=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(21))
  $cipher=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($pass),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllBytes("$state\$name.bin",$cipher)
  @{username=$name;role=$role;password=$pass;taskId=$Task}|ConvertTo-Json -Compress | node "$state\code\tools\development\intranet\provision.mjs" "$state\config.json"
  if($LASTEXITCODE){throw '初始化失败'}
}
Copy-Item "$state\server.crt" "$state\Buildr-$Ip.crt"
Write-Output "Installed $state"
 -or $Cidr -notmatch '^\d+\.\d+\.\d+\.\d+/([1-9]|[12][0-9]|3[0-2])::Parse($Ip).Equals([Net.IPAddress]::Parse((Get-NetIPAddress -IPAddress $Ip).IPAddress))){throw 'IP 不匹配'}
if(Get-NetTCPConnection -LocalPort 4470,4471 -State Listen -ErrorAction SilentlyContinue){throw '端口占用'}
$workspace=((Get-Content "$root\.buildr\workspace.yml"|Select-String '^id: ').Line -replace '^id: ','').Trim()
New-Item -ItemType Directory $state | Out-Null
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls.exe $state /inheritance:r /grant:r "*$($sid):(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
if($LASTEXITCODE){throw '目录授权失败'}
foreach($dir in 'src\modules\task\application','src\modules\task\persistence','tools\development\intranet'){
  New-Item -ItemType Directory -Force -Path "$state\code\$dir"|Out-Null
}
foreach($file in 'application\team-run-worker.ts','application\team-run-application.ts','persistence\pilot-accounts.ts','persistence\team-run-store.ts'){
  Copy-Item "$svc\src\modules\task\$file" "$state\code\src\modules\task\$file"
}
Copy-Item "$PSScriptRoot\*" "$state\code\tools\development\intranet" -Include *.js,*.mjs,*.html,*.css
Get-Content "$PSScriptRoot\control.ps1" -Raw | Set-Content "$state\control.ps1" -Encoding utf8BOM
$config=@{root=$root;workspaceId=$workspace;projectId='product';repositoryId='buildr-source';baseCommit=(git -C $root rev-parse HEAD);workerId=$env:COMPUTERNAME;admin='lan-admin';node=(Get-Command node.exe).Source;gitPath=(Split-Path (Get-Command git.exe).Source);localPort=4471;lan=@{ip=$Ip;port=4470;networks=@($Cidr)};targets=@(@{name='GitHub';url='https://github.com/BuildrAI/Buildr'},@{name='npm';url='https://registry.npmjs.org/'})}
$config|ConvertTo-Json -Depth 5|Set-Content "$state\config.json" -Encoding utf8NoBOM
& $OpenSSL req -x509 -newkey rsa:3072 -nodes -days 90 -sha256 -subj "/CN=$Ip" -addext "subjectAltName=IP:$Ip" -addext 'basicConstraints=critical,CA:FALSE' -addext 'extendedKeyUsage=serverAuth' -addext 'keyUsage=critical,digitalSignature,keyEncipherment' -out "$state\server.crt" -keyout "$state\server.key" 2> "$state\cert.log"
if($LASTEXITCODE){throw '证书生成失败'}
& $OpenSSL x509 -in "$state\server.crt" -noout -fingerprint -sha256 -dates
if($LASTEXITCODE){throw '证书检查失败'}
foreach($role in 'admin','owner','member'){
  $name="lan-$role"
  $pass=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(21))
  $cipher=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($pass),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllBytes("$state\$name.bin",$cipher)
  @{username=$name;role=$role;password=$pass;taskId=$Task}|ConvertTo-Json -Compress | node "$state\code\tools\development\intranet\provision.mjs" "$state\config.json"
  if($LASTEXITCODE){throw '初始化失败'}
}
Copy-Item "$state\server.crt" "$state\Buildr-$Ip.crt"
Write-Output "Installed $state"
){throw '只接受 IPv4 地址和 CIDR 网段'}
if(![Net.IPAddress]::Parse($Ip).Equals([Net.IPAddress]::Parse((Get-NetIPAddress -IPAddress $Ip).IPAddress))){throw 'IP 不匹配'}
if(Get-NetTCPConnection -LocalPort 4470,4471 -State Listen -ErrorAction SilentlyContinue){throw '端口占用'}
$workspace=((Get-Content "$root\.buildr\workspace.yml"|Select-String '^id: ').Line -replace '^id: ','').Trim()
New-Item -ItemType Directory $state | Out-Null
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls.exe $state /inheritance:r /grant:r "*$($sid):(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
if($LASTEXITCODE){throw '目录授权失败'}
foreach($dir in 'src\modules\task\application','src\modules\task\persistence','tools\development\intranet'){
  New-Item -ItemType Directory -Force -Path "$state\code\$dir"|Out-Null
}
foreach($file in 'application\team-run-worker.ts','application\team-run-application.ts','persistence\pilot-accounts.ts','persistence\team-run-store.ts'){
  Copy-Item "$svc\src\modules\task\$file" "$state\code\src\modules\task\$file"
}
Copy-Item "$PSScriptRoot\*" "$state\code\tools\development\intranet" -Include *.js,*.mjs,*.html,*.css
Get-Content "$PSScriptRoot\control.ps1" -Raw | Set-Content "$state\control.ps1" -Encoding utf8BOM
$config=@{root=$root;workspaceId=$workspace;projectId='product';repositoryId='buildr-source';baseCommit=(git -C $root rev-parse HEAD);workerId=$env:COMPUTERNAME;admin='lan-admin';node=(Get-Command node.exe).Source;gitPath=(Split-Path (Get-Command git.exe).Source);localPort=4471;lan=@{ip=$Ip;port=4470;networks=@($Cidr)};targets=@(@{name='GitHub';url='https://github.com/BuildrAI/Buildr'},@{name='npm';url='https://registry.npmjs.org/'})}
$config|ConvertTo-Json -Depth 5|Set-Content "$state\config.json" -Encoding utf8NoBOM
& $OpenSSL req -x509 -newkey rsa:3072 -nodes -days 90 -sha256 -subj "/CN=$Ip" -addext "subjectAltName=IP:$Ip" -addext 'basicConstraints=critical,CA:FALSE' -addext 'extendedKeyUsage=serverAuth' -addext 'keyUsage=critical,digitalSignature,keyEncipherment' -out "$state\server.crt" -keyout "$state\server.key" 2> "$state\cert.log"
if($LASTEXITCODE){throw '证书生成失败'}
& $OpenSSL x509 -in "$state\server.crt" -noout -fingerprint -sha256 -dates
if($LASTEXITCODE){throw '证书检查失败'}
foreach($role in 'admin','owner','member'){
  $name="lan-$role"
  $pass=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(21))
  $cipher=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($pass),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllBytes("$state\$name.bin",$cipher)
  @{username=$name;role=$role;password=$pass;taskId=$Task}|ConvertTo-Json -Compress | node "$state\code\tools\development\intranet\provision.mjs" "$state\config.json"
  if($LASTEXITCODE){throw '初始化失败'}
}
Copy-Item "$state\server.crt" "$state\Buildr-$Ip.crt"
Write-Output "Installed $state"

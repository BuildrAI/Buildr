param([int]$ApplicationId)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$process = Get-Process -Id $ApplicationId
if ($process.ProcessName -ne 'Buildr' -or !$process.CloseMainWindow()) { throw 'Window close request failed' }
$desktop = [System.Windows.Automation.AutomationElement]::RootElement
$owner = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ApplicationId)
$button = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 250
  foreach ($window in $desktop.FindAll([System.Windows.Automation.TreeScope]::Children, $owner)) {
    if ($window.Current.ClassName -ne '#32770') { continue }
    foreach ($b in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $button)) {
      if ($b.Current.Name -eq '退出') {
        $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        if (!$process.WaitForExit(15000)) { throw 'Window still running' }
        Write-Output 'Confirmed exit and process termination'
        exit 0
      }
    }
  }
}
throw 'No confirmation button for Buildr'

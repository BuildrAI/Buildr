param([int]$ApplicationId)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class BuildrWindows {
  delegate bool Visit(IntPtr handle, IntPtr state);
  [DllImport("user32")] static extern bool EnumWindows(Visit visit,IntPtr state);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent,Visit visit,IntPtr state);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int max);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder title,int max);
  [DllImport("user32")] static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  static string Class(IntPtr h) { var b=new StringBuilder(100); GetClassName(h,b,100); return b.ToString(); }
  static string Title(IntPtr h) { var b=new StringBuilder(100); GetWindowText(h,b,100); return b.ToString(); }
  public static bool Confirm(int app,bool report) {
    bool clicked=false;
    EnumWindows((w,state)=>{
      int id; GetWindowThreadProcessId(w,out id);
      if(id!=app || !IsWindowVisible(w)) return true;
      if(report) Console.WriteLine("Buildr window: " + Class(w));
      if(Class(w)!="#32770") return true;
      EnumChildWindows(w,(c,s)=>{
        if(Class(c)!="Button" || !IsWindowVisible(c)) return true;
        string name=Title(c).Replace("&","");
        if(report) Console.WriteLine("Dialog button: " + name);
        if(name=="退出") clicked=PostMessage(c,0xf5,IntPtr.Zero,IntPtr.Zero);
        return !clicked;
      },IntPtr.Zero);
      return !clicked;
    },IntPtr.Zero);
    return clicked;
  }
}
'@
$process = Get-Process -Id $ApplicationId
if ($process.ProcessName -ne 'Buildr' -or !$process.CloseMainWindow()) { throw 'Window close request failed' }
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 250
  if ([BuildrWindows]::Confirm($ApplicationId, $i -eq 3 -or $i -eq 29)) {
    if (!$process.WaitForExit(15000)) { throw 'Window still running' }
    Write-Output 'Confirmed exit and process termination'
    exit 0
  }
}
throw 'No confirmation button for Buildr'

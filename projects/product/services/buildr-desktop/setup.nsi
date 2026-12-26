Unicode true
RequestExecutionLevel user
!include LogicLib.nsh
!include x64.nsh
!include FileFunc.nsh
!include WordFunc.nsh
!define ROOT "$LOCALAPPDATA\Programs\Buildr"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BuildrDesktop"
!define INSTANCE "$LOCALAPPDATA\Buildr Candidate\instance.json"
Name "Buildr ${VERSION}"
OutFile "${OUTPUT}"
Icon "${BUNDLE}/resources/product/resources/installation/launcher/Buildr.ico"
SetCompressor zlib
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName Buildr
VIAddVersionKey FileDescription "Buildr Setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Buildr contributors"
LoadLanguageFile "${NSISDIR}/Contrib/Language files/SimpChinese.nlf"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
AutoCloseWindow true
Var HadInstall
Var Stage
Var Backup
Var Update
!macro Lock
  SetShellVarContext current
  SetRegView 64
  System::Call 'kernel32::CreateMutexW(p 0,i 0,w "Local\BuildrDesktopSetup") p.r0 ?e'
  Pop $1
  ${If} $0 == 0
  ${OrIf} $1 == 183
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend
Function .onInit
  !insertmacro Lock
  ${IfNot} ${RunningX64}
    SetErrorLevel 3
    Abort
  ${EndIf}
  StrCpy $INSTDIR "${ROOT}"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${IfNot} ${Errors}
    StrCpy $Update 1
  ${EndIf}
FunctionEnd
Section
  StrCpy $INSTDIR "${ROOT}"
  StrCpy $Backup "$INSTDIR.previous"
  IfFileExists "${INSTANCE}" busy
  IfFileExists "$Backup\*.*" conflict
  ReadRegStr $2 HKCU "${KEY}" InstallLocation
  ClearErrors
  ReadRegStr $3 HKCU "${KEY}" DisplayVersion
  IfFileExists "$INSTDIR\*.*" existing
  StrCmp $Update 1 conflict stage
existing:
  StrCpy $HadInstall 1
  StrCmp $2 $INSTDIR 0 conflict
  StrCmp $3 "" conflict
  IfFileExists "$INSTDIR\Buildr.exe" 0 conflict
  IfFileExists "$INSTDIR\resources\product\installation-origin.json" 0 conflict
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  IntOp $0 $0 & 0x400
  IntCmp $0 0 0 conflict conflict
  ${VersionCompare} "${VERSION}" "$3" $0
  StrCmp $0 2 conflict
  ${If} $Update == 1
    StrCmp $0 1 0 conflict
  ${EndIf}
stage:
  CreateDirectory "$LOCALAPPDATA\Programs"
  ClearErrors
  GetTempFileName $Stage "$LOCALAPPDATA\Programs"
  IfErrors conflict
  Delete "$Stage"
  CreateDirectory "$Stage"
  IfErrors conflict
  SetOutPath "$Stage"
  File /r "${BUNDLE}/*"
  WriteUninstaller "$Stage\Uninstall.exe"
  IfErrors failed
  SetOutPath "$LOCALAPPDATA\Programs"
  IfFileExists "${INSTANCE}" failed
  IfFileExists "$INSTDIR\*.*" 0 install
  StrCmp $HadInstall 1 0 failed
  StrCpy $4 40
retry:
  IfFileExists "${INSTANCE}" failed
  ClearErrors
  Rename "$INSTDIR" "$Backup"
  IfErrors 0 install
  Sleep 250
  IntOp $4 $4 - 1
  IntCmp $4 0 failed failed retry
install:
  ClearErrors
  Rename "$Stage" "$INSTDIR"
  IfErrors rollback
  WriteRegStr HKCU "${KEY}" DisplayName "Buildr"
  WriteRegStr HKCU "${KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${KEY}" InstallLocation "$INSTDIR"
  WriteRegStr HKCU "${KEY}" DisplayIcon "$INSTDIR\resources\product\resources\installation\launcher\Buildr.ico"
  WriteRegStr HKCU "${KEY}" UninstallString '$\"$INSTDIR\Uninstall.exe$\"'
  SetOutPath "$INSTDIR"
  CreateShortcut "$SMPROGRAMS\Buildr.lnk" "$INSTDIR\Buildr.exe" "" "$INSTDIR\resources\product\resources\installation\launcher\Buildr.ico"
  ${If} $Update == 1
    ClearErrors
    Exec '"$INSTDIR\Buildr.exe"'
    IfErrors 0 done
    SetOutPath "$LOCALAPPDATA\Programs"
    Rename "$INSTDIR" "$Stage"
    IfErrors conflict
    WriteRegStr HKCU "${KEY}" DisplayVersion "$3"
    Goto rollback
  ${EndIf}
  IfSilent done
  Exec '"$INSTDIR\Buildr.exe"'
done:
  StrCmp $HadInstall 1 0 +2
  RMDir /r "$Backup"
  SetErrorLevel 0
  Goto end
rollback:
  StrCmp $HadInstall 1 0 failed
  Rename "$Backup" "$INSTDIR"
failed:
  SetOutPath "$LOCALAPPDATA"
  RMDir /r "$Stage"
  Goto conflict
busy:
  MessageBox MB_OK "请先在 Buildr 菜单选择“退出并准备更新”，再运行安装器。" /SD IDOK
  SetErrorLevel 4
  Abort
conflict:
  MessageBox MB_OK "无法安全安装，请检查版本、目录或运行中的 Buildr。" /SD IDOK
  SetErrorLevel 5
  Abort
end:
SectionEnd
Function un.onInit
  !insertmacro Lock
  ReadRegStr $0 HKCU "${KEY}" InstallLocation
  StrCmp $INSTDIR "${ROOT}" 0 refuse
  StrCmp $0 $INSTDIR 0 refuse
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  IntOp $0 $0 & 0x400
  IntCmp $0 0 0 refuse refuse
  IfFileExists "${INSTANCE}" refuse
  IfFileExists "$INSTDIR\resources\product\installation-origin.json" 0 refuse
  Return
refuse:
  MessageBox MB_OK "请检查安装目录，并先在 Buildr 菜单选择“退出并准备更新”。" /SD IDOK
  SetErrorLevel 4
  Abort
FunctionEnd
Section Uninstall
  SetOutPath "$LOCALAPPDATA"
  ClearErrors
  Delete "$INSTDIR\Buildr.exe"
  IfErrors blocked
  Delete "$SMPROGRAMS\Buildr.lnk"
  DeleteRegKey HKCU "${KEY}"
  RMDir /r "$INSTDIR"
  Goto end
blocked:
  SetErrorLevel 5
  Abort
end:
SectionEnd

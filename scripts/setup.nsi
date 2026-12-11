Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 8
AutoCloseWindow true
ShowInstDetails nevershow
ShowUninstDetails nevershow

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "x64.nsh"
!include "StrFunc.nsh"
${Using:StrFunc} StrRep
${Using:StrFunc} UnStrRep

!define PAYLOAD "..\dist\installer-input"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\noteplus"
!define WEBVIEW "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define APPICON "$LOCALAPPDATA\noteplus\app-icon.ico"

Name "note+"
Caption "note+ Setup"
BrandingText "note+  ${VERSION}"
OutFile "..\dist\noteplus-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\noteplus"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "note+"
VIAddVersionKey "FileDescription" "note+ Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "aaktt"

Var desktopBox
Var launchBox
Var createDesktop
Var launch

Page custom InstallOptions SaveOptions
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
    SetShellVarContext current
    ${IfNot} ${RunningX64}
        MessageBox MB_ICONSTOP|MB_OK "note+ requires 64-bit Windows." /SD IDOK
        Abort
    ${EndIf}
FunctionEnd

Function InstallOptions
    !insertmacro MUI_HEADER_TEXT "Install note+" "A local notebook for Windows"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
        Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 13u "Setup will install note+ for your Windows account in"
    Pop $0
    ${NSD_CreateLabel} 0 14u 100% 22u "$INSTDIR"
    Pop $0
    ${NSD_CreateLabel} 0 41u 100% 24u "You can open note+ from the Start menu. Your existing notes and settings will stay on this PC."
    Pop $0
    ${NSD_CreateCheckbox} 0 74u 100% 13u "Create a desktop shortcut"
    Pop $desktopBox
    ${If} ${FileExists} "$DESKTOP\note+.lnk"
        ${NSD_Check} $desktopBox
        EnableWindow $desktopBox 0
    ${EndIf}
    ${NSD_CreateCheckbox} 0 92u 100% 13u "Open note+ after installation"
    Pop $launchBox
    ${NSD_Check} $launchBox
    ${NSD_CreateLabel} 0 119u 100% 22u "If WebView2 is missing, setup will download it from Microsoft."
    Pop $0
    nsDialogs::Show
FunctionEnd

Function SaveOptions
    ${NSD_GetState} $desktopBox $createDesktop
    ${NSD_GetState} $launchBox $launch
FunctionEnd

; Match the single-instance mutex in src/main.rs. Closing normally flushes edits.
!macro CheckClosed
    retryClose:
    !ifdef __UNINSTALL__
        ${UnStrRep} $0 "$LOCALAPPDATA" "\" "_"
    !else
        ${StrRep} $0 "$LOCALAPPDATA" "\" "_"
    !endif
    System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\noteplus-notebook-$0") p.r1'
    ${If} $1 != 0
        System::Call 'kernel32::CloseHandle(p r1)'
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Close note+ so it can save your work, then click Retry." /SD IDCANCEL IDRETRY retryClose
        Abort
    ${EndIf}
!macroend

Function CheckWebView
    ; NSIS reads the 32-bit registry view used by Edge Update.
    ReadRegStr $0 HKLM "${WEBVIEW}" "pv"
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
        ReadRegStr $0 HKCU "${WEBVIEW}" "pv"
    ${EndIf}
    ClearErrors
FunctionEnd

Section "Install"
    !insertmacro CheckClosed
    Call CheckWebView
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
        InitPluginsDir
        File "/oname=$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" "${PAYLOAD}\MicrosoftEdgeWebview2Setup.exe"
        installRuntime:
        DetailPrint "Installing Microsoft WebView2..."
        ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install' $1
        Call CheckWebView
        ${If} $0 == ""
        ${OrIf} $0 == "0.0.0.0"
            MessageBox MB_RETRYCANCEL|MB_ICONSTOP "WebView2 could not be installed. Check your internet connection and retry." /SD IDCANCEL IDRETRY installRuntime
            Abort
        ${EndIf}
    ${EndIf}

    ; Seed only the transparent icon. Never replace the user's selected icon.
    SetOutPath "$LOCALAPPDATA\noteplus"
    SetOverwrite off
    File /oname=app-icon.ico "..\ui\build\icon.ico"
    SetOverwrite on

    SetOutPath "$INSTDIR"
    File "${PAYLOAD}\noteplus.exe"
    !ifdef WITH_LOADER
        File "${PAYLOAD}\WebView2Loader.dll"
    !endif
    File "${PAYLOAD}\Inter-OFL.txt"
    File "${PAYLOAD}\Third-party notices.txt"
    WriteUninstaller "$INSTDIR\Uninstall.exe"

    WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "note+"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${UNINSTALL}" "Publisher" "aaktt"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "${APPICON}"
    WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
    ${IfNot} ${FileExists} "$SMPROGRAMS\note+.lnk"
        CreateShortcut "$SMPROGRAMS\note+.lnk" "$INSTDIR\noteplus.exe" "" "${APPICON}" 0
        WriteRegDWORD HKCU "${UNINSTALL}" "StartShortcut" 1
    ${EndIf}
    ${If} $createDesktop == ${BST_CHECKED}
    ${AndIfNot} ${FileExists} "$DESKTOP\note+.lnk"
        CreateShortcut "$DESKTOP\note+.lnk" "$INSTDIR\noteplus.exe" "" "${APPICON}" 0
        WriteRegDWORD HKCU "${UNINSTALL}" "DesktopShortcut" 1
    ${EndIf}
SectionEnd

Function .onInstSuccess
    ${If} $launch == ${BST_CHECKED}
        Exec '"$INSTDIR\noteplus.exe"'
    ${EndIf}
FunctionEnd

Section "Uninstall"
    SetShellVarContext current
    !insertmacro CheckClosed
    ReadRegDWORD $0 HKCU "${UNINSTALL}" "StartShortcut"
    ${If} $0 == 1
        Delete "$SMPROGRAMS\note+.lnk"
    ${EndIf}
    ReadRegDWORD $0 HKCU "${UNINSTALL}" "DesktopShortcut"
    ${If} $0 == 1
        Delete "$DESKTOP\note+.lnk"
    ${EndIf}
    DeleteRegKey HKCU "${UNINSTALL}"
    Delete "$INSTDIR\noteplus.exe"
    Delete "$INSTDIR\WebView2Loader.dll"
    Delete "$INSTDIR\Inter-OFL.txt"
    Delete "$INSTDIR\Third-party notices.txt"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
SectionEnd

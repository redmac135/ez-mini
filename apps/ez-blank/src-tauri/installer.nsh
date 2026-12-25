; Blank's own part of Tauri's installer. ez mini's apps share one folder, %LOCALAPPDATA%\ez-mini,
; with Blank in `blank` inside it. v0.2.23 went to %LOCALAPPDATA%\Blank, the usual place of a Tauri
; app, so an update from it moves the program. Notes are elsewhere (docs/blank-native.md) and stay.

!define EZ_MINI "$LOCALAPPDATA\ez-mini"
!define FIRST_HOME "$LOCALAPPDATA\Blank"
!define PROGRAM "ez-blank-native.exe"

; Before the first page, so the page that asks for a folder already shows this one.
!define MUI_CUSTOMFUNCTION_GUIINIT UseEzMiniFolder

; A folder the person chose themselves is left alone.
Function UseEzMiniFolder
  ${If} $INSTDIR == "${FIRST_HOME}"
    StrCpy $INSTDIR "${EZ_MINI}\blank"
  ${EndIf}
FunctionEnd

; Replaces a shortcut to v0.2.23's program with one to this one.
!macro MoveShortcut shortcut
  ${If} ${FileExists} "${shortcut}"
    !insertmacro IsShortcutTarget "${shortcut}" "${FIRST_HOME}\${PROGRAM}"
    Pop $R0
    ${If} $R0 = 1
      CreateShortcut "${shortcut}" "$INSTDIR\${PROGRAM}"
      !insertmacro SetLnkAppUserModelId "${shortcut}"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; A silent install shows no pages.
  Call UseEzMiniFolder
  SetOutPath $INSTDIR
  ${If} $INSTDIR != "${FIRST_HOME}"
  ${AndIf} ${FileExists} "${FIRST_HOME}\${PROGRAM}"
    !insertmacro CheckIfAppIsRunning "${FIRST_HOME}\${PROGRAM}" "${PRODUCTNAME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $INSTDIR != "${FIRST_HOME}"
    !insertmacro MoveShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
    !insertmacro MoveShortcut "$QUICKLAUNCH\User Pinned\TaskBar\${PRODUCTNAME}.lnk"
    !insertmacro MoveShortcut "$QUICKLAUNCH\User Pinned\StartMenu\${PRODUCTNAME}.lnk"
    Delete "${FIRST_HOME}\${PROGRAM}"
    Delete "${FIRST_HOME}\uninstall.exe"
    ; Only when nothing else is in it.
    RMDir "${FIRST_HOME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; The last ez mini app takes the folder with it.
  RMDir "${EZ_MINI}"
!macroend

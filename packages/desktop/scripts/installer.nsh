!ifndef BUILD_UNINSTALLER
  !include "nsDialogs.nsh"
  !include "LogicLib.nsh"
  !include "WinMessages.nsh"

  !macro customPageAfterChangeDir
    Var /GLOBAL GuildlyVoicePage
    Var /GLOBAL GuildlyVoiceIntroLabel
    Var /GLOBAL GuildlyRadioVad
    Var /GLOBAL GuildlyRadioVadDesc
    Var /GLOBAL GuildlyRadioPtt
    Var /GLOBAL GuildlyRadioPttDesc
    Var /GLOBAL GuildlyVoiceInputMode
    Var /GLOBAL GuildlyVoiceModeExplicit

    PageEx custom
      PageCallbacks GuildlyVoiceModePageCreate GuildlyVoiceModePageLeave
      Caption " "
    PageExEnd

    Function GuildlyVoiceModePageCreate
      ${If} ${isUpdated}
        Abort
      ${EndIf}

      !insertmacro MUI_HEADER_TEXT "Voice Input Mode" "Choose how your microphone activates in Guildly voice channels."

      nsDialogs::Create 1018
      Pop $GuildlyVoicePage
      ${If} $GuildlyVoicePage == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0u 0u 300u 22u "Select your default voice input mode. You can change this anytime in Guildly Settings > Hotkeys."
      Pop $GuildlyVoiceIntroLabel

      ${NSD_CreateRadioButton} 10u 28u 280u 12u "Voice Activity (Recommended)"
      Pop $GuildlyRadioVad
      ${NSD_AddStyle} $GuildlyRadioVad ${WS_GROUP}

      ${NSD_CreateLabel} 22u 42u 268u 22u "Automatically transmits when you speak unless muted. Ideal for hands-free voice chat."
      Pop $GuildlyRadioVadDesc

      ${NSD_CreateRadioButton} 10u 70u 280u 12u "Push-to-Talk"
      Pop $GuildlyRadioPtt

      ${NSD_CreateLabel} 22u 84u 268u 24u "Microphone stays muted until you hold your Push-to-Talk hotkey (default: Ctrl+Shift+Space)."
      Pop $GuildlyRadioPttDesc

      ${If} $GuildlyVoiceInputMode == "push-to-talk"
        ${NSD_Check} $GuildlyRadioPtt
      ${Else}
        ${NSD_Check} $GuildlyRadioVad
      ${EndIf}

      nsDialogs::Show
    FunctionEnd

    Function GuildlyVoiceModePageLeave
      ${NSD_GetState} $GuildlyRadioPtt $0
      ${If} $0 == ${BST_CHECKED}
        StrCpy $GuildlyVoiceInputMode "push-to-talk"
      ${Else}
        StrCpy $GuildlyVoiceInputMode "voice-activity"
      ${EndIf}
      StrCpy $GuildlyVoiceModeExplicit "1"
    FunctionEnd
  !macroend

  !macro customInit
    StrCpy $GuildlyVoiceInputMode "voice-activity"
    StrCpy $GuildlyVoiceModeExplicit "0"
  !macroend

  !macro GuildlyWriteInstallerPrefs FILE_PATH MODE EXPLICIT_BOOL STAMP
    ClearErrors
    FileOpen $R9 "${FILE_PATH}" w
    ${IfNot} ${Errors}
      FileWrite $R9 '{$\r$\n  "inputMode": "${MODE}",$\r$\n  "explicit": ${EXPLICIT_BOOL},$\r$\n  "installStamp": "${STAMP}"$\r$\n}$\r$\n'
      FileClose $R9
    ${EndIf}
  !macroend

  !macro customInstall
    ${If} $GuildlyVoiceInputMode != "push-to-talk"
      StrCpy $GuildlyVoiceInputMode "voice-activity"
    ${EndIf}

    ${If} $GuildlyVoiceModeExplicit == "1"
      StrCpy $R7 "true"
    ${Else}
      StrCpy $R7 "false"
    ${EndIf}

    System::Call 'kernel32::GetSystemTimeAsFileTime(*l.r8)'

    ; Write install-directory seed (covers per-machine installs for every user profile)
    CreateDirectory "$INSTDIR\resources"
    !insertmacro GuildlyWriteInstallerPrefs "$INSTDIR\resources\installer-preferences.json" "$GuildlyVoiceInputMode" "$R7" "$8"

    ; Write per-user AppData seed and initialize desktop-config.json on fresh installs
    SetShellVarContext current
    CreateDirectory "$APPDATA\${PRODUCT_FILENAME}"
    !insertmacro GuildlyWriteInstallerPrefs "$APPDATA\${PRODUCT_FILENAME}\installer-preferences.json" "$GuildlyVoiceInputMode" "$R7" "$8"

    ${IfNot} ${FileExists} "$APPDATA\${PRODUCT_FILENAME}\desktop-config.json"
      ClearErrors
      FileOpen $R9 "$APPDATA\${PRODUCT_FILENAME}\desktop-config.json" w
      ${IfNot} ${Errors}
        FileWrite $R9 '{$\r$\n  "shortcuts": {$\r$\n    "inputMode": "$GuildlyVoiceInputMode"$\r$\n  },$\r$\n  "appliedInstallStamp": "$8"$\r$\n}$\r$\n'
        FileClose $R9
      ${EndIf}
    ${EndIf}

    ; Restore shell context if installing for all users
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  !macroend
!endif

!ifdef BUILD_UNINSTALLER
  !macro customUnInstall
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.guildly.desktop"
  !macroend
!endif

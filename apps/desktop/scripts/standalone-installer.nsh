; Use the standard one-click interface with the shared directory upgrade transaction.
!ifndef BUILD_UNINSTALLER
  !define DSH_INSTALLER_LOG_DIR "$LOCALAPPDATA\${DSH_UPDATER_CACHE_NAME}\installer-logs"
  !macro customInstallerDirectoryFailed
    CreateDirectory "$dshDirectoryLogDirectory"
    CopyFiles /SILENT "$PLUGINSDIR\directory-operations.log" "$dshDirectoryLogDirectory"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Could not replace the application directory. Windows error $dshDirectoryError." /SD IDOK
  !macroend
  !include "${__FILEDIR__}\installer-directories.nsh"
!endif

!macro customInstall
  !insertmacro dshFinishDirectories
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"
!macroend

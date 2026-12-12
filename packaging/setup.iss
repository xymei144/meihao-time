#ifndef MyAppVersion
  #define MyAppVersion "0.4.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\release\publish-win-x64"
#endif
#ifndef OutputDir
  #define OutputDir "..\release"
#endif

[Setup]
AppId={{9A3E4C2D-5B6A-4F81-9E12-7D8E5F4A1C01}
AppName=莓好时光
AppVersion={#MyAppVersion}
AppVerName=莓好时光 {#MyAppVersion}
AppPublisher=MeiHaoTime
DefaultDirName={autopf}\MeiHaoTime
DefaultGroupName=莓好时光
AllowNoIcons=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir={#OutputDir}
OutputBaseFilename=MeiHaoTime-v{#MyAppVersion}-win-x64-setup
SetupIconFile=..\src\MeiHaoTime\app.ico
UninstallDisplayIcon={app}\MeiHaoTime.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: ".portable,data\*,data,*.pdb"

[Icons]
Name: "{group}\莓好时光"; Filename: "{app}\MeiHaoTime.exe"
Name: "{group}\{cm:UninstallProgram,莓好时光}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\莓好时光"; Filename: "{app}\MeiHaoTime.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\MeiHaoTime.exe"; Description: "{cm:LaunchProgram,莓好时光}"; Flags: nowait postinstall skipifsilent

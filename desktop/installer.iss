; Installateur Windows du Détecteur d'accords (Inno Setup 6)
#define AppName "Détecteur d'accords"
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{6C3F1E2A-8D4B-4F7E-9A51-3B2D7C9E0F14}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=Josca
DefaultDirName={localappdata}\Programs\DetecteurAccords
DefaultGroupName={#AppName}
PrivilegesRequired=lowest
OutputDir=..\dist-installer
OutputBaseFilename=DetecteurAccords-Setup
Compression=lzma2/ultra64
SolidCompression=yes
DiskSpanning=no
WizardStyle=modern
UninstallDisplayName={#AppName}

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "desktopicon"; Description: "Créer un raccourci sur le bureau"; GroupDescription: "Raccourcis :"

[Files]
Source: "..\dist\DetecteurAccords\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\DetecteurAccords.exe"
Name: "{group}\Désinstaller {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\DetecteurAccords.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\DetecteurAccords.exe"; Description: "Lancer {#AppName}"; Flags: nowait postinstall skipifsilent

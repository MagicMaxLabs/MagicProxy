; Public Windows release. Build with dev/scripts/release.py.
#define AppName "MagicProxy"
; CI passes the tag: ISCC /DAppVersion=1.2.3 . The default is only for local builds.
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef AppIdentity
  #define AppIdentity "{{8B3F3573-6742-45CA-B2C1-0B908AC616D8}"
#endif
#ifndef RegistryRoot
  #define RegistryRoot "Software"
#endif
#define CoreFile "magicproxy-core.exe"
#ifndef CoreSHA
  #error Expected verified MagicCore SHA-256
#endif
#define HostName "com.magicproxy.host"

[Setup]
; A real GUID. The previous value contained "MAGICPROXY01", which is not valid hex
; and therefore not a GUID at all — that would have broken upgrade/uninstall matching.
; Never change this again once released: Inno matches upgrades on AppId.
AppId={#AppIdentity}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=MagicMax Labs
AppPublisherURL=https://github.com/MagicMaxLabs/MagicProxy
AppSupportURL=https://github.com/MagicMaxLabs/MagicProxy/issues
DefaultDirName={localappdata}\{#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
OutputDir=..\..\dev\builds\installer
OutputBaseFilename=MagicProxy-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableDirPage=yes
UninstallDisplayName={#AppName}
; Never close browser or network processes automatically.
CloseApplications=no
CloseApplicationsFilter=*.exe
RestartApplications=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[Files]
Source: "..\bin\magicproxy-host.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\bin\{#CoreFile}";        DestDir: "{app}"; Flags: ignoreversion
Source: "com.magicproxy.host.json";          DestDir: "{app}"; Flags: ignoreversion
; ExtractTemporaryFile matches by basename. Keep the product license first.
Source: "..\..\LICENSE";                          DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion
Source: "..\MagicCore\*"; DestDir: "{app}\MagicCore"; Flags: ignoreversion recursesubdirs createallsubdirs

[Registry]
; Register the native-messaging host for every Chromium browser (HKCU, per-user).
; The default value must point at the manifest; its "path" is relative to it.
Root: HKCU; Subkey: "{#RegistryRoot}\BraveSoftware\Brave-Browser\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueName: ""; ValueData: "{app}\{#HostName}.json"
Root: HKCU; Subkey: "{#RegistryRoot}\Google\Chrome\NativeMessagingHosts\{#HostName}";                ValueType: string; ValueName: ""; ValueData: "{app}\{#HostName}.json"
Root: HKCU; Subkey: "{#RegistryRoot}\Microsoft\Edge\NativeMessagingHosts\{#HostName}";               ValueType: string; ValueName: ""; ValueData: "{app}\{#HostName}.json"
Root: HKCU; Subkey: "{#RegistryRoot}\Chromium\NativeMessagingHosts\{#HostName}";                     ValueType: string; ValueName: ""; ValueData: "{app}\{#HostName}.json"
Root: HKCU; Subkey: "{#RegistryRoot}\Vivaldi\NativeMessagingHosts\{#HostName}";                      ValueType: string; ValueName: ""; ValueData: "{app}\{#HostName}.json"

[Tasks]
; Visible, user-checkable, and skipped in silent mode. Writing anything that
; nudges the browser MUST be something the user can see and decline — a silent
; version of this is the pattern adware uses, and reviewers read it that way.
Name: "openextension"; Description: "{cm:OpenExtensionPage}"; Flags: checkedonce

[Run]
; Hands the user from "installed" to the extension. Without this the wizard just
; ends and nothing tells them the browser half still has to be added.
; The release page contains the extension ZIP and setup instructions for this exact host.
Filename: "https://github.com/MagicMaxLabs/MagicProxy/releases/tag/v{#AppVersion}"; \
  Description: "{cm:OpenExtensionPage}"; \
  Flags: nowait postinstall shellexec skipifsilent; Tasks: openextension

[CustomMessages]
en.Busy=Disable MagicProxy in all browser profiles, then retry. Do not remove the extension.
ru.Busy=Отключи MagicProxy во всех профилях браузера и повтори установку. Удалять расширение не нужно.
en.RegistrationConflict=Another MagicProxy installation owns a browser registration. Replace it? For silent installation, use /ReplaceRegistration=1 only intentionally.
ru.RegistrationConflict=Другая установка MagicProxy владеет регистрацией браузера. Заменить её? Для тихой установки используйте /ReplaceRegistration=1 только намеренно.
en.OpenExtensionPage=Open GitHub to download the MagicProxy extension
ru.OpenExtensionPage=Открыть GitHub для скачивания расширения MagicProxy
en.FinishedLabelText=Setup is done. One step remains: add the MagicProxy extension to your browser.
ru.FinishedLabelText=Установка завершена. Остался один шаг: добавить расширение MagicProxy в браузер.

[Messages]
en.FinishedLabel=Setup is done. One step remains: add the MagicProxy extension to your browser.
ru.FinishedLabel=Установка завершена. Остался один шаг: добавить расширение MagicProxy в браузер.

[Code]
function OpenExisting(Path: String; Access, Share, Security, Disposition, Flags, Template: LongWord): THandle;
  external 'CreateFileW@kernel32.dll stdcall';
function CloseExisting(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

function CanReplace(const Path: String): Boolean;
var
  Handle: THandle;
begin
  Result := True;
  if not FileExists(Path) then Exit;
  { Request write access without writing, truncating or creating files. }
  Handle := OpenExisting(Path, $40000000, 0, 0, 3, 0, 0);
  Result := Handle <> THandle(-1);
  if Result then CloseExisting(Handle);
end;

procedure ExtractForTest(const Folder, Name: String);
begin
  ExtractTemporaryFile(Name);
  if not FileCopy(ExpandConstant('{tmp}\') + Name, Folder + '\' + Name, True) then
    RaiseException('Cannot copy test file');
end;

function InitializeSetup(): Boolean;
var
  Folder: String;
begin
  Result := False;
  Folder := ExpandConstant('{param:ExtractForQA|}');
  if Folder <> '' then begin
    if not CreateDir(Folder) then RaiseException('Choose a fresh extraction folder');
    ExtractForTest(Folder, 'magicproxy-host.exe');
    ExtractForTest(Folder, '{#CoreFile}');
    ExtractForTest(Folder, '{#HostName}.json');
    ExtractForTest(Folder, 'THIRD-PARTY-NOTICES.txt');
    ExtractForTest(Folder, 'sbom.cdx.json');
    ExtractForTest(Folder, 'LICENSE.txt');
    Exit;
  end;
  Result := True;
end;

function BrowserKey(Index: Integer): String;
begin
  case Index of
    0: Result := 'BraveSoftware\Brave-Browser';
    1: Result := 'Google\Chrome';
    2: Result := 'Microsoft\Edge';
    3: Result := 'Chromium';
    4: Result := 'Vivaldi';
  end;
  Result := '{#RegistryRoot}\' + Result + '\NativeMessagingHosts\{#HostName}';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Index: Integer;
  Existing, Target: String;
begin
  Result := '';
  if not CanReplace(ExpandConstant('{app}\magicproxy-host.exe')) or
     not CanReplace(ExpandConstant('{app}\{#CoreFile}')) then begin
    Result := CustomMessage('Busy');
    Exit;
  end;
  ExtractTemporaryFile('{#CoreFile}');
  if CompareText(GetSHA256OfFile(ExpandConstant('{tmp}\{#CoreFile}')), '{#CoreSHA}') <> 0 then begin
    Result := 'MagicCore SHA-256 mismatch';
    Exit;
  end;
  Target := ExpandConstant('{app}\{#HostName}.json');
  for Index := 0 to 4 do begin
    if RegQueryStringValue(HKCU, BrowserKey(Index), '', Existing) and
       (Existing <> '') and (CompareText(Existing, Target) <> 0) then begin
      if ExpandConstant('{param:ReplaceRegistration|0}') <> '1' then begin
        if WizardSilent then begin
          Result := ExpandConstant('{cm:RegistrationConflict}') + ' ' + Existing;
          Exit;
        end;
        if MsgBox(ExpandConstant('{cm:RegistrationConflict}') + #13#10 + Existing,
                  mbConfirmation, MB_YESNO or MB_DEFBUTTON2) <> IDYES then begin
          Result := ExpandConstant('{cm:RegistrationConflict}');
          Exit;
        end;
      end;
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Index: Integer;
  Existing, Target: String;
begin
  if CurUninstallStep = usUninstall then begin
    Target := ExpandConstant('{app}\{#HostName}.json');
    for Index := 0 to 4 do begin
      if RegQueryStringValue(HKCU, BrowserKey(Index), '', Existing) and
         (CompareText(Existing, Target) = 0) then begin
        RegDeleteValue(HKCU, BrowserKey(Index), '');
        RegDeleteKeyIfEmpty(HKCU, BrowserKey(Index));
      end;
    end;
  end;
  { Hosts remove their own credentials. Shared TEMP is never wiped by uninstall. }
end;

[UninstallDelete]
; The generated core config holds the server address and credentials in clear
; text in per-host temporary directories. The host owns their cleanup; never
; remove shared temporary directories belonging to other live installations.
Type: files;          Name: "{app}\sing-box.exe.bak"
Type: dirifempty;     Name: "{app}\third-party\sing-box"
Type: dirifempty;     Name: "{app}\third-party"
Type: dirifempty;     Name: "{app}"

; Inno Setup script for MagicProxy — bundles the native host + sing-box and
; registers the native-messaging host per user (no admin required).
;
; Build:  iscc app\installer\magicproxy.iss   (expects app\bin\*.exe present)
; Produces: dev\builds\installer\MagicProxy-Setup.exe
;
; Silent install:  MagicProxy-Setup.exe /VERYSILENT /SUPPRESSMSGBOXES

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
#ifndef CoreFile
  #define CoreFile "sing-box.exe"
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
OutputBaseFilename=MagicProxy-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableDirPage=yes
UninstallDisplayName={#AppName}
; Upgrading over a running host: let Inno close it, but do NOT restart it. A native
; messaging host relaunched standalone has no stdin to reach EOF on, so it never
; exits and re-locks the exe for the next upgrade.
CloseApplications=yes
CloseApplicationsFilter=*.exe
RestartApplications=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[Files]
Source: "..\bin\magicproxy-host.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\bin\{#CoreFile}";        DestDir: "{app}"; Flags: ignoreversion
Source: "com.magicproxy.host.json";          DestDir: "{app}"; Flags: ignoreversion
; GPLv3 obligations for the bundled sing-box binary: the licence text and the
; pointer to the corresponding source must travel with the binary we convey.
Source: "..\third-party\sing-box\LICENSE";     DestDir: "{app}\third-party\sing-box"; Flags: ignoreversion
Source: "..\third-party\sing-box\GPL-3.0.txt"; DestDir: "{app}\third-party\sing-box"; Flags: ignoreversion
Source: "..\third-party\sing-box\README.md";   DestDir: "{app}\third-party\sing-box"; Flags: ignoreversion
Source: "..\third-party\sing-box\VERSION";     DestDir: "{app}\third-party\sing-box"; Flags: ignoreversion
Source: "..\third-party\sing-box\DISTRIBUTION-STATUS"; DestDir: "{app}\third-party\sing-box"; Flags: ignoreversion
Source: "..\..\LICENSE";                          DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion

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
; Points straight at the Web Store listing, published 11 Aug 2026. The listing is
; unlisted, so store search will not find it — the link is the only way in, which is
; exactly what this task hands the user.
Filename: "https://chromewebstore.google.com/detail/gpkpglcfdlodjbabgjackonmfpemaomg"; \
  Description: "{cm:OpenExtensionPage}"; \
  Flags: nowait postinstall shellexec skipifsilent; Tasks: openextension

[CustomMessages]
en.RegistrationConflict=Another MagicProxy installation owns a browser registration. Replace it? For silent installation, use /ReplaceRegistration=1 only intentionally.
ru.RegistrationConflict=Другая установка MagicProxy владеет регистрацией браузера. Заменить её? Для тихой установки используйте /ReplaceRegistration=1 только намеренно.
en.OpenExtensionPage=Open the page to add the MagicProxy extension
ru.OpenExtensionPage=Открыть страницу, чтобы добавить расширение MagicProxy
en.FinishedLabelText=Setup is done. One step remains: add the MagicProxy extension to your browser.
ru.FinishedLabelText=Установка завершена. Остался один шаг: добавить расширение MagicProxy в браузер.

[Messages]
en.FinishedLabel=Setup is done. One step remains: add the MagicProxy extension to your browser.
ru.FinishedLabel=Установка завершена. Остался один шаг: добавить расширение MagicProxy в браузер.

[Code]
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
; The generated sing-box config holds the server address and credentials in clear
; text in per-host temporary directories. The host owns their cleanup; never
; remove shared temporary directories belonging to other live installations.
Type: files;          Name: "{app}\sing-box.exe.bak"
Type: dirifempty;     Name: "{app}\third-party\sing-box"
Type: dirifempty;     Name: "{app}\third-party"
Type: dirifempty;     Name: "{app}"

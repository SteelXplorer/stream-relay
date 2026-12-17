; Wird von scripts/build-release.mjs übersetzt: ISCC /DAppVersion=... installer\StreamRelay.iss
[Setup]
AppId={{6E0C6B0B-2B1B-4D0E-9C39-7B1F4E5A21D4}
AppName=Stream Relay
AppVersion={#AppVersion}
AppPublisher=SteelXplorer
AppPublisherURL=https://www.twitch.tv/steelxplorer
AppCopyright=SteelXplorer
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\Stream Relay
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir=..\release
OutputBaseFilename=StreamRelay-Setup
SetupIconFile=app.ico
UninstallDisplayIcon={app}\app.ico
WizardStyle=modern dynamic
Compression=lzma2/max
SolidCompression=yes
CloseApplications=no

[Languages]
Name: "de"; MessagesFile: "compiler:Languages\German.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"

[InstallDelete]
Type: filesandordirs; Name: "{app}\src"
Type: filesandordirs; Name: "{app}\public"

[Files]
Source: "..\release\StreamRelay\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
Source: "app.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Stream Relay"; Filename: "{app}\start.bat"; WorkingDir: "{app}"; IconFilename: "{app}\app.ico"
Name: "{autodesktop}\Stream Relay"; Filename: "{app}\start.bat"; WorkingDir: "{app}"; IconFilename: "{app}\app.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\start.bat"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,Stream Relay}"; Flags: postinstall shellexec nowait skipifsilent
; Update aus dem Programm heraus: unsichtbar wieder starten
Filename: "{app}\runtime\node.exe"; Parameters: "scripts\launch.mjs --ohne-browser"; WorkingDir: "{app}"; Flags: runhidden nowait; Check: HasParam('/UPDATE')

[UninstallDelete]
Type: filesandordirs; Name: "{app}\bin"

[Code]
var
  Progress: TOutputProgressWizardPage;
  LastLine: String;

procedure InitializeWizard;
begin
  Progress := CreateOutputProgressPage('Hilfsprogramme laden', 'FFmpeg und MediaMTX werden direkt von den Herstellern geladen (rund 230 MB).');
end;

{ 0 = beendet oder lief nicht, 2 = es wird gerade gestreamt }
function StopApp: Integer;
var
  Code: Integer;
begin
  Result := 0;
  if FileExists(ExpandConstant('{app}\scripts\stop.mjs')) then
    if Exec(ExpandConstant('{app}\runtime\node.exe'), 'scripts\stop.mjs', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code) then
      Result := Code;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  case StopApp of
    0: ;
    2: Result := 'Stream Relay sendet gerade. Beende zuerst den Stream und starte den Installer dann erneut.';
  else
    Result := 'Stream Relay läuft noch. Klicke im Dashboard auf „Beenden“ und starte den Installer dann erneut.';
  end;
end;

procedure OnSetupLine(const S: String; const Error, FirstLine: Boolean);
var
  P, Pct: Integer;
begin
  if Trim(S) = '' then Exit;
  LastLine := Trim(S);
  P := Pos('.zip: ', LastLine);
  if P > 0 then begin
    Pct := StrToIntDef(Copy(LastLine, P + 6, Length(LastLine) - P - 6), 0);
    if Pos('mediamtx', LastLine) > 0 then
      Progress.SetText('MediaMTX wird geladen', IntToStr(Pct) + ' %')
    else
      Progress.SetText('FFmpeg wird geladen', IntToStr(Pct) + ' %');
    Progress.SetProgress(Pct, 100);
  end;
end;

procedure LoadTools;
var
  Code: Integer;
  Ok: Boolean;
begin
  Progress.SetText('Verbindung wird aufgebaut', '');
  Progress.SetProgress(0, 100);
  Progress.Show;
  try
    try
      Ok := ExecAndLogOutput(ExpandConstant('{app}\runtime\node.exe'), 'scripts\setup.mjs', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code, @OnSetupLine) and (Code = 0);
    except
      Ok := False;
    end;
  finally
    Progress.Hide;
  end;
  if not Ok then
    SuppressibleMsgBox('Die Hilfsprogramme konnten nicht geladen werden:' + #13#10 + LastLine + #13#10#13#10 +
      'Prüfe deine Internetverbindung. Stream Relay versucht es beim nächsten Start von selbst noch einmal.', mbError, MB_OK, IDOK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then LoadTools;
end;

function InitializeUninstall: Boolean;
begin
  Result := StopApp = 0;
  if not Result then
    SuppressibleMsgBox('Stream Relay läuft noch. Beende zuerst den Stream, klicke im Dashboard auf „Beenden“ und versuche es dann erneut.', mbError, MB_OK, IDOK);
end;

function HasParam(const Name: String): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), Name) = 0 then Result := True;
end;

{ Löscht nur Dateien, die Stream Relay selbst angelegt hat. Eigene Videos bleiben immer liegen. }
procedure DeletePersonalData;
var
  Dir: String;
begin
  Dir := GetEnv('STREAM_RELAY_DATA');
  if Dir = '' then Dir := GetEnv('USERPROFILE') + '\.stream-relay';
  DelTree(Dir + '\clips', True, True, True);
  DelTree(Dir + '\cache', True, True, True);
  DelTree(Dir + '\update', True, True, True);
  DeleteFile(Dir + '\twitch.json');
  DeleteFile(Dir + '\settings.json');
  DeleteFile(Dir + '\clips.json');
  DeleteFile(Dir + '\excluded.json');
  DeleteFile(Dir + '\mediamtx.yml');
  DeleteFile(Dir + '\stream-relay.log');
  DeleteFile(Dir + '\stream-relay.log.alt');
  RemoveDir(Dir + '\eigene-videos');
  RemoveDir(Dir);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    if HasParam('/DATENLOESCHEN') or (SuppressibleMsgBox('Sollen auch deine Twitch-Anmeldung, die Einstellungen und die geladenen Clips gelöscht werden?' + #13#10#13#10 +
      'Eigene Videos bleiben erhalten.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES) then
      DeletePersonalData;
end;

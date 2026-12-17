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
ShowLanguageDialog=auto
; Signieren nur, wenn build-release ein Zertifikat gefunden hat (siehe scripts/build-release.mjs)
#ifdef Sign
SignTool=sr
SignedUninstaller=yes
#endif

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "de"; MessagesFile: "compiler:Languages\German.isl"

[CustomMessages]
de.ToolsTitle=Hilfsprogramme laden
en.ToolsTitle=Downloading helper programs
de.ToolsText=FFmpeg und MediaMTX werden direkt von den Herstellern geladen (rund 230 MB).
en.ToolsText=FFmpeg and MediaMTX are downloaded directly from their makers (about 230 MB).
de.ToolsConnect=Verbindung wird aufgebaut
en.ToolsConnect=Connecting
de.ToolsLoading=%1 wird geladen
en.ToolsLoading=Downloading %1
de.ToolsFailed=Die Hilfsprogramme konnten nicht geladen werden:%n%1%n%nPrüfe deine Internetverbindung. Stream Relay versucht es beim nächsten Start von selbst noch einmal.
en.ToolsFailed=The helper programs could not be downloaded:%n%1%n%nCheck your internet connection. Stream Relay tries again by itself the next time it starts.
de.Sending=Stream Relay sendet gerade. Beende zuerst den Stream und starte den Installer dann erneut.
en.Sending=Stream Relay is streaming right now. End the stream first, then start the installer again.
de.Running=Stream Relay läuft noch. Klicke im Dashboard auf „Beenden“ und starte den Installer dann erneut.
en.Running=Stream Relay is still running. Click “Quit” in the dashboard, then start the installer again.
de.RunningUninstall=Stream Relay läuft noch. Beende zuerst den Stream, klicke im Dashboard auf „Beenden“ und versuche es dann erneut.
en.RunningUninstall=Stream Relay is still running. End the stream, click “Quit” in the dashboard and try again.
de.DeleteData=Sollen auch deine Twitch-Anmeldung, die Einstellungen und die geladenen Clips gelöscht werden?%n%nEigene Videos und Aufnahmen bleiben erhalten.
en.DeleteData=Do you also want to delete your Twitch sign-in, the settings and the downloaded clips?%n%nYour own videos and recordings are kept.

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"

[InstallDelete]
Type: filesandordirs; Name: "{app}\src"
Type: filesandordirs; Name: "{app}\public"

[Files]
Source: "..\release\StreamRelay\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
Source: "app.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Stream Relay"; Filename: "{app}\StreamRelay.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\Stream Relay"; Filename: "{app}\StreamRelay.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\StreamRelay.exe"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,Stream Relay}"; Flags: postinstall nowait skipifsilent
; Update aus dem Programm heraus: Fenster wieder öffnen
Filename: "{app}\StreamRelay.exe"; WorkingDir: "{app}"; Flags: nowait; Check: HasParam('/UPDATE')

[UninstallDelete]
Type: filesandordirs; Name: "{app}\bin"

[Code]
var
  Progress: TOutputProgressWizardPage;
  LastLine: String;

procedure InitializeWizard;
begin
  Progress := CreateOutputProgressPage(CustomMessage('ToolsTitle'), CustomMessage('ToolsText'));
end;

{ Das Programmfenster beendet sich mit dem Hintergrundprogramm. Hängt es, wird es nach 8 Sekunden geschlossen. }
procedure CloseWindow;
var
  Code: Integer;
begin
  if FileExists(ExpandConstant('{app}\StreamRelay.exe')) then
    Exec(ExpandConstant('{sysnative}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -NonInteractive -Command "$x=''' + ExpandConstant('{app}\StreamRelay.exe') + '''; $p=Get-Process StreamRelay -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $x }; if ($p) { $p | Wait-Process -Timeout 8 -ErrorAction SilentlyContinue; $p | Stop-Process -Force -ErrorAction SilentlyContinue }"',
      '', SW_HIDE, ewWaitUntilTerminated, Code);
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
  if Result = 0 then CloseWindow;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  case StopApp of
    0: ;
    2: Result := CustomMessage('Sending');
  else
    Result := CustomMessage('Running');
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
      Progress.SetText(FmtMessage(CustomMessage('ToolsLoading'), ['MediaMTX']), IntToStr(Pct) + ' %')
    else
      Progress.SetText(FmtMessage(CustomMessage('ToolsLoading'), ['FFmpeg']), IntToStr(Pct) + ' %');
    Progress.SetProgress(Pct, 100);
  end;
end;

procedure LoadTools;
var
  Code: Integer;
  Ok: Boolean;
begin
  Progress.SetText(CustomMessage('ToolsConnect'), '');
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
    SuppressibleMsgBox(FmtMessage(CustomMessage('ToolsFailed'), [LastLine]), mbError, MB_OK, IDOK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then LoadTools;
end;

function InitializeUninstall: Boolean;
begin
  Result := StopApp = 0;
  if not Result then
    SuppressibleMsgBox(CustomMessage('RunningUninstall'), mbError, MB_OK, IDOK);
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
  DelTree(Dir + '\pausenbild', True, True, True);
  DelTree(Dir + '\fenster', True, True, True);
  DeleteFile(Dir + '\berichte.json');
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
    if HasParam('/DATENLOESCHEN') or (SuppressibleMsgBox(CustomMessage('DeleteData'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES) then
      DeletePersonalData;
end;

import { execFile } from 'node:child_process';
import path from 'node:path';
import { MEDIAMTX } from './paths.mjs';
import { PORTS } from './config.mjs';
import { log } from './log.mjs';
import { t } from './i18n.mjs';

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const quote = (s) => `'${String(s).replaceAll("'", "''")}'`;
const encode = (s) => Buffer.from(s, 'utf16le').toString('base64');
const run = (script, timeout) => new Promise((ok, no) => {
  execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(`$ProgressPreference='SilentlyContinue';${script}`)], { windowsHide: true, timeout }, (e, out) => (e ? no(e) : ok(out)));
});

const PUBLIC = 4;
/** Wertet die Regeln aus. Blockregeln haben in Windows immer Vorrang. Regeln mit app 'node' gelten Stream Relay selbst (Handy-Infos). */
export function evaluate({ profile, enabled, rules }) {
  if (!enabled) return { ok: true, off: true, phone: true, publicNetwork: !!(profile & PUBLIC) };
  const allowed = (list, proto, port) => {
    const hits = (allow) => list.filter((r) => (r.action === 1) === allow && (r.protocol === proto || r.protocol === 256)
      && (!r.ports || r.ports === '*' || r.ports.split(',').includes(String(port))));
    return !hits(false).some((r) => r.profiles & profile) && (hits(true).reduce((a, r) => a | r.profiles, 0) & profile) === profile;
  };
  const mtx = rules.filter((r) => r.app !== 'node'), own = rules.filter((r) => r.app === 'node');
  const srt = allowed(mtx, 17, PORTS.srt), rtmp = allowed(mtx, 6, PORTS.rtmp);
  return { ok: srt && rtmp, srt, rtmp, phone: allowed(own, 6, PORTS.phone), publicNetwork: !!(profile & PUBLIC) };
}

/** Nur lesen, braucht keine Administratorrechte. */
export async function checkFirewall() {
  const out = await run(`$f=New-Object -ComObject HNetCfg.FwPolicy2;$p=$f.CurrentProfileTypes;$on=$false
foreach($x in 1,2,4){if(($p -band $x) -and $f.FirewallEnabled($x)){$on=$true}}
$r=@($f.Rules|Where-Object{$_.Enabled -and $_.Direction -eq 1 -and ($_.ApplicationName -eq ${quote(MEDIAMTX)} -or $_.ApplicationName -eq ${quote(process.execPath)})}|ForEach-Object{@{app=$(if($_.ApplicationName -eq ${quote(process.execPath)}){'node'}else{'mtx'});action=$_.Action;protocol=$_.Protocol;ports=[string]$_.LocalPorts;profiles=$_.Profiles}})
ConvertTo-Json -Compress -Depth 4 @{profile=$p;enabled=$on;rules=$r}`, 20000);
  return evaluate(JSON.parse(out));
}

/** Inhalt der Freigabe: MediaMTX für SRT und RTMP, Stream Relay selbst nur für die Handy-Infos. */
export function ruleScript() {
  return `$ErrorActionPreference='Stop';$exe=${quote(MEDIAMTX)}
$public=(New-Object -ComObject HNetCfg.FwPolicy2).CurrentProfileTypes -band ${PUBLIC}
$profiles=@('Domain','Private');if($public){$profiles+='Public'}
Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue|Get-NetFirewallRule|Where-Object{$_.Direction -eq 'Inbound' -and ($_.Action -eq 'Block' -or $_.Group -eq 'Stream Relay')}|Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'Stream Relay SRT' -Group 'Stream Relay' -Direction Inbound -Action Allow -Program $exe -Protocol UDP -LocalPort ${PORTS.srt} -Profile $profiles|Out-Null
New-NetFirewallRule -DisplayName 'Stream Relay RTMP' -Group 'Stream Relay' -Direction Inbound -Action Allow -Program $exe -Protocol TCP -LocalPort ${PORTS.rtmp} -Profile $profiles|Out-Null
$node=${quote(process.execPath)}
Get-NetFirewallApplicationFilter -Program $node -ErrorAction SilentlyContinue|Get-NetFirewallRule|Where-Object{$_.Direction -eq 'Inbound' -and ($_.Action -eq 'Block' -or $_.Group -eq 'Stream Relay')}|Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'Stream Relay Handy-Infos' -Group 'Stream Relay' -Direction Inbound -Action Allow -Program $node -Protocol TCP -LocalPort ${PORTS.phone} -Profile $profiles|Out-Null`;
}
/** Windows fragt dabei selbst nach Administratorrechten. */
export async function openFirewall() {
  try {
    await run(`$ErrorActionPreference='Stop';$p=Start-Process ${quote(POWERSHELL)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encode(ruleScript())}';exit $p.ExitCode`, 180000);
  } catch { throw new Error(t`Die Freigabe wurde nicht eingerichtet. Bitte die Windows-Abfrage mit „Ja“ bestätigen.`); }
  const state = await checkFirewall();
  if (!state.ok) throw new Error(t`Windows hat die Freigabe nicht übernommen. Eventuell ist eine andere Firewall aktiv.`);
  log('ok', t`Windows-Firewall: UDP ${PORTS.srt} und TCP ${PORTS.rtmp} für den Empfang freigegeben`);
  return state;
}

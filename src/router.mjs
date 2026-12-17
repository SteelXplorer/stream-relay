// Fragt den Router per UPnP (nur lesend), ob der Anschluss eine eigene IPv4-Adresse hat.
// Ohne sie (DS-Lite, CGNAT) kann keine Portfreigabe funktionieren.
import dgram from 'node:dgram';

const TARGETS = ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2'];

function discover(localIp, ms = 2500) {
  return new Promise((ok) => {
    const s = dgram.createSocket('udp4'), found = new Set();
    const end = () => { try { s.close(); } catch { /* schon zu */ } ok([...found]); };
    s.on('error', end);
    s.on('message', (m, from) => {
      const url = /^location:\s*(\S+)/im.exec(m.toString())?.[1];
      // Nur Adressen des antwortenden Geräts selbst aufrufen
      try { if (url && new URL(url).hostname === from.address) found.add(url); } catch { /* ungültig */ }
    });
    s.bind(0, localIp || undefined, () => { if (localIp) s.setMulticastInterface(localIp); for (const st of TARGETS) s.send(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`, 1900, '239.255.255.250'); });
    setTimeout(end, ms);
  });
}
async function soap(url, service, action) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${service}"/></s:Body></s:Envelope>`;
  const r = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${service}#${action}"` }, signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(String(r.status));
  return r.text();
}

/** 'ok' = eigene IPv4, 'shared' = DS-Lite oder CGNAT, 'unknown' = Router gibt keine Auskunft */
export function classify(connected, ip) {
  if (!connected) return 'unknown';
  if (!ip || ip === '0.0.0.0') return 'shared';
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128) ? 'shared' : 'ok';
}
export async function checkLine(localIp) {
  const locations = await discover(localIp);
  // FRITZ!Box direkt fragen, falls der Rundruf unbeantwortet bleibt
  if (localIp) locations.push(`http://${localIp.replace(/\d+$/, '1')}:49000/igddesc.xml`);
  for (const location of locations) {
    try {
      const xml = await (await fetch(location, { signal: AbortSignal.timeout(4000) })).text();
      for (const [, block] of xml.matchAll(/<service>([\s\S]*?)<\/service>/g)) {
        const service = /<serviceType>(urn:[^<]*:WAN(?:IP|PPP)Connection:\d)</.exec(block)?.[1], control = /<controlURL>([^<]+)</.exec(block)?.[1];
        if (!service || !control) continue;
        const url = new URL(control, location);
        if (url.hostname !== new URL(location).hostname) continue;
        const status = /<NewConnectionStatus>([^<]*)</.exec(await soap(url, service, 'GetStatusInfo'))?.[1];
        if (status !== 'Connected') continue;
        const answer = await soap(url, service, 'GetExternalIPAddress');
        return classify(true, /<NewExternalIPAddress>([^<]*)</.exec(answer)?.[1] ?? '');
      }
    } catch { /* nächstes Gerät */ }
  }
  return 'unknown';
}

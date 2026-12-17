// Links, mit denen Moblin und IRL Pro alle Einstellungen auf einmal übernehmen
export function moblinLink(host, port, streamPath) {
  const stream = {
    name: 'Stream Relay', selected: true, url: `srt://${host}:${port}?streamid=publish:${streamPath}`,
    video: { fps: 30, bitrate: 5000000 }, // 1080p ist in Moblin voreingestellt
    srt: { latency: 2000, adaptiveBitrateEnabled: true },
  };
  return `moblin://?${encodeURI(JSON.stringify({ streams: [stream] }))}`;
}
/** Nur die Fernsteuerung von Moblin: Moblin meldet sich dort mit Akku, WLAN und Ort. Streams bleiben unverändert. */
export function moblinRemoteLink(url, password) {
  return `moblin://?${encodeURI(JSON.stringify({ remoteControl: { streamer: { enabled: true, url }, password } }))}`;
}
/** Format „Larix Grove“: https://softvelum.com/larix/grove/. overwrite ersetzt die Verbindung gleichen Namens. */
export function irlProLink(host, port, streamPath) {
  const values = {
    'conn[][url]': `srt://${host}:${port}`, 'conn[][name]': 'Stream Relay', 'conn[][overwrite]': 'on',
    'conn[][mode]': 'va', 'conn[][srtmode]': 'c', 'conn[][srtlatency]': 2000, 'conn[][srtstreamid]': `publish:${streamPath}`,
    'enc[vid][res]': '1920x1080', 'enc[vid][fps]': 30, 'enc[vid][bitrate]': 5000, 'enc[vid][keyframe]': 2, 'enc[vid][adaptiveFps]': 'off',
  };
  return `larix://set/v1?${Object.entries(values).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

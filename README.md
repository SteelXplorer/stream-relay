# Stream Relay

[English version](README.en.md)

Ein kostenloses Projekt von [SteelXplorer](https://www.twitch.tv/steelxplorer).

Empfängt das Bild deines Handys per SRT oder RTMP und sendet es an Twitch. Fällt das Handy aus, laufen automatisch deine Twitch-Clips oder eigene Videos. Die Verbindung zu Twitch bleibt dabei bestehen, der Stream reißt also nicht ab.

## Herunterladen und starten

Den Installer `StreamRelay-Setup.exe` gibt es unter [Releases](../../releases/latest), für Windows 10 und 11. Er ist nicht signiert. Windows warnt deshalb beim ersten Start vor einer unbekannten App.

**Mit Installer:** `StreamRelay-Setup.exe` starten, danach „Stream Relay“ im Startmenü öffnen. **Ohne Installer:** ZIP entpacken und `StreamRelay.exe` doppelklicken. Beim ersten Mal werden FFmpeg und MediaMTX von GitHub geladen (ca. 230 MB).

Stream Relay öffnet sich als eigenes Fenster. Schließt du es, läuft der Stream weiter. Das Symbol unten rechts neben der Uhr zeigt dann, ob du live bist (grüner Punkt: Handybild, oranger Punkt: Clips). Ein Klick darauf öffnet das Fenster wieder, per Rechtsklick blendest du die Kamera aus oder springst zum nächsten Clip. Das Dashboard geht auch im Browser unter <http://localhost:8787>.

Zum Beenden in den Einstellungen auf „Beenden“ klicken oder per Rechtsklick auf das Symbol neben der Uhr. Ein laufender Stream wird dabei sauber abgeschlossen. Meldungen stehen in `C:\Users\<Name>\.stream-relay\stream-relay.log`.

Fragt die Windows-Firewall nach **mediamtx**, erlaube den Zugriff für private Netzwerke. Sonst kommt das Handy nicht durch.

## Bei Twitch anmelden

Klicke auf „Mit Twitch anmelden“ und bestätige den Code. Das Programm bekommt zwei Rechte: Stream-Schlüssel lesen und Clips verwalten. Das zweite verlangt Twitch für den Clip-Download; verändert oder gelöscht wird nichts.

Möchtest du Titel und Kategorie im Dashboard ändern, den Stream über den Chat steuern oder Momente sichern, fragt Stream Relay einmal nach weiteren Rechten: Kanal bearbeiten, Chat lesen, im Chat antworten und Clips erstellen. Ohne deine Zustimmung bleibt alles wie bisher.

## Steuerung über den Chat

Einschaltbar in den Einstellungen. Schreib dann in deinen eigenen Twitch-Chat:

| Befehl | Wirkung |
|---|---|
| `!clips` | Kamera ausblenden |
| `!kamera` | Handybild wieder zeigen |
| `!weiter` | nächster Clip |
| `!status` | Signal und Bild abfragen |
| `!live` | Stream starten |
| `!stop` | Stream beenden, zur Sicherheit zweimal schreiben |

Nur du und, wenn du es erlaubst, deine Mods können das. Die Antworten kommen von deinem eigenen Konto.

Diese Befehle darf jeder im Chat nutzen, jeder höchstens alle 30 Sekunden:

| Befehl | Antwort |
|---|---|
| `!uptime` | wie lange der Stream schon läuft |
| `!bitrate` | wie viel vom Handy kommt und zu Twitch geht |
| `!clipliste` | die letzten drei Twitch-Clips aus den Momenten |
| `!akku`, `!wo` | Akku und Ort vom Handy, nur wenn unter „Handy“ eingeschaltet |

Eigene Befehle mit fester Antwort, etwa `!discord` oder `!setup`, legst du unter „Chat“ an.

## Handy einrichten

Beim ersten Start führt dich ein Assistent durch Twitch-Anmeldung, App, Netzwerk und Verbindungstest. Später öffnest du ihn im Dashboard unter „Handy“ mit „Assistent starten“. Er zeigt die richtige IP-Adresse an und kann die Windows-Firewall freigeben (Windows fragt dabei nach Administratorrechten).

Empfohlene Apps, beide kostenlos: **Moblin** (iPhone, Einrichtung per QR-Code) und **IRL Pro** (Android, Import-Text per QR-Code). Jede andere App mit eigener SRT- oder RTMP-Adresse geht auch; die Werte stehen im Dashboard unter „Handy“ bei „Zugangsdaten für andere Apps“.

**Im selben WLAN** funktioniert das sofort.

**Unterwegs im Mobilfunk** gibt es zwei Wege. Der Assistent prüft deinen Anschluss und schlägt den passenden vor:

- **Tailscale** (einfach, klappt immer): auf PC und Handy installieren, mit demselben Konto anmelden, fertig. Nötig bei Anschlüssen ohne eigene IPv4-Adresse (DS-Lite, oft bei Kabel und Glasfaser).
- **Portfreigabe im Router:** **8890 UDP** für SRT auf den PC weiterleiten und in der App die öffentliche Adresse oder einen DynDNS-Namen eintragen. Geht nur mit eigener IPv4-Adresse.

**Keine Verbindung?** Der Schritt „Verbindung testen“ im Assistenten zeigt, ob das Handy den PC überhaupt erreicht und warum es abgewiesen wird.

## Gut zu wissen

- **Erst testen:** Mit dem „Testmodus“ in den Einstellungen sendest du an Twitch, ohne öffentlich live zu sein. Das Ergebnis zeigt <https://inspector.twitch.tv>.
- **Live-Vorschau:** Das Dashboard zeigt genau das Bild, das an Twitch geht, mit 1 bis 2 Sekunden Verzögerung. Der Ton ist anfangs aus. Steht das Handy neben dem PC, gibt der Ton eine Rückkopplung: Kopfhörer benutzen.
- **Kamera ausblenden** schaltet sofort auf Clips, auch wenn das Handy weiter sendet.
- **Bitrate:** Der Upload deines Internetanschlusses sollte mindestens das 1,5-Fache schaffen.
- **Musik in Clips** kann bei Twitch Urheberrechtsansprüche auslösen. Solche Clips mit „Nicht zeigen“ aussortieren.
- **Über OBS streamen:** Wähle in den Einstellungen als Ziel „OBS (Browserquelle)“ und füge in OBS die Adresse `http://localhost:8787/obs` als Browserquelle ein, mit „Audio über OBS steuern“. OBS muss auf demselben PC laufen. Schaltest du unter „Clips“ den Schalter „Clips zeigen“ aus, ist die Quelle durchsichtig, solange das Handy nicht sendet: Lege sie über deine Szene, und dein Handybild erscheint nur bei Bedarf.
- **Schwaches Signal:** Kommt vom Handy 5 Sekunden lang im Schnitt weniger als 500 kbit/s, laufen Clips, bis das Signal wieder stabil ist. Die Grenze änderst du in den Einstellungen. Ein dunkles oder ganz ruhiges Bild braucht ebenfalls wenig Daten und kann den Wechsel auslösen.
- **Push-Nachrichten:** Über die kostenlose App [ntfy](https://ntfy.sh) meldet Stream Relay Ausfälle aufs Handy. Standardmäßig aus, einschaltbar unter „Handy“. An ntfy.sh geht nur der Text der Meldung.
- **Clip-Rahmen:** Twitch-Clips laufen mit Titel, Name des Clippers und Datum. Abschaltbar unter „Clips“. Eigene Videos füllen immer das ganze Bild.
- **Updates:** Das Dashboard meldet neue Versionen. Auf Knopfdruck wird der Installer von GitHub geladen, geprüft und gestartet, nie während eines Streams. Wer das ZIP benutzt, bekommt den Link zur Download-Seite.
- **Pausenbild:** Ist kein Clip bereit, läuft dein Twitch-Profilbild mit „Gleich geht es weiter“. Unter „Clips“ änderst du den Text oder nimmst ein eigenes Bild.
- **Aufnahme:** Auf Wunsch wird jeder Stream als MP4 auf deinem PC gespeichert. Aufgenommen wird genau das, was auch gesendet wird, bei 5000 kbit/s etwa 2,3 GB pro Stunde.
- **Bericht:** Nach jedem Stream ab einer Minute zeigt das Dashboard Dauer, Ausfälle, Signalstärke, Warnungen und den Verlauf von Upload, Verbindung und Auslastung.
- **Handy-Infos:** Unter „Handy“ einschaltbar. Moblin (iPhone) meldet Akku, WLAN und auf Wunsch Stadt und Land, eingerichtet per QR-Code. Bei Android schickt die kostenlose App MacroDroid den Akkustand, optional. Unter 15 Prozent warnt das Dashboard. Für OBS gibt es eine Overlay-Adresse mit Ort und Akku. Unterwegs mit Portfreigabe zusätzlich **8891 TCP** weiterleiten.
- **OBS-Szene bei Ausfall:** Wer über OBS streamt, kann eine Szene wählen, auf die Stream Relay umschaltet, solange das Handybild fehlt. Danach geht es zurück zur vorigen Szene.
- **Untertitel für Shorts:** Auf Wunsch schreibt [Whisper](https://github.com/ggml-org/whisper.cpp) mit, komplett auf deinem PC, schneller mit NVIDIA-Grafikkarte. Programm und Sprachmodell (etwa 0,3 GB, mit NVIDIA etwa 1,3 GB) werden erst beim Einschalten geladen und per SHA-256 geprüft.
- **Momente:** Unter „Momente“ sicherst du während des Streams die letzten 30 Sekunden und die 10 danach als Video, per Knopf, über das Symbol neben der Uhr oder mit `!clip` im Chat (du und deine Mods). Auf Wunsch erkennt Stream Relay einen Ansturm im Chat selbst (Emotes, Lacher wie KEKW und Rufe wie „clip it“, keine normalen Nachrichten), erstellt zusätzlich einen Twitch-Clip und macht daraus ein Short im Hochformat (1080 × 1920) für TikTok, Reels und YouTube Shorts. Die Videos liegen in `Videos\Stream Relay\Momente`.
- **Zustand:** Der Bereich „Zustand“ zeigt Upload, Antwortzeit des Twitch-Servers, Auslastung von Prozessor, Grafikkarte und Speicher, ob Twitch dich als live führt und, wenn du es einschaltest, verlorene Bilder in OBS (über den WebSocket-Server von OBS). Wird es eng, warnt Stream Relay im Dashboard, am Symbol neben der Uhr und per Push-Nachricht.
- **Etwas klappt nicht?** In den Einstellungen unter „Bericht erstellen“ bekommst du alles Wichtige für die Fehlersuche als Text, ohne Schlüssel, Namen und Adressen. Verschickt wird er nur von dir selbst.
- **Sprache:** Deutsch oder Englisch, je nach Windows. Änderbar in den Einstellungen.

## Datenschutz

**Der Ersteller bekommt keine Daten von dir.** Stream Relay hat keinen eigenen Server und sendet keine Nutzungsstatistik. SteelXplorer sieht also weder deinen Stream-Schlüssel noch deine Clips, dein Bild oder ob du das Programm benutzt.

Ausnahmen, nur wenn du zustimmst: Nach der ersten Twitch-Anmeldung fragt Stream Relay einmal, ob SteelXplorer deinen Twitch-Namen erfahren darf, um mal in deinem Chat vorbeizuschauen. „Nein“ ist vorausgewählt. Bei „Ja“ gehen einmalig dein Anzeigename und die Adresse deines Kanals an einen Discord-Kanal von SteelXplorer, sonst nichts. Ändern lässt sich das unter Einstellungen → Twitch-Konto.

Nach einem Absturz fragt Stream Relay beim nächsten Start, ob der Problembericht an SteelXplorer gehen darf. Schlüssel, Namen und Adressen sind daraus entfernt, du kannst ihn vorher ansehen. Unter Einstellungen lässt sich „Immer“ oder „Nie“ festlegen.

Twitch-Anmeldung, Einstellungen, Clips, Berichte und Aufnahmen liegen nur auf deinem PC, die Aufnahmen im Ordner „Videos“, alles andere unter `C:\Users\<Name>\.stream-relay`. Die Anmeldung ist dort nicht verschlüsselt. Gib den Ordner deshalb nie weiter.

Verbindungen ins Internet gibt es nur zu diesen Diensten:

| Dienst | Wofür |
|---|---|
| Twitch | Anmeldung, Profilbild, Clips und dein Stream. Nur wenn du es erlaubst: Titel, Kategorie, Chat und neue Clips. Während des Streams und solange „Zustand“ offen ist, alle 5 Sekunden ein leerer Verbindungsaufbau, um die Antwortzeit zu messen |
| GitHub | FFmpeg und MediaMTX beim Einrichten laden, nach neuen Versionen suchen (abschaltbar), Whisper nur für Untertitel |
| ntfy.sh | Push-Nachrichten, nur wenn du sie einschaltest |
| Discord | Einmalig dein Twitch-Name an SteelXplorer und Absturzberichte, jeweils nur wenn du zustimmst |
| Hugging Face | Sprachmodell für Untertitel, nur wenn du sie einschaltest |
| ipify.org | deine öffentliche IP-Adresse, nur wenn du auf „Adresse ermitteln“ klickst |
| Eigene Adresse | dein Stream, nur wenn du sie als Ziel einträgst |

Den Zugriff auf dein Twitch-Konto kannst du jederzeit in den [Twitch-Einstellungen unter „Verbindungen“](https://www.twitch.tv/settings/connections) entziehen.

## Für Entwickler

`npm test` prüft Empfang, Umschalten und Wiederverbinden mit echten Streams, nur lokal. Es werden keine npm-Pakete verwendet. Wer eine eigene Variante verteilt, kopiert `.env.example` nach `.env` und trägt dort eine eigene Twitch-Client-ID ein, optional auch einen Discord-Webhook. `.env` kommt nie ins Repo; `npm run release` schreibt die Werte ins Paket.

`npm run release` baut das ZIP und, wenn [Inno Setup](https://jrsoftware.org/isinfo.php) unter `tools\InnoSetup` liegt, auch den Installer. Signiert wird, wenn `SIGN_THUMBPRINT` (Zertifikat im Windows-Speicher oder auf einem Token) oder `SIGN_PFX` und `SIGN_PASSWORD` gesetzt sind; `signtool.exe` aus dem Windows SDK wird selbst gefunden oder über `SIGN_TOOL` angegeben, der Zeitstempeldienst über `SIGN_TIMESTAMP`.

| Datei | Aufgabe |
|---|---|
| `src/ingest.mjs` | MediaMTX und Umwandlung des Handy-Signals |
| `src/mixer.mjs` | Umschalten auf Keyframes mit fortlaufenden Zeitstempeln |
| `src/output.mjs` | Dauerverbindung zum Ziel, Neuverbinden |
| `src/clips.mjs` | Clips laden und vorbereiten |
| `src/twitch.mjs`, `src/chat.mjs` | Anmeldung, Twitch-API und Chat-Befehle |
| `src/record.mjs` | Aufnahme |
| `src/en.mjs` | Englische Texte, der Schlüssel ist der deutsche Text |
| `src/server.mjs`, `public/` | Dashboard (nur vom eigenen PC erreichbar) |
| `app/StreamRelay.cs` | Programmfenster und Symbol neben der Uhr, gebaut mit `node scripts/build-app.mjs` |

FFmpeg (GPL) und MediaMTX (MIT) werden bei jedem Nutzer direkt von den Herstellern geladen und liegen dem Paket nicht bei.

## Lizenz

Stream Relay steht unter der [MIT-Lizenz](LICENSE). Im Installer und im ZIP stecken außerdem Node.js ([Lizenz](licenses/nodejs.txt)) und das WebView2-Verbindungsstück von Microsoft ([Lizenz](licenses/webview2.txt)).

# Stream Relay

[Deutsche Version](README.md)

A free project by [SteelXplorer](https://www.twitch.tv/steelxplorer).

Receives your phone's picture over SRT or RTMP and sends it to Twitch. If the phone drops out, your Twitch clips or your own videos take over automatically. The connection to Twitch stays up, so the stream does not end.

## Download and start

Get the installer `StreamRelay-Setup.exe` from [Releases](../../releases/latest), for Windows 10 and 11. It is not signed, so Windows warns about an unknown app the first time.

**With installer:** run `StreamRelay-Setup.exe`, then open “Stream Relay” from the Start menu. **Without installer:** unpack the ZIP and double-click `StreamRelay.exe`. FFmpeg and MediaMTX are downloaded from GitHub the first time (about 230 MB).

Stream Relay opens in its own window. If you close it, the stream keeps running. The icon at the bottom right next to the clock then shows whether you are live (green dot: phone picture, orange dot: clips). Click it to open the window again, right-click it to hide the camera or skip to the next clip. The dashboard also works in a browser at <http://localhost:8787>.

To quit, click “Quit” in the settings or right-click the icon next to the clock. A running stream is ended cleanly. Messages are written to `C:\Users\<Name>\.stream-relay\stream-relay.log`.

If Windows Firewall asks about **mediamtx**, allow access for private networks. Otherwise your phone cannot get through.

## Sign in to Twitch

Click “Sign in with Twitch” and confirm the code. The program gets two permissions: read your stream key and manage clips. Twitch requires the second one for downloading clips; nothing is changed or deleted.

If you want to change title and category from the dashboard, control the stream from chat or save moments, Stream Relay asks once for more permissions: edit channel, read chat, reply in chat and create clips. Without your consent everything stays as it is.

## Set up your phone

On first start an assistant guides you through Twitch sign-in, app, network and connection test. You can open it again in the dashboard under “Phone” with “Start assistant”. It shows the right IP address and can open Windows Firewall for you (Windows asks for administrator rights).

Recommended apps, both free: **Moblin** (iPhone, set up by QR code) and **IRL Pro** (Android, import text by QR code). Any other app with a custom SRT or RTMP address works too; the settings are in the dashboard under “Phone”, “Connection details for other apps”.

**On the same Wi-Fi** this works right away.

**On mobile data** there are two ways. The assistant checks your connection and suggests the right one:

- **Tailscale** (easy, always works): install it on PC and phone, sign in with the same account, done. Required if your connection has no IPv4 address of its own.
- **Port forwarding in the router:** forward **8890 UDP** for SRT to the PC and enter your public address or a dynamic DNS name in the app.

**No connection?** The “Test connection” step shows whether the phone reaches the PC at all and why it is rejected.

## Control from chat

Turn it on in the settings, then type in your own Twitch chat:

| Command | Effect |
|---|---|
| `!clips` | hide the camera |
| `!camera` | show the phone picture again |
| `!skip` | next clip |
| `!status` | check signal and picture |
| `!live` | start the stream |
| `!stop` | end the stream, type it twice to confirm |

Only you and, if you allow it, your mods can do this. Replies come from your own account.

Everyone in chat may use these, each at most every 30 seconds:

| Command | Reply |
|---|---|
| `!uptime` | how long the stream has been running |
| `!bitrate` | how much comes from the phone and goes to Twitch |
| `!cliplist` | the last three Twitch clips from the moments |
| `!battery`, `!where` | phone battery and location, only if turned on under “Phone” |

Add custom commands with a fixed reply, such as `!discord` or `!setup`, under “Chat”.

## Good to know

- **Test first:** with “Test mode” in the settings you send to Twitch without being live publicly. See the result at <https://inspector.twitch.tv>.
- **Live preview:** the dashboard shows exactly what goes to Twitch, 1 to 2 seconds behind.
- **Bitrate:** your upload should be at least 1.5 times as fast.
- **Music in clips** can cause copyright claims on Twitch. Sort out such clips with “Don’t show”.
- **Streaming through OBS:** choose “OBS (browser source)” as the destination and add `http://localhost:8787/obs` as a browser source in OBS, with “Control audio via OBS”. OBS must run on the same PC. With clips turned off, the source is transparent while the phone is not sending.
- **Weak signal:** if the phone sends less than 500 kbit/s on average for 5 seconds, clips play until the signal is stable again. You can change the limit in the settings.
- **Push messages:** the free app [ntfy](https://ntfy.sh) can tell you about dropouts. Off by default, see “Phone”. Only the message text goes to ntfy.sh.
- **Break screen:** if no clip is ready, your Twitch profile picture is shown with “Be right back”. Under “Clips” you can change the text or use your own image.
- **Recording:** on request every stream is saved as MP4 on your PC, exactly as it is sent. About 2.3 GB per hour at 5000 kbit/s.
- **Report:** after every stream of at least a minute the dashboard shows length, dropouts, signal strength, warnings and the history of upload, connection and load.
- **Phone info:** can be turned on under “Phone”. Moblin (iPhone) reports battery, Wi-Fi and, if you want, city and country, set up with a QR code. On Android the free app MacroDroid can send the battery level, optionally. Below 15 percent the dashboard warns you. There is an overlay address with location and battery for OBS. On the go with port forwarding, also forward **8891 TCP**.
- **OBS scene on dropout:** if you stream through OBS, pick a scene Stream Relay switches to while the phone picture is missing. Afterwards it switches back to the previous scene.
- **Subtitles for Shorts:** on request [Whisper](https://github.com/ggml-org/whisper.cpp) transcribes, entirely on your PC, faster with an NVIDIA graphics card. Program and language model (about 0.3 GB, with NVIDIA about 1.3 GB) are only downloaded when you turn it on and are checked with SHA-256.
- **Moments:** under “Moments” you save the last 30 seconds and the 10 after as a video during the stream: with the button, from the icon next to the clock or with `!clip` in chat (you and your mods). On request Stream Relay detects a rush in chat by itself (emotes, laughs such as KEKW and calls such as “clip it”, not normal messages), also creates a Twitch clip and turns it into a portrait short (1080 × 1920) for TikTok, Reels and YouTube Shorts. The videos are in `Videos\Stream Relay\Momente`.
- **Health:** the “Health” section shows upload, Twitch server response time, processor, graphics card and memory load, whether Twitch lists you as live and, if you turn it on, lost frames in OBS (through the OBS WebSocket server). When things get tight, Stream Relay warns in the dashboard, at the icon next to the clock and by push message.
- **Something not working?** “Create report” in the settings gives you everything needed for troubleshooting as text, without keys, names and addresses. Only you can send it.
- **Updates:** the dashboard tells you about new versions. One click downloads, checks and runs the installer, never during a stream. If you use the ZIP, you get a link to the download page.
- **Language:** English or German, following Windows. You can change it in the settings.

## Privacy

**The creator receives no data from you.** Stream Relay has no server of its own and sends no usage statistics. SteelXplorer sees neither your stream key nor your clips, your picture or whether you use the program.

Exceptions, only if you agree: after your first Twitch sign-in, Stream Relay asks once whether SteelXplorer may learn your Twitch name to drop by your chat. “No” is preselected. If you say “Yes”, your display name and channel address are sent once to a Discord channel of SteelXplorer, nothing else. You can change this under Settings → Twitch account.

After a crash, Stream Relay asks at the next start whether the problem report may go to SteelXplorer. Keys, names and addresses are removed from it, and you can view it first. Under Settings you can choose “Always” or “Never”.

Twitch sign-in, settings, clips, reports and recordings are stored on your PC only: recordings in your Videos folder, everything else in `C:\Users\<Name>\.stream-relay`. The sign-in is not encrypted there, so never share that folder.

Stream Relay connects to these services only:

| Service | What for |
|---|---|
| Twitch | sign-in, profile picture, clips and your stream. Only if you allow it: title, category, chat and new clips. During a stream and while “Health” is open, an empty connection every 5 seconds to measure the response time |
| GitHub | download FFmpeg and MediaMTX during setup, check for new versions (can be turned off), Whisper only for subtitles |
| ntfy.sh | push messages, only if you turn them on |
| Discord | your Twitch name, once, to SteelXplorer, and crash reports, each only if you agree |
| Hugging Face | language model for subtitles, only if you turn them on |
| ipify.org | your public IP address, only if you click “Find address” |
| Your own address | your stream, only if you enter it as the destination |

You can withdraw access to your Twitch account at any time in the [Twitch settings under “Connections”](https://www.twitch.tv/settings/connections).

## For developers

`npm test` checks receiving, switching and reconnecting with real streams, locally only. No npm packages are used. If you distribute your own variant, copy `.env.example` to `.env` and put your own Twitch client ID there, optionally a Discord webhook too. `.env` never goes into the repo; `npm run release` writes the values into the package. `npm run release` builds the ZIP and, with [Inno Setup](https://jrsoftware.org/isinfo.php) in `tools\InnoSetup`, the installer. It signs when `SIGN_THUMBPRINT` (certificate in the Windows store or on a token) or `SIGN_PFX` and `SIGN_PASSWORD` are set; `signtool.exe` from the Windows SDK is found automatically or given with `SIGN_TOOL`, the timestamp service with `SIGN_TIMESTAMP`.

FFmpeg (GPL) and MediaMTX (MIT) are downloaded by each user directly from their makers and are not part of the package.

## License

Stream Relay is released under the [MIT License](LICENSE). The installer and ZIP also contain Node.js ([license](licenses/nodejs.txt)) and Microsoft’s WebView2 connector ([license](licenses/webview2.txt)).

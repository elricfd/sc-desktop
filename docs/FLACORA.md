# Lossless downloads for Go+ tracks

SoundCloud serves a Go+ track in full only to a Go+ account. Everything else gets a 30-second
preview, and DRM stops yt-dlp from saving the stream. Until now the app fetched those tracks from
YouTube instead: a different master, re-encoded, at a lower bitrate.

With a [Flacora](https://github.com/spotbye/Flacora) downloader installed, the same release is taken
from Tidal, Qobuz, Deezer or Amazon Music in FLAC. None of those need an account, because the
extension talks to the service the way its own web player does.

## Installing an extension

Settings → Downloads → **Flacora extensions → Install…**, then pick the `.fext` packages. They are
unpacked the way Flacora unpacks them (AES-256-GCM with Flacora's published package key, then a
ZIP) and the binary is made executable.

Where they go, in order:

1. the **Flacora data folder** setting (Settings → Downloads → Advanced), if set;
2. Flacora's own data folder, once Flacora has extensions in it — `~/.local/share/flacora`
   (Linux), `~/Library/Application Support/Flacora` (macOS), `%LOCALAPPDATA%\Flacora` (Windows) —
   so one install, its sessions and its ~700 MB CloakBrowser serve both apps;
3. the app's own `flacora` folder under its data folder.

Each uses Flacora's layout: `extensions/<id>`, `data/<id>`, `cloakbrowser`.

## Measured

One Go+ track (`kygo/firestone-ft-conrad`, `policy=SNIP`, `SUB_HIGH_TIER`, every SoundCloud
transcoding `snipped` for a non-Go+ client), every pair the app would try, on 2025-12-06:

| Downloader | Service | Result |
| --- | --- | --- |
| flacdownloader | Tidal | FLAC 16/44.1, 273.7 s, 10–15 s |
| zarz | Tidal | FLAC 16/44.1 (24/44.1 with Hi-Res), 11–14 s |
| flacdownloader | Deezer | FLAC 16/44.1, 11 s |
| zarz | Deezer | FLAC 16/44.1, 14 s |
| cyan-dl | Amazon | FLAC 16/44.1, 4 s |
| lucida | Amazon | FLAC 24/44.1, 92 s |
| zarz | Amazon | FLAC 24/44.1, 16 s |
| doubledouble | Amazon | FLAC once; Turnstile failure on retry |
| odskyler | Tidal | fails: its server answers 502 |
| lucida | Tidal | fails: Cloudflare check does not clear headless |
| lucida, doubledouble | Deezer | fail: extractor errors |

Hence every pair is kept and tried in turn rather than only the first.

## What the app does with it

For each DRM-protected track in a download, in order:

1. The track's SoundCloud id is looked up on [song.link](https://song.link), which lists the same
   release on every service that has it. The id is exact; no title guessing is involved.
2. The best link an installed downloader claims is handed to that downloader, which writes the file
   into a folder of its own.
3. Whatever it wrote is copied next to the other tracks, and the downloads popup says
   `lossless (from Tidal)` — or whichever service answered.
4. If song.link has no entry, Deezer's public search is tried, on the same length check the deemix
   path uses. If a downloader fails, the track falls through to deemix and then YouTube exactly as
   before, and the popup says so.

Nothing is fetched from a link the app did not check: only `https` links without credentials are
accepted, and a file is only taken from inside the folder the extension was given.

`Get DRM-protected tracks from elsewhere` must stay on, since it is what enables the whole fallback
chain. `Download Go+ tracks in lossless` turns the first step on and off.

## Streaming

Off by default: `Play the full track when only a preview is available`, under Settings → Downloads →
Advanced.

With it on, a button appears beside SoundCloud's own player controls. SoundCloud's player keeps
playing its 30-second preview; the full track plays in a small player of its own, served from
`127.0.0.1` on a random per-session path with range requests, so seeking works.

Two sources, in this order:

1. **The lossless copy** from the extension, cached after the first play.
2. **A YouTube copy**, fetched by yt-dlp as a direct address and proxied through the same loopback
   port — no file, no download. This is the only source when no extension is installed, and what
   `Start playing at once, then swap to lossless` (default on) plays while the FLAC arrives: the
   player then swaps `src` at the current position.

Measured on the Go+ track above, on this machine:

| | First audio | Copy |
| --- | --- | --- |
| YouTube, via yt-dlp `-g` | 4.2–5.5 s | AAC (itag 140), 4,442,640 B, 274.5 s |
| flacdownloader → Tidal | 5.9 s warm, 12.2 s cold | FLAC 16/44.1, 30,868,687 B, 273.7 s |

Both are seekable (`206 Partial Content` with `Content-Range`) and both are full length.

The search is matched on length: `ytsearch1` picks a 222 s video edit of this 273 s track, so ten
results are fetched and the first within ten seconds is taken — `--match-filter` in yt-dlp, on both
the streaming and the download path. When nothing matches, the search is retried without the filter
rather than skipping the track.

### Play in TIDAL / Deezer / Spotify

The player also offers to hand the track to a desktop app that already has the account for it —
`tidal://track/<id>`, `deezer://track/<id>`, `spotify:track:<id>` — when song.link found that
service. Handing off beats capturing audio: the other app plays at its own quality, gapless, and
this one is not in the middle of the stream. (song.link lists Spotify for most tracks; it does not
for the one measured here.)

## What this does not fix

- **Go+ playback inside SoundCloud's player.** The page's player plays what SoundCloud's API gave
  it. The full track plays beside it, not instead of it.
- **Amazon Music, Qobuz and Apple Music hand-off.** Their desktop URL schemes are not documented,
  and an unregistered scheme does nothing when opened, so only TIDAL, Deezer and Spotify are
  offered.
- **Tracks song.link does not know.** Then it is Deezer's search on artist and title, and that can
  match the wrong release. The track's duration is checked, nothing else.
- **Extensions are third-party programs.** They run with your user rights and speak to services
  directly; the app only supplies the link and takes the file. Some drive a browser of their own
  (CloakBrowser) to pass a challenge — those need more disk and are slower.
- **DRM on SoundCloud is untouched.** This reads the release elsewhere, it does not decrypt
  SoundCloud's stream, and tracks that exist nowhere else still end up as YouTube copies.

## Other sources surveyed

| Source | What it would take | Verdict |
| --- | --- | --- |
| TIDAL, Deezer, Amazon via an extension | already implemented, no account | lossless, 6–15 s, the default |
| YouTube direct URL | yt-dlp, already a dependency | instant, lossy; the fast copy and the no-extension fallback |
| Hand-off to the service's own app | nothing; open the URI | instant, native quality; no capture to get wrong |
| go-librespot (Spotify Connect receiver) | a daemon, a Premium account, and a `pipe` sink run into ffmpeg | works, but the audio is a live 160/320 kbps stream: no seeking unless spooled to a file, and the on-disk cache is encrypted with the account's key |
| Subsonic/Navidrome/Jellyfin library | server URL and credentials | instant and lossless when the track is in the library; the protocol is just `/rest/stream` with a range header, so it is the cheapest adapter left to add |
| MPRIS (`org.mpris.MediaPlayer2.Player.OpenUri`) | D-Bus, Linux only | same result as the URI hand-off, more moving parts; the URI already reaches the app |
| Spotify Web Playback SDK | a page with Widevine | plays in that page, not this one — same problem as SoundCloud |
| Qobuz public API | `app_id` now requires user auth | only with an account; the Qobuz links an extension gets are enough |

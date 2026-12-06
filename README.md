<div align="center">

<img src="assets/icons/soundcloud.png" width="160" />

# sc-desktop

A desktop app for SoundCloud, for macOS, Windows and Linux.

</div>

A small Rust program around the system webview (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux), showing
soundcloud.com under its own title bar. It uses about 800 MB while playing on Windows, against about 1,280 MB for the
Electron app it replaces, and plays Go+ without Electron's Widevine signing.

Started as a fork of [richardhbtz/soundcloud-rpc](https://github.com/richardhbtz/soundcloud-rpc). The Electron app lives
on in the [`electron-client`](https://github.com/elricfd/sc-desktop/tree/electron-client) branch; its last release is
[v2.2.0](https://github.com/elricfd/sc-desktop/releases/tag/v2.2.0), which points its users here.

<img src="assets/preview/soundcloud-preview-dark.webp" alt="sc-desktop in dark mode" />

| OLED theme                                                                             | Light mode                                                                                |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| <img src="assets/preview/soundcloud-preview-oled.webp" alt="sc-desktop, OLED theme" /> | <img src="assets/preview/soundcloud-preview-light.webp" alt="sc-desktop in light mode" /> |

## What it does

- Tabs, with an address bar in the active tab and search suggestions in the title bar
- Downloads tracks, albums and playlists with [yt-dlp](https://github.com/yt-dlp/yt-dlp)
- Downloads Go+ tracks in FLAC from Tidal, Qobuz, Deezer or Amazon Music with a
  [Flacora](https://github.com/spotbye/Flacora) extension, without a Go+ account
- Discord Rich Presence and Last.fm scrobbling
- Blocks ads and trackers and hides SoundCloud's promos and Go+ upsells
- Dark, OLED, light or system theme
- More than one account
- Go+ playback: FairPlay on macOS, PlayReady on Windows (Linux: see below)
- A tray icon, and updates itself

## Install

Each release has one file to install from per platform.

- **Windows:** run `soundcloud-rust-<version>-windows-x86_64-setup.exe`. It installs for your user, without admin
  rights, and adds SoundCloud to the Start menu. `/VERYSILENT` installs without a window.
- **macOS (Apple Silicon):** open `soundcloud-rust-<version>-macos-aarch64.dmg` and drag SoundCloud to Applications.
- **Linux:** make `soundcloud-rust-<version>-linux-x86_64.AppImage` executable and run it. It adds a SoundCloud launcher
  the first time. It uses the system's WebKitGTK 4.1 and GStreamer. The tray works on KDE as is; GNOME needs an
  AppIndicator extension, and without a tray closing the window quits.

Get them from the [releases](https://github.com/elricfd/sc-desktop/releases) page.

### Go+ on Linux

WebKitGTK has no DRM, so the AppImage plays free tracks and Go+ previews only. For Go+,
[`spikes/tauri-fairplay/install-linux.sh`](spikes/tauri-fairplay/install-linux.sh) builds and installs the app with its
own player under `~/.local/opt/soundcloud-rust`: GStreamer and the Widevine library a browser on the machine has already
downloaded (Chrome, Helium, Brave, Vivaldi, Edge or Firefox). Its launcher opens the custom UI (`UI=custom`), where Go+
plays. Details in [the client's README](spikes/tauri-fairplay/README.md).

A non-Go+ account gets SoundCloud's 30-second preview of a Go+ track on every platform; that is the account's plan.
The Rust client's custom UI plays the full track from YouTube instead (`spikes/tauri-fairplay/src/stream.rs`), and falls
back to the preview when YouTube has no match of the same length.

### Downloads

Downloads need yt-dlp (`brew install yt-dlp`, `winget install yt-dlp` or `pip install yt-dlp`) and, for most tracks,
ffmpeg. Settings → Downloads sets the folder and the file and folder names. "Download with my account" is needed for
full Go+ downloads.

### Updates

The app checks for a new release at launch and every 6 hours, downloads it in the background and installs it when you
quit. Settings → Advanced turns this off.

### Where it keeps things

- Windows: `%APPDATA%\fairplay-spike`
- macOS: `~/Library/Application Support/fairplay-spike`
- Linux: `~/.local/share/fairplay-spike`

## Shortcuts

`Ctrl` on Windows and Linux, `Cmd` on macOS. Settings are under the menu button at the top right.

| Key                                | Action                      |
| ---------------------------------- | --------------------------- |
| `Ctrl/Cmd + ,`                     | Settings                    |
| `Ctrl/Cmd + T`                     | New tab                     |
| `Ctrl/Cmd + W`                     | Close tab                   |
| `Ctrl + Tab`, `Ctrl + Shift + Tab` | Next and previous tab       |
| `Ctrl/Cmd + 1`…`9`                 | Go to tab                   |
| `Ctrl/Cmd + L`                     | Edit the address            |
| `Ctrl/Cmd + F`                     | Search                      |
| `Ctrl/Cmd + R`                     | Reload                      |
| `Ctrl/Cmd + [`, `]`                | Back, forward               |
| Middle- or `Ctrl/Cmd`-click a link | Open it in a background tab |

## Building

The client is in [`spikes/tauri-fairplay`](spikes/tauri-fairplay). You need [Rust](https://rustup.rs/); on Linux also
the `webkit2gtk4.1`, `gtk3`, `libsoup3` and `libayatana-appindicator-gtk3` development packages.

```bash
cd spikes/tauri-fairplay
cargo run --release
```

`ADBLOCK=0`, `DISCORD=0`, `LASTFM=0` and `UPDATES=0` turn those parts off, `TRACE=1` logs media and DRM events, and
`MULTI=1` starts a second copy.

### Releases

Bump `version` in `spikes/tauri-fairplay/Cargo.toml`, then `./release.sh --publish` on a Mac and
`.\release.ps1 -Publish` on Windows. Whichever runs first creates the `rust-v<version>` release; GitHub Actions adds the
Linux AppImage and zip when it is published. See [the client's README](spikes/tauri-fairplay/README.md#releases).

## Credits

Based on [soundcloud-rpc](https://github.com/richardhbtz/soundcloud-rpc) by Richard Habitzreuter.

## License

[MIT](./LICENSE)

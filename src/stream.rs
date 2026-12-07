//! The full track from YouTube, for a Go+ track an account can only preview.
//!
//! SoundCloud serves a Go+ track in full to a Go+ account only; everyone else
//! gets a 30-second snipped stream. yt-dlp resolves the same track to a direct
//! audio address, which GStreamer then plays (goplus.rs), so the custom UI's
//! <audio> stand-in sees an ordinary track: duration, seek, ended.
//!
//! The length matters: `ytsearch1` answers with the 3:42 video edit of a 4:33
//! track. Ten results are searched and the first one within ten seconds of the
//! SoundCloud duration is taken; failing that, the search runs again unfiltered
//! rather than skipping the track the way SoundCloud skips it.

use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::downloads;

/// How far a YouTube hit may be from the track's own length, in seconds.
const SLACK: f64 = 10.0;
const TIMEOUT: Duration = Duration::from_secs(30);

/// `artist title`, on one line, for yt-dlp to search.
pub fn query(artist: &str, title: &str) -> String {
    let joined = format!("{} {}", artist.trim(), title.trim());
    joined.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// yt-dlp arguments for an audio address; no file is written.
///
/// Ten hits, because the filter has to have something to choose from; one hit
/// when there is no length to filter on, since each is a full extraction
/// (measured: 4.0 s filtered over ten, 2.0 s for the single one).
fn args_for(query: &str, hits: u8, duration: f64) -> Vec<String> {
    if query.is_empty() {
        return Vec::new();
    }
    let mut a: Vec<String> = vec!["--no-warnings".into(), "--quiet".into(), "-f".into(), "bestaudio[ext=m4a]/bestaudio".into()];
    if duration.is_finite() && duration > 1.0 {
        let (low, high) = ((duration - SLACK).floor(), (duration + SLACK).ceil());
        a.extend(["--match-filter".into(), format!("duration>{low} & duration<{high}")]);
    }
    a.extend(["-g".into(), format!("ytsearch{hits}:{query}")]);
    a
}

pub fn args(artist: &str, title: &str, duration: f64) -> Vec<String> {
    // ten hits only pay off when one of them can be chosen by length
    let has_length = duration.is_finite() && duration > 1.0;
    args_for(&query(artist, title), if has_length { 10 } else { 1 }, duration)
}

/// The audio address in yt-dlp's output: it prints one line per hit that passed
/// the filter, and the CDN that serves the bytes is googlevideo.
pub fn address(out: &str) -> Option<String> {
    out.lines()
        .map(str::trim)
        .filter(|line| line.starts_with("https://"))
        .find(|line| match line.split("://").nth(1).and_then(|rest| rest.split('/').next()) {
            // userinfo and port are not the host: googlevideo.com@evil.test is not the CDN
            Some(authority) => {
                let host = authority.rsplit('@').next().unwrap_or(authority).split(':').next().unwrap_or(authority);
                host == "googlevideo.com" || host.ends_with(".googlevideo.com")
            }
            None => false,
        })
        .map(str::to_string)
}

fn run(binary: &std::path::Path, args: &[String]) -> Option<String> {
    let started = Instant::now();
    let mut child = Command::new(binary)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // a search that hangs must not hold the track hostage
    while started.elapsed() < TIMEOUT {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                let out = child.wait_with_output().ok()?;
                return address(&String::from_utf8_lossy(&out.stdout));
            }
            Ok(Some(_)) => return None,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => return None,
        }
    }
    let _ = child.kill();
    None
}

/// Resolves a track to a playable audio address, or says why it could not.
pub fn search(artist: &str, title: &str, duration: f64) -> Result<String, String> {
    let binary = downloads::find("yt-dlp").ok_or("yt-dlp is not installed: set its path in Settings")?;
    let filtered = args(artist, title, duration);
    if filtered.is_empty() {
        return Err("nothing to search for".into());
    }
    if let Some(url) = run(&binary, &filtered) {
        return Ok(url);
    }
    // no hit of the same length: any hit is better than SoundCloud's 30 seconds
    let loose = args_for(&query(artist, title), 1, 0.0);
    if let Some(url) = run(&binary, &loose) {
        return Ok(url);
    }
    Err(format!("YouTube has no match for \"{}\"", query(artist, title)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_on_one_line() {
        assert_eq!(query("Kygo", "Firestone  (Live)"), "Kygo Firestone (Live)");
        assert_eq!(query("", ""), "");
        assert!(args("", "", 272.0).is_empty());
    }

    #[test]
    fn keeps_a_hit_near_the_tracks_own_length() {
        let a = args("Kygo", "Firestone", 272.3);
        let filter = &a[a.iter().position(|x| x == "--match-filter").expect("filter") + 1];
        // the SoundCloud upload is 4:33; ytsearch1 answers with the 3:42 video edit
        assert_eq!(filter, "duration>262 & duration<283");
        assert_eq!(a.last().map(String::as_str), Some("ytsearch10:Kygo Firestone"));
        assert!(a.iter().any(|x| x == "-g"), "an address, not a file");
    }

    #[test]
    fn without_a_length_any_hit_will_do() {
        assert!(!args("Kygo", "Firestone", 0.0).contains(&"--match-filter".to_string()));
        assert!(!args("Kygo", "Firestone", f64::NAN).contains(&"--match-filter".to_string()));
        // the fallback asks for one hit: ten unfiltered extractions took 10 s where one took 2 s
        let loose = args_for("Kygo Firestone", 1, 0.0);
        assert_eq!(loose.last().map(String::as_str), Some("ytsearch1:Kygo Firestone"));
    }

    #[test]
    fn takes_the_audio_cdn_and_nothing_else() {
        let url = "https://rr5---sn-ajab55-5c.googlevideo.com/videoplayback?expire=1&itag=140";
        assert_eq!(address(url).as_deref(), Some(url));
        // a filtered search prints several hits; the first one is the one taken
        assert_eq!(address(&format!("{url}\n{url}&x=2")).as_deref(), Some(url));
        assert_eq!(address("https://example.com/track.mp3"), None);
        assert_eq!(address("[youtube] Extracting URL: x"), None);
        assert_eq!(address(""), None);
    }

    #[test]
    fn a_userinfo_host_is_not_the_cdn() {
        // https://googlevideo.com@evil.test/ would read as the CDN to a naive parse
        assert_eq!(address("https://googlevideo.com@evil.test/a"), None);
    }
}

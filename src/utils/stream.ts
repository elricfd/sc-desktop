import { pickDownloaders } from './flacora';
import type { Source } from './lossless';

/**
 * Streaming, rather than waiting for a file.
 *
 * Two things a Go+ track can be played from without a Go+ account: the release on a lossless
 * service (13 s to a whole FLAC, measured) and a YouTube copy (a direct, seekable URL in ~2-4 s).
 * Neither is a stream in the HLS sense — the extensions write their file at the end, so there is
 * nothing to play until it is done. What the app does instead is start the fast lossy copy, and
 * swap in the lossless one when it lands, at the same position.
 */

/** seconds of `4:33`, or null */
export function durationSeconds(text: string): number | null {
    const parts = text.trim().split(':');
    if (parts.length < 2 || parts.length > 3 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
    const seconds = parts.map(Number).reduce((total, part) => total * 60 + part, 0);
    return seconds > 0 ? seconds : null;
}

/**
 * The same track in a player that already has the account for it.
 *
 * Only schemes that are registered by the desktop app of that service, and only for a track link:
 * an album or artist link would open the app on the wrong page.
 */
export function serviceUri(service: string, url: string): string | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:') return null;
    const track = /\/track\/([A-Za-z0-9]{1,32})\/?$/.exec(parsed.pathname)?.[1];
    if (!track) return null;

    switch (service) {
        case 'Spotify':
            return `spotify:track:${track}`;
        case 'Tidal':
            return `tidal://track/${track}`;
        case 'Deezer':
            return `deezer://track/${track}`;
        default:
            // Amazon Music, Qobuz and Apple Music: their URL schemes are not documented, and an
            // unregistered scheme does nothing at all when opened
            return null;
    }
}

/** every service the track was found on that a desktop app can open, in resolver order */
export function handoffUris(links: { service: string; url: string }[]): { service: string; uri: string }[] {
    const seen = new Set<string>();
    const out: { service: string; uri: string }[] = [];
    for (const link of links) {
        const uri = serviceUri(link.service, link.url);
        if (!uri || seen.has(uri)) continue;
        seen.add(uri);
        out.push({ service: link.service, uri });
    }
    return out;
}

/** what to search YouTube for: the artist's own name first, as the download fallback does */
export function searchQuery(track: { artist: string; title: string }): string {
    return `${track.artist} ${track.title}`.replace(/\s+/g, ' ').trim();
}

/**
 * yt-dlp arguments for a direct audio URL: no file, just where the bytes are.
 *
 * `--match-filter` is what keeps the search honest: for this track `ytsearch1` picks the 222 s
 * video edit, while the SoundCloud upload and the FLAC are 273 s. Ten results are fetched and the
 * first one within four seconds is taken.
 */
export function instantArgs(track: { artist: string; title: string }, duration: number | null): string[] {
    const query = searchQuery(track);
    if (!query) return [];
    return [
        '--no-warnings',
        '--quiet',
        '-f',
        'bestaudio[ext=m4a]/bestaudio',
        ...(duration ? ['--match-filter', `duration>${Math.floor(duration) - 4} & duration<${Math.ceil(duration) + 4}`] : []),
        '-g',
        `ytsearch10:${query}`,
    ];
}

/**
 * The address of the audio, from yt-dlp's output.
 *
 * `-g` prints one line per entry that passed the filter; googlevideo is the CDN that serves it,
 * and anything else (a redirect page, a sponsor link) is not audio.
 */
export function parseInstant(stdout: string): string | null {
    for (const line of stdout.split('\n')) {
        const value = line.trim();
        if (!value.startsWith('https://')) continue;
        try {
            const url = new URL(value);
            if (/(^|\.)googlevideo\.com$/.test(url.hostname)) return url.href;
        } catch {
            // not a URL
        }
    }
    return null;
}

/** the source list to try for one link, re-exported so callers need only this module */
export type { Source };
export { pickDownloaders };

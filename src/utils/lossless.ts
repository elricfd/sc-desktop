import { hostMatches, httpsUrl, type Installed, pickDownloaders } from './flacora';
import { deezerSearchUrl, pickDeezer, type TrackInfo } from './ytdlp';

/**
 * Finding a Go+ track on a service that will actually hand out the file.
 *
 * SoundCloud serves a DRM track in full only to a Go+ account, so the app has always fallen back
 * to a YouTube copy. A lossless service does not have that problem: the release exists there in
 * FLAC and the downloaders Flacora ships take it without an account. All that is needed is the
 * link on that service, which `song.link` still resolves from a SoundCloud track id — the Odesli
 * JSON API answers 401 `PUBLIC_API_ACCESS_DEPRECATED` now, the page does not.
 */

/**
 * song.link address for a track, by SoundCloud id or by permalink.
 *
 * The id is the short form (`/sc/179647213`); a permalink is passed whole, which song.link
 * redirects to the same place. Anything else would be a guess and is refused rather than sent.
 */
export function songLinkUrl(track: string): string | null {
    if (/^\d{1,20}$/.test(track)) return `https://song.link/sc/${track}`;
    try {
        const url = new URL(track);
        if (!/(^|\.)soundcloud\.com$/.test(url.hostname)) return null;
        if (!/^\/[^/]+\/[^/]+\/?$/.test(url.pathname)) return null;
        return `https://song.link/https://soundcloud.com${url.pathname.replace(/\/$/, '')}`;
    } catch {
        return null;
    }
}

/** hosts each service serves tracks from; the first entry is the one worth opening */
export const SERVICES: { service: string; hosts: string[] }[] = [
    { service: 'Qobuz', hosts: ['open.qobuz.com', 'play.qobuz.com', 'qobuz.com'] },
    { service: 'Tidal', hosts: ['listen.tidal.com', 'tidal.com'] },
    { service: 'Deezer', hosts: ['deezer.com', 'deezer.page.link'] },
    { service: 'Amazon Music', hosts: ['music.amazon.com', 'music.amazon.co.uk', 'music.amazon.de'] },
];

/** what the service's own links look like; album and artist pages are not downloadable tracks */
function isTrackLink(url: URL): boolean {
    if (url.protocol !== 'https:') return false;
    if (/trackAsin=/i.test(url.search)) return true;
    return /\/(track|tracks)\//.test(url.pathname);
}

/**
 * Platform links in a song.link page.
 *
 * The page is server-rendered, and every platform appears as a plain https link; it also carries
 * its own copy of the same URLs escaped inside JSON, which is why `\/` is normalised first.
 */
/** the page's platform links and the track's length, which `--match-filter` needs to be exact */
export interface Page {
    links: { service: string; url: string }[];
    /** milliseconds, as the entity is described on the page */
    duration: number | null;
}

export function parseSongLinks(html: string): { service: string; url: string }[] {
    return parseSongLinkPage(html).links;
}

export function parseSongLinkPage(html: string): Page {
    const text = html.replace(/\\\//g, '/');
    const seen = new Set<string>();
    const links: { service: string; url: string }[] = [];
    for (const match of text.matchAll(/https:\/\/[^\s"'<>\\)]+/g)) {
        const raw = match[0].replace(/&amp;/g, '&');
        let url: URL;
        try {
            url = new URL(raw);
        } catch {
            continue;
        }
        // song.link's own chrome, not a platform link
        if (/(^|\.)song\.link$/.test(url.hostname)) continue;
        const service = SERVICES.find((entry) => hostMatches(entry.hosts, url.hostname))?.service;
        if (!service || !isTrackLink(url)) continue;
        const clean = httpsUrl(url.href);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        links.push({ service, url: clean });
    }
    const duration = /"duration"\s*:\s*(\d{1,9})/.exec(text)?.[1];
    return { links, duration: duration ? Number(duration) || null : null };
}

/** the page's platform links and the track's own length, which `--match-filter` needs to be exact */
export interface Page {
    links: { service: string; url: string }[];
    /** milliseconds, as the entity is described on the page */
    duration: number | null;
}

/** a page that has been matched against the installed downloaders */
export interface Resolved extends Page {
    sources: Source[];
}

export interface Source {
    url: string;
    installed: Installed;
    service: string;
}

/**
 * Every (link, downloader) pair worth trying, best first.
 *
 * Service order decides first, since a Qobuz or Tidal link is the one that comes back as a real
 * FLAC; Flacora's own downloader order decides within a service. All pairs are kept, not just the
 * first: downloaders depend on someone else's server, and one being down (odskyler's answered 502
 * when this was written) must not end the attempt.
 */
export function pickSources(installed: readonly Installed[], links: { service: string; url: string }[]): Source[] {
    const order = new Map(SERVICES.map((entry, index) => [entry.service, index]));
    const sources: Source[] = [];
    for (const link of [...links].sort((a, b) => (order.get(a.service) ?? 99) - (order.get(b.service) ?? 99))) {
        for (const candidate of pickDownloaders(installed, link.url)) {
            sources.push({ url: link.url, installed: candidate, service: link.service });
        }
    }
    return sources;
}

export interface ResolveOptions {
    /** YouTube's `yt-dlp`-free lookup still needs the title; the caller has it from the DRM error */
    fetch?: typeof fetch;
    timeout?: number;
}

/** the page, with its links; empty when song.link has no entry or the network is out */
export async function resolveSongLink(track: string, options: ResolveOptions = {}): Promise<Page> {
    const address = songLinkUrl(track);
    if (!address) return { links: [], duration: null };
    const ask = options.fetch ?? fetch;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), options.timeout ?? 15_000);
    try {
        const answer = await ask(address, { signal: abort.signal, redirect: 'follow' });
        if (!answer.ok) return { links: [], duration: null };
        return parseSongLinkPage(await answer.text());
    } catch {
        // rate limited, offline, or the page changed shape: the Deezer search below still runs
        return { links: [], duration: null };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Deezer's public search, for tracks song.link does not know.
 *
 * This is the same lookup the app already does for deemix, and it needs no account, but it is a
 * title guess rather than an id: only a hit of the same length is taken.
 */
export async function resolveDeezer(track: TrackInfo, options: ResolveOptions = {}): Promise<{ service: string; url: string }[]> {
    const ask = options.fetch ?? fetch;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), options.timeout ?? 15_000);
    try {
        const answer = await ask(deezerSearchUrl(track), { signal: abort.signal });
        if (!answer.ok) return [];
        const link = pickDeezer(await answer.json(), track.duration);
        return link ? [{ service: 'Deezer', url: link }] : [];
    } catch {
        return [];
    } finally {
        clearTimeout(timer);
    }
}

/** song.link first, Deezer's search second; every pair an installed downloader takes, best first */
export async function resolveSources(
    installed: readonly Installed[],
    track: TrackInfo,
    options: ResolveOptions = {},
): Promise<Source[]> {
    const found = pickSources(installed, (await resolveSongLink(track.id, options)).links);
    if (found.length) return found;
    return pickSources(installed, await resolveDeezer(track, options));
}

/** the same, for a page link: what the player can ask about without knowing the track's id */
export async function resolveFromPermalink(
    installed: readonly Installed[],
    permalink: string,
    options: ResolveOptions = {},
): Promise<Resolved> {
    const page = await resolveSongLink(permalink, options);
    return { ...page, sources: pickSources(installed, page.links) };
}

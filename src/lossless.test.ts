import { describe, expect, it } from 'vitest';
import { type Installed, parseManifest } from './utils/flacora';
import { parseSongLinks, pickSources, resolveDeezer, resolveSongLink, resolveSources, songLinkUrl } from './utils/lossless';
import type { TrackInfo } from './utils/ytdlp';

/** the links song.link actually renders for a Go+ track, plus the noise around them */
const page = `<html><head><script>{"links":{"tidal":"https:\\/\\/listen.tidal.com\\/track\\/38092836","x":"https:\\/\\/song.link\\/sc\\/179647213"}}</script></head><body>
<a href="https://listen.tidal.com/track/38092836">Tidal</a>
<a href="https://www.deezer.com/track/90726629">Deezer</a>
<a href="https://music.amazon.com/albums/B01DQA0FIW?trackAsin=B01DQA0CBW">Amazon</a>
<a href="https://amazon.com/dp/B01DQA0CBW">Amazon (bare)</a>
<a href="https://open.qobuz.com/album/0060254758625">Qobuz album</a>
<a href="https://open.qobuz.com/track/342213756">Qobuz</a>
</body></html>`;

const extension = (id: string, hosts: string[]): Installed => ({
    manifest: parseManifest(JSON.stringify({ id, name: id, args: ['{url}'], hosts })),
    folder: `/ext/${id}`,
    binary: `/ext/${id}/dl`,
});

const tidalOnly = extension('odskyler', ['tidal.com']);
const deezerOnly = extension('flacdownloader', ['deezer.com']);
const everyService = extension('lucida', ['tidal.com', 'deezer.com', 'qobuz.com', 'music.amazon.com']);

const track: TrackInfo = { id: '179647213', name: 'Kygo - Firestone', artist: 'Kygo', title: 'Firestone', duration: 274 };

const answer = (body: string, status = 200) => new Response(body, { status });

describe('songLinkUrl', () => {
    it('keys on SoundCloud’s own id, which is the only thing song.link accepts', () => {
        expect(songLinkUrl('179647213')).toBe('https://song.link/sc/179647213');
    });

    it('takes a permalink whole, for a player that never learned the id', () => {
        expect(songLinkUrl('https://soundcloud.com/kygo/firestone-ft-conrad')).toBe(
            'https://song.link/https://soundcloud.com/kygo/firestone-ft-conrad',
        );
        // tracking and queries do not change which track it is
        expect(songLinkUrl('https://soundcloud.com/kygo/firestone-ft-conrad/?si=abc&utm_source=clipboard')).toBe(
            'https://song.link/https://soundcloud.com/kygo/firestone-ft-conrad',
        );
    });

    it('refuses anything that is not a track on soundcloud.com', () => {
        expect(songLinkUrl('../track?a=1')).toBeNull();
        expect(songLinkUrl('')).toBeNull();
        expect(songLinkUrl('https://evil.test/kygo/firestone')).toBeNull();
        expect(songLinkUrl('https://soundcloud.com/kygo')).toBeNull();
    });

    it('asks song.link for the address it was given', async () => {
        const asked: string[] = [];
        await resolveSongLink('https://soundcloud.com/kygo/firestone-ft-conrad', {
            fetch: async (input) => {
                asked.push(String(input));
                return answer(page);
            },
        });
        expect(asked).toEqual(['https://song.link/https://soundcloud.com/kygo/firestone-ft-conrad']);
    });
});

describe('parseSongLinks', () => {
    it('finds the platform tracks, escaped or not, and names the service', () => {
        const links = parseSongLinks(page);
        expect(links.map((link) => [link.service, link.url]).sort()).toEqual(
            [
                ['Amazon Music', 'https://music.amazon.com/albums/B01DQA0FIW?trackAsin=B01DQA0CBW'],
                ['Deezer', 'https://www.deezer.com/track/90726629'],
                ['Qobuz', 'https://open.qobuz.com/track/342213756'],
                ['Tidal', 'https://listen.tidal.com/track/38092836'],
            ].sort(),
        );
    });

    it('drops album pages, hosts it does not know, and song.link itself', () => {
        const urls = parseSongLinks(page).map((link) => link.url);
        expect(urls).not.toContain('https://open.qobuz.com/album/0060254758625');
        expect(urls).not.toContain('https://amazon.com/dp/B01DQA0CBW');
        expect(urls.some((url) => url.includes('song.link'))).toBe(false);
    });

    it('finds nothing in a page with nothing on it', () => {
        expect(parseSongLinks('<html><body>No match</body></html>')).toEqual([]);
    });
});

describe('pickSources', () => {
    it('orders by the service that serves a real file, not by the link order', () => {
        const links = parseSongLinks(page);
        expect(pickSources([everyService], links).map((source) => source.service)).toEqual([
            'Qobuz',
            'Tidal',
            'Deezer',
            'Amazon Music',
        ]);
    });

    it('keeps every downloader for a link, in Flacora’s order, so a dead one is not the end', () => {
        // odskyler ranks above lucida, and its server answered 502 when this was written
        const sources = pickSources([everyService, tidalOnly], parseSongLinks(page)).filter(
            (source) => source.service === 'Tidal',
        );
        expect(sources.map((source) => source.installed.manifest.id)).toEqual(['odskyler', 'lucida']);
    });

    it('only offers a link some installed downloader claims', () => {
        const sources = pickSources([tidalOnly, deezerOnly], parseSongLinks(page));
        expect(sources.map((source) => source.url)).toEqual([
            'https://listen.tidal.com/track/38092836',
            'https://www.deezer.com/track/90726629',
        ]);
    });

    it('offers nothing when no downloader is installed', () => {
        expect(pickSources([], parseSongLinks(page))).toEqual([]);
    });
});

describe('resolveSongLink', () => {
    it('reads the page the id redirects to', async () => {
        const asked: string[] = [];
        const resolved = await resolveSongLink('179647213', {
            fetch: async (input: string | URL | Request) => {
                asked.push(String(input));
                return answer(page);
            },
        });
        expect(asked).toEqual(['https://song.link/sc/179647213']);
        expect(resolved.links.map((link) => link.service)).toContain('Tidal');
    });

    it('carries no links when song.link does not know the track', async () => {
        expect(await resolveSongLink('179647213', { fetch: async () => answer('nope', 404) })).toEqual({ links: [], duration: null });
    });

    it('carries no links when the network fails', async () => {
        expect(
            await resolveSongLink('179647213', {
                fetch: async () => {
                    throw new Error('offline');
                },
            }),
        ).toEqual({ links: [], duration: null });
    });

    it('asks nothing for an id it cannot use', async () => {
        let called = false;
        const resolved = await resolveSongLink('', {
            fetch: async () => {
                called = true;
                return answer(page);
            },
        });
        expect(resolved).toEqual({ links: [], duration: null });
        expect(called).toBe(false);
    });
});

describe('resolveDeezer', () => {
    const hit = JSON.stringify({ data: [{ link: 'https://www.deezer.com/track/90726629', duration: 273 }] });

    it('takes a hit of the same length, as the deemix path already does', async () => {
        const links = await resolveDeezer(track, { fetch: async () => answer(hit) });
        expect(links).toEqual([{ service: 'Deezer', url: 'https://www.deezer.com/track/90726629' }]);
    });

    it('drops a hit of another length: a search always finds something', async () => {
        const live = JSON.stringify({ data: [{ link: 'https://www.deezer.com/track/1', duration: 200 }] });
        expect(await resolveDeezer(track, { fetch: async () => answer(live) })).toEqual([]);
    });
});

describe('resolveSources', () => {
    const hit = JSON.stringify({ data: [{ link: 'https://www.deezer.com/track/90726629', duration: 273 }] });

    it('prefers the id-keyed match over the title guess', async () => {
        const [best] = await resolveSources([everyService], track, { fetch: async () => answer(page) });
        expect(best?.service).toBe('Qobuz');
    });

    it('falls back to Deezer’s search when song.link has nothing', async () => {
        const [best] = await resolveSources([deezerOnly], track, {
            fetch: async (input: string | URL | Request) => (/song\.link/.test(String(input)) ? answer('', 404) : answer(hit)),
        });
        expect(best?.url).toBe('https://www.deezer.com/track/90726629');
    });

    it('returns nothing when no installed downloader takes the fallback either', async () => {
        const sources = await resolveSources([tidalOnly], track, {
            fetch: async (input: string | URL | Request) => (/song\.link/.test(String(input)) ? answer('') : answer(hit)),
        });
        expect(sources).toEqual([]);
    });
});

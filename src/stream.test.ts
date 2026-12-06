import { describe, expect, it } from 'vitest';
import { durationSeconds, handoffUris, instantArgs, parseInstant, searchQuery, serviceUri } from './utils/stream';

describe('durationSeconds', () => {
    it('reads the mm:ss and h:mm:ss a player shows', () => {
        expect(durationSeconds('4:33')).toBe(273);
        expect(durationSeconds('1:02:03')).toBe(3723);
        expect(durationSeconds(' 0:30 ')).toBe(30);
    });

    it('refuses anything else rather than seeking to a wrong place', () => {
        expect(durationSeconds('4:3x')).toBeNull();
        expect(durationSeconds('0:00')).toBeNull();
        expect(durationSeconds('live')).toBeNull();
    });
});

describe('serviceUri', () => {
    it('hands the track to the app that has the account for it', () => {
        expect(serviceUri('Spotify', 'https://open.spotify.com/track/1CPZ5BxNNd0n0nF4Orb9JS')).toBe(
            'spotify:track:1CPZ5BxNNd0n0nF4Orb9JS',
        );
        expect(serviceUri('Tidal', 'https://listen.tidal.com/track/38092836')).toBe('tidal://track/38092836');
        expect(serviceUri('Deezer', 'https://www.deezer.com/track/90726629')).toBe('deezer://track/90726629');
    });

    it('does not open an app on an album or artist page', () => {
        expect(serviceUri('Tidal', 'https://listen.tidal.com/album/123')).toBeNull();
        expect(serviceUri('Deezer', 'https://www.deezer.com/artist/123')).toBeNull();
    });

    it('only says what it knows: schemes it has not verified are left alone', () => {
        expect(serviceUri('Amazon Music', 'https://music.amazon.com/albums/B01?trackAsin=B01')).toBeNull();
        expect(serviceUri('Qobuz', 'https://open.qobuz.com/track/342213756')).toBeNull();
        expect(serviceUri('Spotify', 'http://open.spotify.com/track/abc')).toBeNull();
        expect(serviceUri('Spotify', 'not a url')).toBeNull();
    });

    it('hands off each service once, in resolver order', () => {
        const uris = handoffUris([
            { service: 'Tidal', url: 'https://listen.tidal.com/track/1' },
            { service: 'Tidal', url: 'https://tidal.com/track/1' },
            { service: 'Deezer', url: 'https://www.deezer.com/track/2' },
            { service: 'Amazon Music', url: 'https://music.amazon.com/albums/x?trackAsin=X' },
        ]);
        expect(uris).toEqual([
            { service: 'Tidal', uri: 'tidal://track/1' },
            { service: 'Deezer', uri: 'deezer://track/2' },
        ]);
    });
});

describe('instantArgs', () => {
    it('asks for an audio address, and for a hit near the track’s length', () => {
        const args = instantArgs({ artist: 'Kygo', title: 'Firestone' }, 272.327);
        expect(args.slice(-1)).toEqual(['ytsearch10:Kygo Firestone']);
        expect(args[args.indexOf('--match-filter') + 1]).toBe('duration>268 & duration<277');
        expect(args[args.indexOf('-f') + 1]).toBe('bestaudio[ext=m4a]/bestaudio');
        expect(args).toContain('-g');
    });

    it('drops the length filter when the length is not known', () => {
        expect(instantArgs({ artist: 'Kygo', title: 'Firestone' }, null)).not.toContain('--match-filter');
    });

    it('asks for nothing when there is nothing to search for', () => {
        expect(instantArgs({ artist: '', title: '' }, 272)).toEqual([]);
    });

    it('searches for the artist and title, collapsed to one line', () => {
        expect(searchQuery({ artist: ' Kygo ', title: ' Firestone  (Live) ' })).toBe('Kygo Firestone (Live)');
    });
});

describe('parseInstant', () => {
    const url = 'https://rr5---sn-ajab55-5c.googlevideo.com/videoplayback?expire=1&itag=140';

    it('takes the audio address yt-dlp prints', () => {
        expect(parseInstant(`${url}\n`)).toBe(url);
        // a filtered search prints one line per matching hit; the first is the one taken
        expect(parseInstant(`${url}\n${url}&x=2`)).toBe(url);
    });

    it('ignores anything that is not the audio CDN', () => {
        expect(parseInstant('https://example.com/track.mp3')).toBeNull();
        expect(parseInstant('[youtube] Extracting URL')).toBeNull();
        expect(parseInstant('')).toBeNull();
    });
});

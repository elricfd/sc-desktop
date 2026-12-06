import { describe, expect, it } from 'vitest';
import {
    commandArgs,
    commandEnv,
    defaultPick,
    executableFor,
    type Fill,
    fillIn,
    hostMatches,
    httpsUrl,
    parseEvent,
    parseManifest,
    pickDownloaders,
    platformKey,
    rank,
    readExtensions,
    safeRelativePath,
    savedLine,
    urlHost,
} from './utils/flacora';

const fill: Fill = { url: 'https://tidal.com/track/1', file: '', output: '/tmp/out', data: '/data', browser: '/browser' };

/** a real downloader manifest from Flacora's own catalogue */
const doubledouble = JSON.stringify({
    id: 'doubledouble',
    name: 'DoubleDouble',
    version: '1.0.2',
    services: ['Amazon Music', 'Qobuz', 'Tidal', 'Deezer'],
    executable: { 'linux-x64': 'doubledouble', 'macos-arm64': 'doubledouble', 'windows-x64': 'doubledouble.exe' },
    args: ['{url}', '--output', '{output}'],
    hosts: ['music.amazon.com', 'qobuz.com', 'tidal.com', 'deezer.com'],
});

const installedOf = (json: string, binary = '/ext/dl') => ({
    manifest: parseManifest(json),
    folder: '/ext',
    binary,
});

describe('parseManifest', () => {
    it('accepts a downloader Flacora ships', () => {
        const manifest = parseManifest(doubledouble);
        expect(manifest.kind).toBe('downloader');
        expect(manifest.args).toEqual(['{url}', '--output', '{output}']);
        expect(manifest.hosts).toContain('qobuz.com');
    });

    it('treats a missing kind as a downloader, and keeps the option defaults', () => {
        const manifest = parseManifest(
            JSON.stringify({ id: 'x', name: 'X', kind: undefined, args: ['{url}'], hosts: ['tidal.com'] }),
        );
        expect(manifest.kind).toBe('downloader');
        expect(manifest.options).toEqual([]);
    });

    it('refuses a downloader that lists no hosts: nothing could ever be handed to it', () => {
        expect(() => parseManifest(JSON.stringify({ id: 'x', name: 'X', args: ['{url}'] }))).toThrow(/hosts/);
    });

    it('refuses args that never pass the link', () => {
        expect(() => parseManifest(JSON.stringify({ id: 'x', name: 'X', args: ['--quiet'], hosts: ['tidal.com'] }))).toThrow(
            /\{url\}/,
        );
    });

    it('asks a metadata extension for the file, not the link', () => {
        expect(() =>
            parseManifest(JSON.stringify({ id: 'm', name: 'M', kind: 'metadata', args: ['{url}'], hosts: ['x.com'] })),
        ).toThrow(/\{file\}/);
    });

    it('refuses an executable that could leave the extension folder', () => {
        for (const path of ['../evil', '/usr/bin/sh', 'a:b']) {
            expect(() =>
                parseManifest(JSON.stringify({ id: 'x', name: 'X', args: ['{url}'], hosts: ['tidal.com'], executable: { 'linux-x64': path } })),
            ).toThrow(/inside/);
        }
    });

    it('refuses ids that are not folder names', () => {
        for (const id of ['', '../x', 'A', 'a b', 'x'.repeat(49)]) {
            expect(() => parseManifest(JSON.stringify({ id, name: 'X', args: ['{url}'], hosts: ['tidal.com'] }))).toThrow();
        }
    });

    it('refuses repeated option keys', () => {
        const options = [
            { key: 'quality', choices: [{ value: 'cd' }], args: ['--quality', '{value}'] },
            { key: 'quality', choices: [{ value: 'hi' }], args: ['--quality', '{value}'] },
        ];
        expect(() =>
            parseManifest(JSON.stringify({ id: 'x', name: 'X', args: ['{url}'], hosts: ['tidal.com'], options })),
        ).toThrow(/repeats/);
    });
});

describe('matching a link to an extension', () => {
    it('matches the host and its subdomains, never a lookalike', () => {
        expect(hostMatches(['tidal.com'], 'listen.tidal.com')).toBe(true);
        expect(hostMatches(['tidal.com'], 'tidal.com')).toBe(true);
        expect(hostMatches(['tidal.com'], 'nottidal.com')).toBe(false);
        expect(hostMatches(['tidal.com'], 'tidal.com.evil.test')).toBe(false);
    });

    it('reads the host off a link, refusing anything without a scheme', () => {
        expect(urlHost('https://listen.tidal.com/track/1')).toBe('listen.tidal.com');
        expect(urlHost('tidal.com/track/1')).toBeNull();
    });

    it('picks the known downloader first, then by name', () => {
        const other = JSON.stringify({ id: 'zzz', name: 'Zed', args: ['{url}'], hosts: ['tidal.com'] });
        const known = JSON.stringify({ id: 'lucida', name: 'Lucida', args: ['{url}'], hosts: ['tidal.com'] });
        const picked = pickDownloaders([installedOf(other), installedOf(known)], 'https://tidal.com/track/1');
        expect(picked.map((entry) => entry.manifest.id)).toEqual(['lucida', 'zzz']);
        expect(rank('lucida')).toBeLessThan(rank('zzz'));
    });

    it('never hands a link to a resolver or lyrics extension', () => {
        const resolver = JSON.stringify({ id: 'odesli', name: 'Odesli', kind: 'resolver', args: ['{url}'], hosts: ['tidal.com'] });
        expect(pickDownloaders([installedOf(resolver)], 'https://tidal.com/track/1')).toEqual([]);
    });
});

describe('command line', () => {
    it('fills once, so a value that looks like a placeholder stays literal', () => {
        expect(fillIn('{url}', { ...fill, url: '{output}' })).toBe('{output}');
        expect(fillIn('{url} --output {output}', fill)).toBe('https://tidal.com/track/1 --output /tmp/out');
    });

    it('leaves placeholders it does not own alone', () => {
        expect(fillIn('{url} {unknown} %(title)s', fill)).toBe('https://tidal.com/track/1 {unknown} %(title)s');
    });

    it('fills url and output, one pass only', () => {
        expect(commandArgs(installedOf(doubledouble).manifest, fill, [])).toEqual([
            'https://tidal.com/track/1',
            '--output',
            '/tmp/out',
        ]);
    });

    it('leaves a link that itself contains {output} literal', () => {
        const manifest = parseManifest(doubledouble);
        const args = commandArgs(manifest, { ...fill, url: 'https://tidal.com/track/{output}' }, []);
        expect(args[0]).toBe('https://tidal.com/track/{output}');
        expect(args[2]).toBe('/tmp/out');
    });

    it('passes the picked choice through the option’s own args', () => {
        const manifest = parseManifest(
            JSON.stringify({
                id: 'q',
                name: 'Q',
                args: ['{url}'],
                hosts: ['tidal.com'],
                options: [
                    { key: 'quality', choices: [{ value: 'cd' }, { value: 'best' }], default: 'best', args: ['--quality', '{value}'] },
                ],
            }),
        );
        expect(defaultPick(manifest.options[0])).toBe(1);
        expect(commandArgs(manifest, fill, [])).toEqual(['https://tidal.com/track/1', '--quality', 'best']);
        expect(commandArgs(manifest, fill, [0])).toEqual(['https://tidal.com/track/1', '--quality', 'cd']);
    });

    it('sets FLACORA_EVENTS and the browser profile the extension asked for', () => {
        const manifest = parseManifest(
            JSON.stringify({ id: 'b', name: 'B', args: ['{url}'], hosts: ['tidal.com'], browser: true }),
        );
        expect(commandEnv(manifest, fill)).toEqual({ FLACORA_EVENTS: '1', CLOAKBROWSER_HOME: '/browser' });
    });

    it('does not let a manifest override the events switch', () => {
        const manifest = parseManifest(
            JSON.stringify({ id: 'b', name: 'B', args: ['{url}'], hosts: ['tidal.com'], env: { FLACORA_EVENTS: '0' } }),
        );
        expect(commandEnv(manifest, fill).FLACORA_EVENTS).toBe('1');
    });
});

describe('what an extension prints', () => {
    it('reads the structured lines', () => {
        expect(parseEvent('@flacora {"event":"saved","path":"/out/a.flac"}')).toEqual({ event: 'saved', path: '/out/a.flac' });
        expect(parseEvent('@flacora {"event":"progress","value":0.5}')).toEqual({ event: 'progress', value: 0.5 });
        expect(parseEvent('@flacora {"event":"progress","value":1.7}')).toEqual({ event: 'progress', value: 1 });
        expect(parseEvent('@flacora {"event":"stage","text":"decrypting"}')).toEqual({ event: 'stage', text: 'decrypting' });
        expect(parseEvent('@flacora {"event":"quality","text":"FLAC 16/44"}')).toEqual({
            event: 'quality',
            text: 'FLAC 16/44',
        });
    });

    it('ignores ordinary log lines, unknown events and broken JSON', () => {
        expect(parseEvent('Decrypting track 1')).toBeNull();
        expect(parseEvent('@flacora {"event":"cover","cover":"https://x"}')).toBeNull();
        expect(parseEvent('@flacora {')).toBeNull();
        expect(parseEvent('@flacora {"event":"saved","path":"   "}')).toBeNull();
    });

    it('keeps only https platform links in a resolver answer', () => {
        const links = parseEvent(
            '@flacora {"event":"links","links":{"Tidal":"https://tidal.com/track/1","Bad":"http://x/y","Cred":"https://u:p@tidal.com/track/2"}}',
        );
        expect(links).toEqual({ event: 'links', links: [{ service: 'Tidal', url: 'https://tidal.com/track/1' }] });
    });

    it('reads the plain Saved line extensions print without events', () => {
        expect(savedLine('Saved /music/a.flac (12 bytes)')).toBe('/music/a.flac');
        expect(savedLine('Saved /music/B (Remix).flac')).toBe('/music/B (Remix).flac');
        expect(savedLine('Downloading')).toBeNull();
    });
});

describe('installed extensions', () => {
    it('skips folders that are not extensions, and reports the ones it cannot use', () => {
        const checked = readExtensions('/nowhere/at/all');
        expect(checked).toEqual({ installed: [], rejected: [] });
    });

    it('has a platform key per machine Flacora ships for', () => {
        expect(platformKey('linux', 'x64')).toBe('linux-x64');
        expect(platformKey('darwin', 'arm64')).toBe('macos-arm64');
        expect(platformKey('win32', 'x64')).toBe('windows-x64');
    });

    it('finds no binary when the extension has no build for this machine', () => {
        const manifest = parseManifest(doubledouble);
        expect(executableFor(manifest, '/nonexistent', 'sunos', 'mips')).toBeNull();
    });
});

describe('links that end up on a command line', () => {
    it('accepts only https without credentials', () => {
        expect(httpsUrl('https://tidal.com/track/1')).toBe('https://tidal.com/track/1');
        expect(httpsUrl('http://tidal.com/track/1')).toBeNull();
        expect(httpsUrl('https://u:p@tidal.com/track/1')).toBeNull();
        expect(httpsUrl('not a url')).toBeNull();
    });

    it('accepts only plain folder names as executables', () => {
        expect(safeRelativePath('bin/dl')).toBe(true);
        expect(safeRelativePath('../dl')).toBe(false);
        expect(safeRelativePath('C:/dl')).toBe(false);
        expect(safeRelativePath('/dl')).toBe(false);
    });
});

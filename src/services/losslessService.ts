import { app } from 'electron';
import type ElectronStore from 'electron-store';
import { spawn } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, copyFileSync, statSync } from 'fs';
import { createServer, type Server } from 'http';
import { delimiter, extname, join } from 'path';
import type { Installed } from '../utils/flacora';
import { type Page, type Resolved, resolveFromPermalink } from '../utils/lossless';
import { handoffUris, instantArgs, parseInstant } from '../utils/stream';
import { findYtDlp, searchDirs } from '../utils/ytdlp';
import { type Extensions, runExtension } from '../downloads/flacoraRunner';

/**
 * The full track, for an account that only gets SoundCloud's 30-second preview.
 *
 * Same source as the download path — a Flacora downloader taking the release from a lossless
 * service — but the file is kept and served over loopback so an `<audio>` can stream and seek it.
 * It is a real file, not an endless stream: that is what the services hand out.
 */

const CONTENT_TYPES: Record<string, string> = {
    '.flac': 'audio/flac',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.opus': 'audio/ogg',
    '.wav': 'audio/wav',
    '.aif': 'audio/aiff',
    '.aiff': 'audio/aiff',
};

export class LosslessService {
    private store: ElectronStore;
    private extensions: Extensions;
    private server: Server | null = null;
    /** in the path, so another page cannot read the cache without being told the address */
    private token = randomUUID();
    private base = '';
    /** one fetch per track, so a second play does not start a second extension */
    private running = new Map<string, Promise<string>>();
    /** yt-dlp's address for the fast copy, keyed by the id in the loopback path */
    private remote = new Map<string, string>();

    constructor(store: ElectronStore, extensions: Extensions) {
        this.store = store;
        this.extensions = extensions;
    }

    /** the button is worth showing when something can play: an extension, or yt-dlp's fast copy */
    public available(): boolean {
        if (this.store.get('losslessStream', false) !== true) return false;
        return this.installed().length > 0 || this.ytdlpPath() !== null;
    }

    private ytdlpPath(): string | null {
        return findYtDlp((this.store.get('ytDlpPath', '') as string) || '');
    }

    private folder(): string {
        return join(app.getPath('userData'), 'lossless');
    }

    private installed(): Installed[] {
        return this.extensions.installed();
    }

    /** cache file for this source, matched by hash; the extension chose the extension */
    private cached(key: string): string | null {
        try {
            const name = readdirSync(this.folder()).find((entry) => entry.startsWith(`${key}.`));
            return name ? join(this.folder(), name) : null;
        } catch {
            return null;
        }
    }

    /**
     * Play this page's track, or null when it cannot be played.
     *
     * Called from the page's own player button, so it fails quietly: no extension, no match on
     * another service, or the setting off, and the page keeps playing what it had.
     *
     * `onUpgrade` fires when the lossless copy has landed while the fast one is already playing.
     */
    public async open(
        permalink: string,
        meta: { artist: string; title: string },
        onUpgrade?: (url: string) => void,
    ): Promise<{ url: string; handoff: { service: string; uri: string }[] } | null> {
        if (!this.store.get('losslessStream', false)) return null;

        const installed = this.installed();
        const canFetch = installed.length > 0;
        // with no extension the lossless copy is out of reach, but a full-length copy still is not
        if (!canFetch && !this.ytdlpPath()) return null;

        const page = await resolveFromPermalink(installed, permalink);
        const handoff = handoffUris(page.links);
        const mode = this.store.get('losslessStreamMode', 'both');
        if (!page.sources.length && !this.ytdlpPath()) return null;

        const lossless = canFetch ? this.lossless(permalink, page) : Promise.resolve(null);
        if (mode === 'lossless' && canFetch) {
            const url = await lossless;
            return url ? { url, handoff } : null;
        }

        // fast first: a YouTube address in a few seconds, seekable, and the same length when the
        // track's own duration is known
        const instant = await this.instant(meta, page).catch(() => null);
        if (instant) {
            if (mode === 'both' && canFetch && onUpgrade) lossless.then((url) => url && onUpgrade(url)).catch(() => {});
            return { url: instant, handoff };
        }

        const url = await lossless;
        return url ? { url, handoff } : null;
    }

    /** the lossless copy, from cache or from the first extension that produces a file */
    private async lossless(permalink: string, page: Resolved): Promise<string | null> {
        // one cache entry per track page, whichever service ended up serving it
        const key = createHash('sha1').update(permalink.replace(/[?#].*$/, '')).digest('hex');
        if (this.cached(key)) return `${await this.serve()}/${key}`;

        let running = this.running.get(key);
        if (!running) {
            running = (async () => {
                for (const source of page.sources) {
                    // a source that cannot even start is the next source's turn, not the end
                    const file = await this.fetch(source, key).catch(() => '');
                    if (file) return file;
                }
                return '';
            })();
            this.running.set(key, running);
            running.finally(() => this.running.delete(key)).catch(() => {});
        }
        const file = await running;
        return file ? `${await this.serve()}/${key}` : null;
    }

    /** a direct audio address from yt-dlp, served through the same loopback port */
    private async instant(meta: { artist: string; title: string }, page: Page): Promise<string | null> {
        const seconds = page.duration === null ? null : page.duration / 1000;
        if (!instantArgs(meta, seconds).length) return null;

        // length first, then any hit: the fast copy is better short than missing
        let url: string | null = null;
        for (const duration of [seconds, null]) {
            url = await this.ytdlp(instantArgs(meta, duration)).catch(() => null);
            if (url) break;
        }
        if (!url) return null;

        const id = randomUUID();
        this.remote.set(id, url);
        return `${await this.serve()}/r/${id}`;
    }

    /** one yt-dlp run, resolved with the first audio address it prints */
    private ytdlp(args: string[]): Promise<string | null> {
        const binary = this.ytdlpPath();
        if (!binary) return Promise.resolve(null);
        return new Promise<string | null>((resolve) => {
            const child = spawn(binary, args, {
                env: { ...process.env, PATH: searchDirs().join(delimiter) },
                stdio: ['ignore', 'pipe', 'ignore'],
                windowsHide: true,
            });
            let out = '';
            const timer = setTimeout(() => child.kill(), 20_000);
            child.stdout.on('data', (chunk) => (out += String(chunk)));
            child.on('error', () => resolve(null));
            child.on('close', () => {
                clearTimeout(timer);
                resolve(parseInstant(out));
            });
        });
    }

    private async fetch(
        source: Parameters<typeof runExtension>[0],
        key: string,
        onProgress?: (value: number) => void,
    ): Promise<string> {
        const run = await runExtension(source, {
            paths: this.extensions.paths(),
            temp: app.getPath('temp'),
            quality: this.store.get('losslessQuality', 'cd') === 'hires' ? 'hires' : 'cd',
            onProgress,
        });
        try {
            if (!run.file) {
                if (run.error) console.warn(`Flacora ${source.installed.manifest.id}: ${run.error}`);
                return '';
            }
            mkdirSync(this.folder(), { recursive: true });
            const file = join(this.folder(), `${key}${extname(run.file).toLowerCase()}`);
            copyFileSync(run.file, file);
            return file;
        } finally {
            run.cleanup();
        }
    }

    /** loopback address; started on the first track that plays, and kept for the session */
    private serve(): Promise<string> {
        if (this.server && this.base) return Promise.resolve(this.base);
        return new Promise((resolve, reject) => {
            const server = createServer((request, response) => this.answer(request, response));
            server.on('error', reject);
            server.listen(0, '127.0.0.1', () => {
                const address = server.address();
                if (!address || typeof address === 'string') {
                    reject(new Error('no port'));
                    return;
                }
                this.server = server;
                this.base = `http://127.0.0.1:${address.port}/${this.token}`;
                resolve(this.base);
            });
        });
    }

    /** Range, so the player can seek; a missing range gets the whole file */
    private answer(request: import('http').IncomingMessage, response: import('http').ServerResponse): void {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        const [token, key, remote] = url.pathname.split('/').filter(Boolean);
        if (token === this.token && key === 'r' && remote) {
            const upstream = this.remote.get(remote);
            if (upstream) {
                this.proxy(upstream, request, response);
                return;
            }
        }
        if (token !== this.token || !key || !/^[a-f0-9]{40}$/.test(key)) {
            response.writeHead(404).end();
            return;
        }
        const file = this.cached(key);
        if (!file || !existsSync(file)) {
            response.writeHead(404).end();
            return;
        }

        const size = statSync(file).size;
        const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
        const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
        if (!range) {
            response.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
            createReadStream(file).pipe(response);
            return;
        }

        const start = range[1] ? Number(range[1]) : 0;
        const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start >= size || start > end) {
            response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
            return;
        }
        response.writeHead(206, {
            'Content-Type': type,
            'Content-Length': end - start + 1,
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Accept-Ranges': 'bytes',
        });
        createReadStream(file, { start, end }).pipe(response);
    }

    /** upstream audio, with the range passed through: seeking works on the fast copy too */
    private proxy(upstream: string, request: import('http').IncomingMessage, response: import('http').ServerResponse): void {
        const range = request.headers.range;
        fetch(upstream, { headers: range ? { Range: range } : {} })
            .then(async (answer) => {
                if (!answer.ok && answer.status !== 206) {
                    response.writeHead(answer.status).end();
                    return;
                }
                const headers: Record<string, string> = {
                    'Content-Type': answer.headers.get('content-type') ?? 'audio/mp4',
                    'Accept-Ranges': 'bytes',
                };
                for (const name of ['content-length', 'content-range']) {
                    const value = answer.headers.get(name);
                    if (value) headers[name] = value;
                }
                response.writeHead(answer.status, headers);
                if (!answer.body) {
                    response.end();
                    return;
                }
                for await (const chunk of answer.body) response.write(chunk);
                response.end();
            })
            .catch(() => response.writeHead(502).end());
    }

    /** for quitting: the port and the cache are the only things held */
    public close(): void {
        this.server?.close();
        this.server = null;
        this.base = '';
    }
}

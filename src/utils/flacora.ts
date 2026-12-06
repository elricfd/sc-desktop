import { chmodSync, existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/**
 * Flacora extensions: a command-line downloader plus `extension.json`.
 *
 * Flacora (github.com/spotbye/Flacora) is an extension host, not a downloader. Each extension is
 * a binary that takes a link and writes the track itself; the manifest says how to call it. Its
 * downloaders work without an account because they use the services' own public endpoints, which
 * is the whole point here: SoundCloud will only serve a Go+ stream to a Go+ account, so a DRM
 * track is fetched from the service that has the release instead of from SoundCloud.
 *
 * This module mirrors Flacora's side of the contract, so an installed Flacora extension runs
 * unchanged: `args` with `{url}`/`{output}`/`{value}`, `FLACORA_EVENTS=1` for the `@flacora`
 * lines, and the same refusals (see `parseManifest`).
 */

export type Kind = 'downloader' | 'resolver' | 'lyrics' | 'metadata';

export interface Choice {
    value: string;
    label?: string;
}

export interface ExtOption {
    key: string;
    label?: string;
    choices: Choice[];
    /** value of the default choice; the first one when absent */
    default?: string;
    args: string[];
}

export interface Manifest {
    id: string;
    name: string;
    version: string;
    kind: Kind;
    args: string[];
    /** services whose links this extension downloads; downloaders only */
    hosts: string[];
    services: string[];
    /** platform key (`linux-x64`) to executable inside the extension folder */
    executable: Record<string, string>;
    options: ExtOption[];
    env: Record<string, string>;
    requires: string[];
    /** needs the shared browser profile (CloakBrowser), exported as CLOAKBROWSER_HOME */
    browser: boolean;
}

export interface Fill {
    url: string;
    file: string;
    output: string;
    data: string;
    browser: string;
}

/** Flacora's own order: safest-known first, everything else by name after these */
const RANK = ['flacdownloader', 'odskyler', 'cyan-dl', 'lucida', 'doubledouble', 'monochrome', 'zarz'];

export function rank(id: string): number {
    const index = RANK.indexOf(id);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

const KINDS: Kind[] = ['downloader', 'resolver', 'lyrics', 'metadata'];
const COMPONENTS = ['url', 'file', 'output', 'data', 'browser', 'value'];

/** an id that is a plain folder name: no separators, no traversal, nothing to quote */
export function validId(id: unknown): id is string {
    return typeof id === 'string' && id.length > 0 && id.length <= 48 && /^[a-z0-9_-]+$/.test(id);
}

/** executable paths stay inside the extension folder: `..` or an absolute path would escape it */
export function safeRelativePath(value: unknown): value is string {
    if (typeof value !== 'string' || !value || /^[\\/]/.test(value) || value.includes(':')) return false;
    return value.split(/[\\/]/).every((part) => part.length > 0 && part !== '..' && part !== '.');
}

/** `https://host/path` only: links end up on an extension's command line and in the app's views */
export function httpsUrl(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value.trim());
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
        return url.href;
    } catch {
        return null;
    }
}

/** host of a link, lowercase, for matching against a manifest's `hosts` */
export function urlHost(value: string): string | null {
    try {
        const host = new URL(value).hostname.toLowerCase();
        return host.includes('.') ? host : null;
    } catch {
        return null;
    }
}

/** `hosts` entry matches itself and its subdomains (music.amazon.com vs amazon.com) */
export function hostMatches(hosts: readonly string[], host: string): boolean {
    const target = host.toLowerCase();
    return hosts.some((entry) => {
        const suffix = entry.toLowerCase();
        return target === suffix || target.endsWith(`.${suffix}`);
    });
}

/** `extension.json` as Flacora accepts it; throws with a readable reason otherwise */
export function parseManifest(json: string): Manifest {
    let raw: unknown;
    try {
        raw = JSON.parse(json);
    } catch (error) {
        throw new Error(`extension.json is not JSON: ${(error as Error).message}`);
    }
    const manifest = raw as Partial<Manifest>;
    if (!validId(manifest.id)) throw new Error(`Invalid extension id: ${JSON.stringify(manifest.id)}`);
    if (typeof manifest.name !== 'string' || !manifest.name.trim()) throw new Error('extension.json has no name');

    const kind = (manifest.kind ?? 'downloader') as Kind;
    if (!KINDS.includes(kind)) throw new Error(`extension.json has an unknown kind: ${kind}`);

    const args = Array.isArray(manifest.args) ? manifest.args.filter((a): a is string => typeof a === 'string') : [];
    const hosts = Array.isArray(manifest.hosts)
        ? manifest.hosts
              .filter((h): h is string => typeof h === 'string')
              .map((h) => h.trim())
              .filter((h) => h.length > 0 && !h.startsWith('.') && !h.endsWith('.') && h.includes('.'))
        : [];
    const services = Array.isArray(manifest.services)
        ? manifest.services.filter((s): s is string => typeof s === 'string')
        : [];

    // metadata and lyrics extensions get a downloaded file (`{file}`), the rest get the link
    const lookup = kind === 'lyrics' || kind === 'metadata';
    if (!lookup && hosts.length === 0) throw new Error('extension.json lists no hosts');
    if (!args.some((arg) => arg.includes(lookup ? '{file}' : '{url}'))) {
        throw new Error(`extension.json args never pass ${lookup ? '{file}' : '{url}'}`);
    }

    const executable: Record<string, string> = {};
    for (const [platform, path] of Object.entries(manifest.executable ?? {})) {
        if (!safeRelativePath(path)) throw new Error(`extension.json executable must stay inside: ${path}`);
        executable[platform] = path;
    }

    const options: ExtOption[] = [];
    for (const option of Array.isArray(manifest.options) ? manifest.options : []) {
        const choices = Array.isArray(option?.choices) ? option.choices : [];
        if (typeof option?.key !== 'string' || !option.key.trim()) throw new Error('extension.json option has no key');
        if (options.some((seen) => seen.key === option.key)) throw new Error(`extension.json repeats option ${option.key}`);
        if (choices.length === 0) throw new Error(`extension.json option ${option.key} has no choices`);
        options.push({
            key: option.key,
            label: option.label,
            choices: choices.filter((c: Choice) => typeof c?.value === 'string'),
            default: typeof option.default === 'string' ? option.default : undefined,
            args: Array.isArray(option.args) ? option.args.filter((a: unknown): a is string => typeof a === 'string') : [],
        });
    }

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(manifest.env ?? {})) {
        if (typeof value === 'string') env[key] = value;
    }

    return {
        id: manifest.id,
        name: manifest.name.trim(),
        version: typeof manifest.version === 'string' ? manifest.version : '',
        kind,
        args,
        hosts,
        services,
        executable,
        options,
        env,
        requires: Array.isArray(manifest.requires)
            ? manifest.requires.filter((r): r is string => typeof r === 'string')
            : [],
        browser: manifest.browser === true,
    };
}

/** Flacora's platform keys, e.g. `linux-x64` */
export function platformKey(platform = process.platform, arch = process.arch): string {
    const os = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : 'linux';
    return `${os}-${arch === 'arm64' ? 'arm64' : 'x64'}`;
}

/** absolute path of the extension's binary for this machine, if it ships one */
export function executableFor(
    manifest: Manifest,
    folder: string,
    platform = process.platform,
    arch = process.arch,
): string | null {
    const name = manifest.executable[platformKey(platform, arch)];
    if (!name) return null;
    const path = join(folder, name);
    return existsSync(path) ? path : null;
}

/** one pass, so a link containing `{output}` stays literal; unknown placeholders are kept */
export function fillIn(template: string, fill: Fill, value?: string): string {
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
        if (!COMPONENTS.includes(name)) return match;
        if (name === 'value') return value ?? match;
        return fill[name as keyof Fill];
    });
}

/** the manifest's args, then each picked option's args (`{value}` inside them) */
export function commandArgs(manifest: Manifest, fill: Fill, picks: number[]): string[] {
    const args = manifest.args.map((arg) => fillIn(arg, fill));
    manifest.options.forEach((option, index) => {
        const pick = option.choices[picks[index] ?? defaultPick(option)];
        const value = pick?.value;
        // no choice this option can take: leave its args out rather than pass a bare flag
        if (value === undefined) return;
        args.push(...option.args.map((arg) => fillIn(arg, fill, value)));
    });
    return args;
}

export function defaultPick(option: ExtOption): number {
    if (option.default !== undefined) {
        const index = option.choices.findIndex((choice) => choice.value === option.default);
        if (index !== -1) return index;
    }
    return 0;
}

/** environment for one run: the manifest's own, plus the two Flacora always sets */
export function commandEnv(manifest: Manifest, fill: Fill): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(manifest.env)) env[key] = fillIn(value, fill);
    // after the manifest's own: Flacora reserves this switch, so it is never the extension's to set
    env.FLACORA_EVENTS = '1';
    if (manifest.browser && !Object.keys(env).some((key) => key.toLowerCase() === 'cloakbrowser_home')) {
        env.CLOAKBROWSER_HOME = fill.browser;
    }
    return env;
}

export type Event =
    | { event: 'track'; title: string; artist: string; album: string; cover: string | null }
    | { event: 'quality'; text: string }
    | { event: 'stage'; text: string }
    /** 0..1 */
    | { event: 'progress'; value: number }
    | { event: 'saved'; path: string }
    | { event: 'links'; links: { service: string; url: string }[] };

const PREFIX = '@flacora ';

/** one `@flacora {"event":...}` line, or null for a log line */
export function parseEvent(line: string): Event | null {
    if (!line.startsWith(PREFIX)) return null;
    let raw: Record<string, unknown>;
    try {
        raw = JSON.parse(line.slice(PREFIX.length)) as Record<string, unknown>;
    } catch {
        return null;
    }
    const text = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string).trim() : '');
    const filled = (key: string) => text(key) || null;

    switch (raw.event) {
        case 'track':
            return {
                event: 'track',
                title: text('title'),
                artist: text('artist'),
                album: text('album'),
                cover: httpsUrl(raw.cover),
            };
        case 'quality': {
            const value = filled('text');
            return value ? { event: 'quality', text: value } : null;
        }
        case 'stage': {
            const value = filled('text');
            return value ? { event: 'stage', text: value } : null;
        }
        case 'progress': {
            const value = typeof raw.value === 'number' && Number.isFinite(raw.value) ? raw.value : null;
            return value === null ? null : { event: 'progress', value: Math.min(1, Math.max(0, value)) };
        }
        case 'saved': {
            const path = filled('path');
            return path ? { event: 'saved', path } : null;
        }
        case 'links': {
            const links: { service: string; url: string }[] = [];
            for (const [service, url] of Object.entries((raw.links ?? {}) as Record<string, unknown>)) {
                const https = httpsUrl(url);
                if (https) links.push({ service, url: https });
            }
            return links.length ? { event: 'links', links } : null;
        }
        default:
            return null;
    }
}

/** extensions without events still say `Saved <path>`; used only when no `saved` event arrived */
export function savedLine(line: string): string | null {
    if (!line.startsWith('Saved ')) return null;
    const rest = line.slice('Saved '.length).trim();
    const path = rest.endsWith(')') ? (rest.split(' (')[0] ?? rest).trim() : rest;
    return path || null;
}

/** the extension's own failure, as its log spells it */
export function errorLine(line: string): string | null {
    return line.startsWith('Error: ') ? line.slice('Error: '.length).trim() || null : null;
}

/**
 * Flacora's data layout: `extensions/<id>`, `data/<id>`, `cloakbrowser`.
 *
 * The same layout is used whether the folder is Flacora's or the app's own, so an existing Flacora
 * install is used as is — its extensions, their sessions, and the ~700 MB browser the
 * browser-driven ones download on first run, instead of a second copy of each.
 */
export interface Paths {
    root: string;
    extensions: string;
    data: (id: string) => string;
    browser: string;
}

export function paths(root: string): Paths {
    return {
        root,
        extensions: join(root, 'extensions'),
        data: (id) => join(root, 'data', id),
        browser: join(root, 'cloakbrowser'),
    };
}

/** Flacora's own data folder, as `store.rs` finds it; `FLACORA_HOME` first, like Flacora */
export function flacoraHome(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | null {
    if (env.FLACORA_HOME) return env.FLACORA_HOME;
    if (platform === 'win32') return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Flacora') : null;
    if (platform === 'darwin') return env.HOME ? join(env.HOME, 'Library/Application Support/Flacora') : null;
    const data = env.XDG_DATA_HOME || (env.HOME ? join(env.HOME, '.local/share') : '');
    return data ? join(data, 'flacora') : null;
}

/** the setting, else Flacora's folder if Flacora has been run, else the app's own */
export function pickRoot(configured: unknown, own: string, home = flacoraHome()): string {
    const value = typeof configured === 'string' ? configured.trim() : '';
    if (value) return value;
    if (home && existsSync(join(home, 'extensions'))) return home;
    return own;
}

export interface Installed {
    manifest: Manifest;
    folder: string;
    binary: string;
}

/** downloaders that claim this link, best first */
export function pickDownloaders(installed: readonly Installed[], url: string): Installed[] {
    const host = urlHost(url);
    if (!host) return [];
    return installed
        .filter(({ manifest }) => manifest.kind === 'downloader' && hostMatches(manifest.hosts, host))
        .sort((a, b) => rank(a.manifest.id) - rank(b.manifest.id) || a.manifest.name.localeCompare(b.manifest.name));
}

/** every `extension.json` under `dir`, one folder each; unreadable ones are skipped */
export function readExtensions(dir: string): { installed: Installed[]; rejected: string[] } {
    const installed: Installed[] = [];
    const rejected: string[] = [];
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch {
        return { installed, rejected };
    }
    for (const entry of entries) {
        const folder = join(dir, entry);
        const file = join(folder, 'extension.json');
        if (!existsSync(file)) continue;
        try {
            const manifest = parseManifest(readFileSync(file, 'utf8'));
            const binary = executableFor(manifest, folder);
            if (!binary) {
                rejected.push(`${manifest.name}: no build for ${platformKey()}`);
                continue;
            }
            // a folder copied out of a ZIP by hand has no exec bit: spawn would fail with EACCES
            if (process.platform !== 'win32' && !(statSync(binary).mode & 0o100)) chmodSync(binary, 0o755);
            installed.push({ manifest, folder, binary });
        } catch (error) {
            rejected.push(`${entry}: ${(error as Error).message}`);
        }
    }
    return { installed, rejected };
}

import { spawn, type ChildProcess } from 'child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { basename, delimiter, isAbsolute, join, relative } from 'path';
import { createInterface } from 'readline';
import {
    commandArgs,
    commandEnv,
    defaultPick,
    errorLine,
    type Installed,
    type Manifest,
    parseEvent,
    type Paths,
    paths,
    pickRoot,
    readExtensions,
    savedLine,
} from '../utils/flacora';
import { installPackage } from '../utils/fext';
import type { Source } from '../utils/lossless';
import { searchDirs } from '../utils/ytdlp';

/**
 * One Flacora extension, one link, one file.
 *
 * The extension is handed a folder of its own and writes into it; what it leaves there is the
 * track. It named the path itself (`saved` event, or a `Saved ...` line for older ones), so the
 * only file taken is one inside that folder — the app never moves a path the extension invented
 * from the rest of the disk.
 */

const AUDIO = /\.(flac|mp3|m4a|opus|wav|aiff?)$/i;

export interface RunOptions {
    /** Flacora's layout: the extension's data folder and the shared browser come from here */
    paths: Paths;
    /** where the staging folder goes; the system temp folder by default */
    temp?: string;
    /** `hires` asks for 24-bit where the extension offers it; CD (16-bit) otherwise */
    quality?: 'cd' | 'hires';
    /** stops the run early; the process is killed, not just ignored */
    cancelled?: () => boolean;
    /** the process running, for the caller's cancel button */
    onChild?: (child: ChildProcess) => void;
    /** 0..1, as the extension reports it */
    onProgress?: (value: number) => void;
    /** a line worth showing instead of bytes: `decrypting`, `tagging` */
    onStage?: (text: string) => void;
}

/**
 * Option choices for a run: each option's default, except quality when hi-res is asked for.
 *
 * Every downloader shipped so far defaults to `cd`; the hi-res choice is `hires` (flacdownloader,
 * zarz) or `best` (cyan-dl). Measured on one Go+ track: Amazon via lucida and zarz gave 24/44.1,
 * Tidal via flacdownloader gave 16/44.1 on `cd`.
 */
export function picks(manifest: Manifest, quality: 'cd' | 'hires'): number[] {
    return manifest.options.map((option) => {
        if (quality !== 'hires' || option.key !== 'quality') return defaultPick(option);
        const index = option.choices.findIndex((choice) => choice.value === 'hires' || choice.value === 'best');
        return index === -1 ? defaultPick(option) : index;
    });
}

export interface RunResult {
    /** file inside the staging folder, or '' when the extension wrote nothing usable */
    file: string;
    /** what the extension said went wrong, if anything */
    error: string;
    /** delete the staging folder: `file` is only there until this runs */
    cleanup: () => void;
}

export async function runExtension(source: Source, options: RunOptions): Promise<RunResult> {
    const parent = options.temp ?? tmpdir();
    mkdirSync(parent, { recursive: true });
    const temp = mkdtempSync(join(parent, 'sc-desktop-flacora-'));
    const cleanup = () => rmSync(temp, { recursive: true, force: true });
    const { manifest, binary } = source.installed;
    // kept across updates and runs: sessions and browser profiles live here
    const data = options.paths.data(manifest.id);
    mkdirSync(data, { recursive: true });
    const fill = { url: source.url, file: '', output: temp, data, browser: options.paths.browser };
    const args = commandArgs(manifest, fill, picks(manifest, options.quality ?? 'cd'));
    const env = commandEnv(manifest, fill);
    // ffmpeg-using extensions look for Flacora's own ffmpeg under FLACORA_HOME before PATH
    if (manifest.requires.includes('ffmpeg')) env.FLACORA_HOME = options.paths.root;

    // every path it reports: an extension that also fetches lyrics saves the .lrc after the audio
    const saved: string[] = [];
    let error = '';
    try {
        await new Promise<void>((resolve) => {
            const child = spawn(binary, args, {
                // inside the throwaway folder, so a relative write lands there too
                cwd: temp,
                env: { ...process.env, PATH: searchDirs().join(delimiter), ...env },
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
            });
            options.onChild?.(child);

            createInterface({ input: child.stdout }).on('line', (line) => {
                const event = parseEvent(line);
                if (event?.event === 'saved') saved.push(event.path);
                else if (event?.event === 'progress') options.onProgress?.(event.value);
                else if (event?.event === 'stage') options.onStage?.(event.text);
                else {
                    // extensions without events still print the path they wrote
                    const plain = savedLine(line);
                    if (plain) saved.push(plain);
                    else error = errorLine(line) ?? error;
                }
            });
            createInterface({ input: child.stderr }).on('line', (line) => {
                error = errorLine(line) ?? error;
            });

            child.on('error', (failure) => {
                error = failure.message;
                resolve();
            });
            child.on('close', () => resolve());
        });

        if (options.cancelled?.()) return { file: '', error, cleanup };

        // relative paths are relative to the folder it was started in
        const inside = (path: string) => {
            const full = path && !isAbsolute(path) ? join(temp, path) : path;
            const rest = relative(temp, full);
            return rest && !rest.startsWith('..') && !isAbsolute(rest) ? full : '';
        };
        const named = saved
            .map(inside)
            .find((path) => AUDIO.test(path) && statSync(path, { throwIfNoEntry: false })?.isFile());
        const found =
            named ||
            readdirSync(temp, { recursive: true, encoding: 'utf8' })
                .filter((entry) => AUDIO.test(entry))
                .map((entry) => join(temp, entry))
                .find((path) => statSync(path, { throwIfNoEntry: false })?.isFile());

        if (!found) return { file: '', error: error || 'the extension wrote no audio file', cleanup };
        return { file: found, error: '', cleanup };
    } catch (failure) {
        return { file: '', error: (failure as Error).message, cleanup };
    }
}

/**
 * Installed extensions, as both the download path and the player see them.
 *
 * Re-read only when the folder changes or a package is installed: a scan stats every binary.
 */
export class Extensions {
    private cache: { root: string; list: Installed[] } | null = null;

    /** `own` is the app's fallback root; `configured` reads the setting each time */
    constructor(
        private configured: () => unknown,
        private own: string,
    ) {}

    public paths(): Paths {
        return paths(pickRoot(this.configured(), this.own));
    }

    public installed(): Installed[] {
        const layout = this.paths();
        if (this.cache?.root !== layout.root) {
            const { installed, rejected } = readExtensions(layout.extensions);
            // a broken manifest is silence otherwise: say which one, and carry on without it
            for (const reason of rejected) console.warn(`Flacora extension skipped — ${reason}`);
            this.cache = { root: layout.root, list: installed };
        }
        return this.cache.list;
    }

    /** `.fext` (or legacy ZIP) packages, as dropped on Flacora; returns what was installed */
    public install(files: string[]): { installed: string[]; failed: string[] } {
        const target = this.paths().extensions;
        const installed: string[] = [];
        const failed: string[] = [];
        for (const file of files) {
            try {
                installed.push(installPackage(file, target).manifest.name);
            } catch (error) {
                failed.push(`${basename(file)}: ${(error as Error).message}`);
            }
        }
        this.cache = null;
        return { installed, failed };
    }
}

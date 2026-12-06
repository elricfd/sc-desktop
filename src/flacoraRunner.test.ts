import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { picks, runExtension } from './downloads/flacoraRunner';
import { type Installed, parseManifest, paths } from './utils/flacora';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** a shell-script extension; `body` gets the link as $1 and the output folder as $3 */
function fake(body: string, extra: object = {}): { installed: Installed; root: string } {
    const root = mkdtempSync(join(tmpdir(), 'runner-test-'));
    dirs.push(root);
    const folder = join(root, 'extensions', 'fake');
    mkdirSync(folder, { recursive: true });
    const binary = join(folder, 'fake.sh');
    writeFileSync(binary, `#!/bin/sh\n${body}\n`);
    chmodSync(binary, 0o755);
    const manifest = parseManifest(
        JSON.stringify({ id: 'fake', name: 'Fake', args: ['{url}', '--output', '{output}'], hosts: ['tidal.com'], ...extra }),
    );
    return { installed: { manifest, folder, binary }, root };
}

const source = (installed: Installed) => ({ url: 'https://tidal.com/track/1', service: 'Tidal', installed });

describe.skipIf(process.platform === 'win32')('runExtension', () => {
    it('takes the audio, not the lyrics saved after it (doubledouble does exactly this)', async () => {
        const { installed, root } = fake(
            'printf flac > "$3/A.flac"; printf lrc > "$3/A.lrc"\n' +
                'echo "@flacora {\\"event\\":\\"saved\\",\\"path\\":\\"$3/A.flac\\"}"\n' +
                'echo "@flacora {\\"event\\":\\"saved\\",\\"path\\":\\"$3/A.lrc\\"}"',
        );
        const run = await runExtension(source(installed), { paths: paths(root), temp: root });
        expect(run.file.endsWith('A.flac')).toBe(true);
        expect(readFileSync(run.file, 'utf8')).toBe('flac');
        run.cleanup();
    });

    it('never takes a path outside its own folder, whatever the extension claims', async () => {
        const { installed, root } = fake('echo "@flacora {\\"event\\":\\"saved\\",\\"path\\":\\"/etc/passwd\\"}"');
        const run = await runExtension(source(installed), { paths: paths(root), temp: root });
        expect(run.file).toBe('');
        run.cleanup();
    });

    it('reports the extension’s own error line', async () => {
        const { installed, root } = fake('echo "Error: Token request failed (HTTP 502 Bad Gateway)"; exit 1');
        const run = await runExtension(source(installed), { paths: paths(root), temp: root });
        expect(run).toMatchObject({ file: '', error: 'Token request failed (HTTP 502 Bad Gateway)' });
        run.cleanup();
    });

    it('gives the extension its own data folder and the shared browser, as Flacora does', async () => {
        const { installed, root } = fake('printf "%s|%s" "$FAKE_HOME" "$CLOAKBROWSER_HOME" > "$3/env.flac"', {
            env: { FAKE_HOME: '{data}' },
            browser: true,
        });
        const run = await runExtension(source(installed), { paths: paths(root), temp: root });
        expect(readFileSync(run.file, 'utf8')).toBe(`${join(root, 'data', 'fake')}|${join(root, 'cloakbrowser')}`);
        run.cleanup();
    });
});

describe('picks', () => {
    const manifest = (choices: string[]) =>
        parseManifest(
            JSON.stringify({
                id: 'q',
                name: 'Q',
                args: ['{url}'],
                hosts: ['tidal.com'],
                options: [
                    { key: 'quality', default: 'cd', choices: choices.map((value) => ({ value })), args: ['--quality', '{value}'] },
                    { key: 'region', default: 'eu', choices: [{ value: 'us' }, { value: 'eu' }], args: ['--region', '{value}'] },
                ],
            }),
        );

    it('keeps every default on CD', () => {
        expect(picks(manifest(['cd', 'hires']), 'cd')).toEqual([0, 1]);
    });

    it('takes hires or best when hi-res is asked for, and leaves other options alone', () => {
        expect(picks(manifest(['cd', 'hires']), 'hires')).toEqual([1, 1]);
        expect(picks(manifest(['cd', 'best']), 'hires')).toEqual([1, 1]);
        expect(picks(manifest(['cd']), 'hires')).toEqual([0, 1]);
    });
});

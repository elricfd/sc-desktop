import { createCipheriv } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { deflateRawSync } from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { installPackage, openPackage, readZip } from './utils/fext';
import { flacoraHome, paths, pickRoot, platformKey, readExtensions } from './utils/flacora';

/** a ZIP the way the packager writes one: deflate, unix modes in the external attributes */
function zip(files: { name: string; data: string; mode?: number }[]): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const file of files) {
        const raw = Buffer.from(file.data);
        const packed = deflateRawSync(raw);
        const name = Buffer.from(file.name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(((file.mode ?? 0o644) << 16) >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        locals.push(local, name, packed);
        centrals.push(central, name);
        offset += 30 + name.length + packed.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

/** sealed exactly as Flacora's store.rs opens it */
function seal(plain: Buffer): Buffer {
    const header = Buffer.from('FEXT\x01', 'latin1');
    const nonce = Buffer.alloc(12, 7);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from('Flacora extension package key v1'), nonce);
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([header, nonce, body, cipher.getAuthTag()]);
}

const manifest = JSON.stringify({
    id: 'tester',
    name: 'Tester',
    version: '1.0.0',
    args: ['{url}', '--output', '{output}'],
    hosts: ['tidal.com'],
    executable: { [platformKey()]: 'bin/tester' },
});

const dirs: string[] = [];
const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'fext-test-'));
    dirs.push(dir);
    return dir;
};
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('openPackage', () => {
    it('opens a sealed package to its ZIP', () => {
        const plain = zip([{ name: 'extension.json', data: manifest }]);
        expect(openPackage(seal(plain)).equals(plain)).toBe(true);
    });

    it('passes a plain ZIP through: Flacora still takes the legacy format', () => {
        const plain = zip([{ name: 'extension.json', data: manifest }]);
        expect(openPackage(plain)).toBe(plain);
    });

    it('refuses a package that was changed after sealing', () => {
        const sealed = seal(zip([{ name: 'extension.json', data: manifest }]));
        sealed[40] ^= 1;
        expect(() => openPackage(sealed)).toThrow(/decrypt/);
    });

    it('refuses a format version it does not know', () => {
        const sealed = seal(zip([{ name: 'extension.json', data: manifest }]));
        sealed[4] = 2;
        expect(() => openPackage(sealed)).toThrow(/version/);
    });
});

describe('readZip', () => {
    it('reads names, contents and unix modes', () => {
        const [entry] = readZip(zip([{ name: 'bin/tester', data: '#!/bin/sh', mode: 0o755 }]));
        expect(entry).toMatchObject({ name: 'bin/tester', mode: 0o755 });
        expect(entry.data.toString()).toBe('#!/bin/sh');
    });

    it('refuses a path that would leave the extension folder', () => {
        expect(() => readZip(zip([{ name: '../escape', data: 'x' }]))).toThrow(/Unsafe/);
        expect(() => readZip(zip([{ name: '/etc/passwd', data: 'x' }]))).toThrow(/Unsafe/);
    });

    it('refuses something that is not a ZIP', () => {
        expect(() => readZip(Buffer.from('not a zip at all, not even close'))).toThrow(/not a Flacora/);
    });
});

describe('installPackage', () => {
    it('unpacks into extensions/<id> and makes the binary executable', () => {
        const dir = temp();
        const file = join(dir, 'tester-1.0.0.fext');
        writeFileSync(file, seal(zip([{ name: 'extension.json', data: manifest }, { name: 'bin/tester', data: '#!/bin/sh' }])));
        const installed = installPackage(file, join(dir, 'extensions'));
        expect(installed.folder).toBe(join(dir, 'extensions', 'tester'));
        if (process.platform !== 'win32') expect(statSync(installed.binary).mode & 0o111).toBeTruthy();
        expect(readExtensions(join(dir, 'extensions')).installed.map((entry) => entry.manifest.id)).toEqual(['tester']);
    });

    it('replaces an older version in place', () => {
        const dir = temp();
        const file = join(dir, 'tester.fext');
        const pack = (body: string) =>
            writeFileSync(file, seal(zip([{ name: 'extension.json', data: manifest }, { name: 'bin/tester', data: body }])));
        pack('old');
        installPackage(file, join(dir, 'extensions'));
        pack('new');
        const installed = installPackage(file, join(dir, 'extensions'));
        expect(readFileSync(installed.binary, 'utf8')).toBe('new');
    });

    it('leaves nothing behind when the package has no build for this machine', () => {
        const dir = temp();
        const file = join(dir, 'tester.fext');
        writeFileSync(file, seal(zip([{ name: 'extension.json', data: manifest }])));
        expect(() => installPackage(file, join(dir, 'extensions'))).toThrow(/no build/);
        expect(existsSync(join(dir, 'extensions', 'tester'))).toBe(false);
    });
});

describe('where extensions live', () => {
    it('finds Flacora’s own folder the way store.rs does', () => {
        expect(flacoraHome({ HOME: '/h' }, 'linux')).toBe('/h/.local/share/flacora');
        expect(flacoraHome({ HOME: '/h', XDG_DATA_HOME: '/x' }, 'linux')).toBe('/x/flacora');
        expect(flacoraHome({ HOME: '/h' }, 'darwin')).toBe('/h/Library/Application Support/Flacora');
        expect(flacoraHome({ FLACORA_HOME: '/f', HOME: '/h' }, 'linux')).toBe('/f');
    });

    it('uses the setting, then Flacora’s folder once Flacora has extensions, then the app’s own', () => {
        const flacora = temp();
        expect(pickRoot('/chosen', '/own', flacora)).toBe('/chosen');
        expect(pickRoot('', '/own', flacora)).toBe('/own');
        mkdirSync(join(flacora, 'extensions'));
        expect(pickRoot('', '/own', flacora)).toBe(flacora);
    });

    it('keeps data and the browser apart from the extensions, as Flacora does', () => {
        const layout = paths('/root');
        expect(layout.extensions).toBe('/root/extensions');
        expect(layout.data('lucida')).toBe('/root/data/lucida');
        expect(layout.browser).toBe('/root/cloakbrowser');
    });
});

import { createDecipheriv } from 'crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { inflateRawSync } from 'zlib';
import { executableFor, type Installed, parseManifest, safeRelativePath } from './flacora';

/**
 * Flacora's `.fext` package: `FEXT\x01`, a 12-byte nonce, then a ZIP sealed with AES-256-GCM.
 *
 * The key is a constant in Flacora's source (`store.rs`, "shared with the packager for offline
 * installation"), with the 5-byte header as associated data. It keeps a package from being opened
 * by an unzip tool, nothing more; decrypting here is what Flacora's own installer does.
 */
const HEADER = Buffer.from('FEXT\x01', 'latin1');
const KEY = Buffer.from('Flacora extension package key v1');
const TAG = 16;
const MAX_ENTRIES = 256;
const MAX_BYTES = 256 * 1024 * 1024;

/** a package as Flacora seals it, or a plain ZIP (Flacora's legacy format), as ZIP bytes */
export function openPackage(bytes: Buffer): Buffer {
    if (bytes.subarray(0, 4).toString('latin1') !== 'FEXT') return bytes;
    if (bytes[4] !== HEADER[4]) throw new Error('This package uses an unsupported format version');
    if (bytes.length < HEADER.length + 12 + TAG) throw new Error('This package is truncated');
    if (bytes.length > MAX_BYTES + HEADER.length + 12 + TAG) throw new Error('This package is too large');

    const nonce = bytes.subarray(5, 17);
    const sealed = bytes.subarray(17, bytes.length - TAG);
    const decipher = createDecipheriv('aes-256-gcm', KEY, nonce);
    decipher.setAAD(HEADER);
    decipher.setAuthTag(bytes.subarray(bytes.length - TAG));
    try {
        return Buffer.concat([decipher.update(sealed), decipher.final()]);
    } catch {
        throw new Error('Could not decrypt this package. It may be damaged.');
    }
}

export interface Entry {
    name: string;
    data: Buffer;
    /** unix permission bits, when the archive recorded them */
    mode: number;
}

/**
 * Files in a ZIP, from its central directory. Store and deflate only, no ZIP64: that is all the
 * packager writes, and anything else is refused rather than half-read.
 */
export function readZip(zip: Buffer): Entry[] {
    // end-of-central-directory record: last 22 bytes, plus a comment of up to 64 KiB
    let end = -1;
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
        if (zip.readUInt32LE(i) === 0x06054b50) {
            end = i;
            break;
        }
    }
    if (end === -1) throw new Error('This is not a Flacora extension package');

    const count = zip.readUInt16LE(end + 10);
    if (count > MAX_ENTRIES) throw new Error('This package contains too many files');
    let at = zip.readUInt32LE(end + 16);
    let total = 0;
    const entries: Entry[] = [];

    for (let i = 0; i < count; i++) {
        if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged package directory');
        const method = zip.readUInt16LE(at + 10);
        const packed = zip.readUInt32LE(at + 20);
        const size = zip.readUInt32LE(at + 24);
        const nameLength = zip.readUInt16LE(at + 28);
        const extraLength = zip.readUInt16LE(at + 30);
        const commentLength = zip.readUInt16LE(at + 32);
        const external = zip.readUInt32LE(at + 38);
        const local = zip.readUInt32LE(at + 42);
        const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
        at += 46 + nameLength + extraLength + commentLength;

        if (packed === 0xffffffff || size === 0xffffffff) throw new Error('ZIP64 packages are not supported');
        total += size;
        if (total > MAX_BYTES) throw new Error('This package unpacks past the size limit');
        if (name.endsWith('/')) continue;
        if (!safeRelativePath(name)) throw new Error(`Unsafe path in package: ${name}`);

        if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error('Damaged package entry');
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const raw = zip.subarray(start, start + packed);
        const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : null;
        if (!data) throw new Error(`Unsupported compression in ${name}`);
        if (data.length !== size) throw new Error(`Size mismatch in ${name}`);
        entries.push({ name, data, mode: (external >>> 16) & 0o777 });
    }
    return entries;
}

/**
 * Installs a package into `extensions/<id>`, replacing an older version.
 *
 * Unpacked beside the target first and renamed into place, so a failed install leaves the old
 * one working. Only this machine's binary is checked for, and it is made executable: packages
 * from Windows-built ZIPs carry no permission bits.
 */
export function installPackage(file: string, extensionsDir: string): Installed {
    const entries = readZip(openPackage(readFileSync(file)));
    const manifestEntry = entries.find((entry) => entry.name === 'extension.json');
    if (!manifestEntry) throw new Error('This package has no extension.json');
    const manifest = parseManifest(manifestEntry.data.toString('utf8'));

    mkdirSync(extensionsDir, { recursive: true });
    // a dot keeps `readExtensions` from taking the half-written folder for an extension
    const staging = join(extensionsDir, `.import-${manifest.id}-${process.pid}-${Date.now()}`);
    const target = join(extensionsDir, manifest.id);
    try {
        for (const entry of entries) {
            const path = join(staging, entry.name);
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, entry.data, { mode: entry.mode || 0o644 });
        }
        const binary = executableFor(manifest, staging);
        if (!binary) throw new Error(`${manifest.name} has no build for this machine`);
        chmodSync(binary, 0o755);

        if (existsSync(target)) rmSync(target, { recursive: true, force: true });
        renameSync(staging, target);
    } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        throw error;
    }
    return { manifest, folder: target, binary: executableFor(manifest, target) as string };
}

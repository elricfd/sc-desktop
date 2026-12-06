import { describe, expect, it } from 'vitest';
import { NOTICE_INTERVAL, RUST_RELEASES, noticeDue, rustAsset, rustDownload } from './utils/rustNotice';

const dl = (tag: string, name: string) => `${RUST_RELEASES}/download/${tag}/${name}`;
const release = (tag: string, names: string[], extra = {}) => ({
    tag_name: tag,
    draft: false,
    assets: names.map((name) => ({ name, browser_download_url: dl(tag, name) })),
    ...extra,
});

describe('rustAsset', () => {
    it('picks the installer each platform has', () => {
        expect(rustAsset('win32', 'x64')).toBe('windows-x86_64-setup.exe');
        expect(rustAsset('win32', 'arm64')).toBe('windows-x86_64-setup.exe');
        expect(rustAsset('darwin', 'arm64')).toBe('macos-aarch64.dmg');
        expect(rustAsset('linux', 'x64')).toBe('linux-x86_64.AppImage');
    });

    it('offers the Apple Silicon build to an x64 Electron under Rosetta, nothing to an Intel Mac or ARM Linux', () => {
        expect(rustAsset('darwin', 'x64', true)).toBe('macos-aarch64.dmg');
        expect(rustAsset('darwin', 'x64')).toBeNull();
        expect(rustAsset('linux', 'arm64')).toBeNull();
    });
});

describe('rustDownload', () => {
    const feed = [
        release('v2.2.0', ['soundcloud-2.2.0-installer-win.exe', 'latest.yml']),
        release('rust-v0.1.10', ['soundcloud-rust-0.1.10-windows-x86_64-setup.exe']),
        release('rust-v0.1.9', [
            'soundcloud-rust-0.1.9-windows-x86_64-setup.exe',
            'soundcloud-rust-0.1.9-macos-aarch64.dmg',
        ]),
        release('rust-v0.2.0', ['soundcloud-rust-0.2.0-windows-x86_64-setup.exe'], { draft: true }),
    ];

    it('takes the newest rust-v release by version, not by string, skipping drafts and Electron releases', () => {
        expect(rustDownload(feed, 'windows-x86_64-setup.exe')).toBe(
            dl('rust-v0.1.10', 'soundcloud-rust-0.1.10-windows-x86_64-setup.exe'),
        );
    });

    it('falls back to an older release that has the file, and to null when none does', () => {
        expect(rustDownload(feed, 'macos-aarch64.dmg')).toBe(
            dl('rust-v0.1.9', 'soundcloud-rust-0.1.9-macos-aarch64.dmg'),
        );
        expect(rustDownload(feed, 'linux-x86_64.AppImage')).toBeNull();
        expect(rustDownload({ message: 'API rate limit exceeded' }, 'macos-aarch64.dmg')).toBeNull();
    });

    it('opens only GitHub download links for this repo', () => {
        const bad = release('rust-v9.0.0', ['x-macos-aarch64.dmg']);
        bad.assets[0].browser_download_url = 'https://evil.example/x-macos-aarch64.dmg';
        expect(rustDownload([bad], 'macos-aarch64.dmg')).toBeNull();
    });
});

describe('noticeDue', () => {
    const now = 10 * NOTICE_INTERVAL;
    it('shows on first run, again after the interval, never once dismissed', () => {
        expect(noticeDue(now, undefined, undefined)).toBe(true);
        expect(noticeDue(now, now - NOTICE_INTERVAL + 1, false)).toBe(false);
        expect(noticeDue(now, now - NOTICE_INTERVAL, false)).toBe(true);
        expect(noticeDue(now, undefined, true)).toBe(false);
    });
});

// The last Electron release points users at the Rust client that replaced it
// (spikes/tauri-fairplay on main). Its releases are tagged rust-v<version>, with
// one file to install from per platform; this picks that file.

export const RUST_RELEASES = 'https://github.com/elricfd/sc-desktop/releases';
export const RUST_FEED = 'https://api.github.com/repos/elricfd/sc-desktop/releases?per_page=30';
const TAG = 'rust-v';
// "Later" asks again after this long; "Don't show again" never does
export const NOTICE_INTERVAL = 3 * 24 * 60 * 60 * 1000;

/** suffix of the Rust release's installer for this machine, or null where none runs
 * (Intel Macs, Linux on ARM). translated: Rosetta, so an Apple Silicon Mac whatever our arch */
export function rustAsset(platform: string, arch: string, translated = false): string | null {
    if (platform === 'win32') return 'windows-x86_64-setup.exe'; // x64 build: Windows on ARM emulates it
    if (platform === 'darwin') return arch === 'arm64' || translated ? 'macos-aarch64.dmg' : null;
    if (platform === 'linux') return arch === 'x64' ? 'linux-x86_64.AppImage' : null;
    return null;
}

const parts = (v: string) => v.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
function newer(a: string, b: string): boolean {
    const [x, y] = [parts(a), parts(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++)
        if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
    return false;
}

/** the newest published rust-v release's download for `suffix`, from the GitHub releases API */
export function rustDownload(releases: unknown, suffix: string): string | null {
    let best: { version: string; url: string } | null = null;
    for (const r of Array.isArray(releases) ? releases : []) {
        const tag = typeof r?.tag_name === 'string' ? r.tag_name : '';
        if (r?.draft || !tag.startsWith(TAG)) continue;
        const asset = (Array.isArray(r.assets) ? r.assets : []).find(
            (a: { name?: unknown }) => typeof a?.name === 'string' && a.name.endsWith(suffix),
        );
        const url = asset?.browser_download_url;
        const version = tag.slice(TAG.length);
        // only GitHub's own download links: this opens in the user's browser
        if (typeof url !== 'string' || !url.startsWith(`${RUST_RELEASES}/download/`)) continue;
        if (!best || newer(version, best.version)) best = { version, url };
    }
    return best?.url ?? null;
}

/** whether to show the notice now */
export function noticeDue(now: number, lastShown: unknown, dismissed: unknown): boolean {
    if (dismissed === true) return false;
    return typeof lastShown !== 'number' || now - lastShown >= NOTICE_INTERVAL;
}

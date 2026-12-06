import { BrowserView, BrowserWindow, shell } from 'electron';
import type ElectronStore from 'electron-store';
import { applyNavigationPolicy } from '../utils/navigationPolicy';
import { appUrl, cspMetaTag, provideDocument } from '../utils/appProtocol';
import { markTrustedSender } from '../utils/ipcGuard';
import type { ThemeColors } from '../utils/colorExtractor';

/**
 * The 30-second preview replaced by the whole track.
 *
 * SoundCloud's own player cannot be handed a different stream: it plays what its API gave it, and
 * for a Go+ track on a non-Go+ account that is the preview. So the lossless copy plays here, next
 * to it, with the page untouched. Escape or the close button ends it.
 */

const WIDTH = 340;
const HEIGHT = 168;
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]+\/([a-f0-9]{40}|r\/[a-f0-9-]+)$/;
/** the desktop apps whose scheme this is; anything else opening a URL is not ours to do */
const HANDOFF = /^(spotify:track:[A-Za-z0-9]{1,32}|tidal:\/\/track\/[A-Za-z0-9]{1,32}|deezer:\/\/track\/[A-Za-z0-9]{1,32})$/;

export class LosslessPlayer {
    private view: BrowserView | null = null;
    private store: ElectronStore;
    private parent: BrowserWindow;
    private themeColors: ThemeColors | null = null;
    private devMode = process.argv.includes('--dev');

    constructor(parent: BrowserWindow, store: ElectronStore) {
        this.parent = parent;
        this.store = store;
        this.parent.on('resize', () => this.updateBounds());
    }

    public setThemeColors(colors: ThemeColors | null): void {
        this.themeColors = colors;
    }

    public open(stream: string, title: string, handoff: { service: string; uri: string }[] = []): void {
        if (!LOOPBACK.test(stream)) return;

        // a new track replaces the one playing rather than stacking windows
        if (this.view) this.close();

        this.view = new BrowserView({
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                webSecurity: true,
                devTools: this.devMode,
            },
        });
        applyNavigationPolicy(this.view.webContents);
        markTrustedSender(this.view.webContents);

        this.parent.addBrowserView(this.view);
        this.updateBounds();

        provideDocument('player', () => this.html(stream, title, handoff));
        this.view.webContents.loadURL(appUrl('player'));

        // no script in the view, so the key that closes it is read here
        this.view.webContents.on('before-input-event', (_event, input) => {
            if (input.type === 'keyDown' && input.key === 'Escape') this.close();
        });

        // hand-off links are service schemes: the page cannot follow them, the desktop app can
        this.view.webContents.on('will-navigate', (event, url) => {
            if (!HANDOFF.test(url)) return;
            event.preventDefault();
            void shell.openExternal(url);
        });
    }

    /**
     * Swap the fast copy for the lossless one at the same position.
     *
     * Injected rather than loaded: the view has no scripts of its own, and a reload would drop
     * the position and the play state with it.
     */
    public upgrade(stream: string): void {
        if (!this.view || !LOOPBACK.test(stream)) return;
        const address = JSON.stringify(stream);
        void this.view.webContents
            .executeJavaScript(
                `(() => {
                    const audio = document.querySelector('audio');
                    if (!audio) return;
                    const at = audio.currentTime || 0;
                    audio.src = ${address};
                    audio.load();
                    audio.currentTime = at;
                    audio.play().catch(() => {});
                })()`,
            )
            .catch(() => {});
    }

    public close(): void {
        if (!this.view) return;
        const view = this.view;
        this.view = null;
        try {
            this.parent.removeBrowserView(view);
            // destroy, not close: it stops the audio at once rather than after a page load
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (view.webContents as any).destroy();
        } catch {
            // window or view already gone
        }
    }

    private updateBounds(): void {
        if (!this.view) return;
        const { width, height } = this.parent.getContentBounds();
        this.view.setBounds({
            x: width - WIDTH - 8,
            y: height - HEIGHT - 8,
            width: WIDTH,
            height: HEIGHT,
        });
    }

    private html(stream: string, title: string, handoff: { service: string; uri: string }[]): string {
        const isDark = this.store.get('theme', 'dark') !== 'light';
        const background = this.themeColors?.surface || (isDark ? '#303030' : '#ffffff');
        const text = this.themeColors?.text || (isDark ? '#ffffff' : '#333333');
        const line = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.12)';
        const muted = isDark ? 'rgba(255, 255, 255, 0.55)' : 'rgba(0, 0, 0, 0.55)';
        // textContent only: the title comes from soundcloud.com, the address from the service
        const escape = (value: string) =>
            value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

        return `${cspMetaTag()}
        <style>
            * { box-sizing: border-box; margin: 0; }
            html, body { height: 100%; background: transparent; }
            body {
                display: flex;
                flex-direction: column;
                gap: 8px;
                padding: 12px;
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                font-size: 13px;
                color: ${text};
                background: ${background};
                border: 1px solid ${line};
                border-radius: 10px;
                overflow: hidden;
                user-select: none;
            }
            h1 { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            audio { width: 100%; }
            p { font-size: 11px; color: ${muted}; }
            nav { display: flex; gap: 8px; font-size: 11px; }
            a { color: ${muted}; text-decoration: none; border-bottom: 1px solid ${line}; }
            a:hover { color: ${text}; }
        </style>
        <h1>${escape(title)}</h1>
        <audio controls autoplay src="${escape(stream)}"></audio>
        <nav>
            ${handoff
                .filter((entry) => HANDOFF.test(entry.uri))
                .map((entry) => `<a href="${escape(entry.uri)}">Play in ${escape(entry.service)}</a>`)
                .join('')}
        </nav>
        <p>Escape closes this. Play in another app hands the track to its own player, account and all.</p>`;
    }
}

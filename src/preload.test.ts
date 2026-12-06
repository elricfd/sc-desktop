import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// preload.ts binds wheel listener at import: grab it via stubs
const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('electron', () => ({
    contextBridge: { exposeInMainWorld: vi.fn() },
    // invoke/on: the full-track button asks main whether it is worth showing, and is told when it changes
    ipcRenderer: { send, invoke: vi.fn(async () => false), on: vi.fn() },
}));

class FakeScroller {
    nodeType = 1;

    constructor(
        public scrollLeft = 0,
        public scrollWidth = 0,
        public clientWidth = 0,
        public overflowX = 'auto',
    ) {}
}

// <html> is viewport, scrolls through it
const html = new FakeScroller();
const body = new FakeScroller();
const composedPath = vi.fn();
// what page's 500ms poll finds for `iframe`
const frames: object[] = [];
let onWheel: (e: object) => void;
let onCopy: (e: object) => void;
let selection = '';
let now = 0;
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;

/** 10 wheel events, 16ms apart (60Hz trackpad), summing to dx / dy */
function swipe(
    dx: number,
    opts: { dy?: number; path?: object[]; ctrlKey?: boolean; shiftKey?: boolean; on?: (e: object) => void } = {},
) {
    composedPath.mockReturnValue(opts.path ?? []);
    for (let i = 0; i < 10; i++) {
        now += 16;
        (opts.on ?? onWheel)({
            deltaX: dx / 10,
            deltaY: (opts.dy ?? 0) / 10,
            timeStamp: now,
            ctrlKey: opts.ctrlKey ?? false,
            shiftKey: opts.shiftKey ?? false,
            composedPath,
        });
    }
}

// longer than gesture-ending gap
const pause = () => {
    now += 500;
};

beforeAll(async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    vi.useFakeTimers();
    vi.stubGlobal('HTMLImageElement', class {});
    vi.stubGlobal('document', {
        documentElement: html,
        body,
        addEventListener: (_type: string, listener: (e: object) => void) => {
            onCopy = listener;
        },
        querySelector: () => null,
        querySelectorAll: (selector: string) => (selector === 'iframe' ? frames : []),
    });
    vi.stubGlobal('getSelection', () => selection);
    vi.stubGlobal('getComputedStyle', (el: FakeScroller) => ({ overflowX: el.overflowX }));
    vi.stubGlobal('window', {
        addEventListener: (_type: string, listener: (e: object) => void) => {
            onWheel = listener;
        },
    });
    await import('./preload.js');
});

afterAll(() => {
    Object.defineProperty(process, 'platform', realPlatform);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

beforeEach(() => {
    send.mockClear();
    composedPath.mockClear();
    Object.assign(html, { scrollLeft: 0, scrollWidth: 0, clientWidth: 0, overflowX: 'visible' });
    Object.assign(body, { scrollLeft: 0, scrollWidth: 0, clientWidth: 0, overflowX: 'visible' });
    pause();
});

describe('two-finger swipe navigation', () => {
    it('goes back once for a rightward swipe and ignores its momentum tail', () => {
        swipe(-200);
        swipe(-100);
        expect(send.mock.calls).toEqual([['navigate-back']]);
    });

    it('goes forward for a leftward swipe', () => {
        swipe(200);
        expect(send.mock.calls).toEqual([['navigate-forward']]);
    });

    it('navigates again for a new gesture after a pause', () => {
        swipe(-200);
        pause();
        swipe(-200);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('ignores short swipes, sideways drift while scrolling down, pinch-zoom and shift-scroll', () => {
        swipe(-100);
        pause();
        swipe(-300, { dy: 400 });
        pause();
        swipe(-300, { ctrlKey: true });
        pause();
        swipe(-300, { shiftKey: true });
        expect(send).not.toHaveBeenCalled();
    });

    it('lets a scroller with room left own the whole gesture, even after it hits its edge', () => {
        const carousel = new FakeScroller(100, 1000, 500);
        swipe(-100, { path: [carousel] });
        carousel.scrollLeft = 0;
        swipe(-400, { path: [carousel] });
        expect(send).not.toHaveBeenCalled();

        pause();
        swipe(-200, { path: [carousel] }); // at edge, so swipe is ours
        expect(send.mock.calls).toEqual([['navigate-back']]);
    });

    it('checks scrollers once per gesture, not on every wheel event', () => {
        swipe(-100, { path: [new FakeScroller(0, 1000, 500)] });
        expect(composedPath).toHaveBeenCalledTimes(1);
    });

    it('pans a sideways-overflowing page first, then navigates at its edge (soundcloud.com shape)', () => {
        // <html> visible: body overflow-x goes to viewport, body.scrollLeft never moves
        // though its metrics show overflow (measured on live page: 960 / 792)
        Object.assign(body, { overflowX: 'auto', scrollWidth: 960, clientWidth: 792 });
        Object.assign(html, { scrollWidth: 960, clientWidth: 792 });
        const path = [body, html];

        swipe(200, { path }); // forward, but page can still pan right
        expect(send).not.toHaveBeenCalled();

        pause();
        swipe(-200, { path }); // back, at left edge
        expect(send.mock.calls).toEqual([['navigate-back']]);

        send.mockClear();
        pause();
        html.scrollLeft = 167.5; // panned fully right; fractional at some zoom levels
        swipe(-200, { path }); // back would pan page left first
        expect(send).not.toHaveBeenCalled();

        pause();
        swipe(200, { path }); // forward at right edge
        expect(send.mock.calls).toEqual([['navigate-forward']]);
    });

    it.each([
        ['html', 'hidden', html],
        ['body', 'hidden', body],
        ['body', 'clip', body],
    ])('does not treat a page with <%s> overflow-x: %s as scrollable', (_tag, value, el) => {
        el.overflowX = value; // scrollWidth still reports overflow
        Object.assign(html, { scrollWidth: 960, clientWidth: 792 });
        swipe(200, { path: [body, html] });
        expect(send.mock.calls).toEqual([['navigate-forward']]);
    });
});

describe('swiping over a page SoundCloud renders in an iframe', () => {
    it('navigates once from inside a same-origin frame, with one listener however often the frame is seen', () => {
        let onFrameWheel: (e: object) => void = () => {};
        const addEventListener = vi.fn((_type: string, listener: (e: object) => void) => {
            onFrameWheel = listener;
        });
        const frameDocument = { documentElement: new FakeScroller(), body: new FakeScroller() };
        frames.push({ contentDocument: frameDocument, contentWindow: { addEventListener } });
        frames.push({ contentDocument: null }); // cross-origin: skipped

        vi.advanceTimersByTime(1000); // two polls
        send.mockClear(); // poll also reports page title
        expect(new Set(addEventListener.mock.calls.map(([, listener]) => listener)).size).toBe(1);

        swipe(-200, { on: onFrameWheel });
        swipe(-200); // back hides frame; rest of gesture lands on page
        expect(send.mock.calls).toEqual([['navigate-back']]);
    });
});

describe('copying links', () => {
    function copy(text: string) {
        selection = text;
        const event = { clipboardData: { setData: vi.fn() }, preventDefault: vi.fn() };
        onCopy(event);
        return event;
    }

    it('drops the share id and utm parameters from a SoundCloud link', () => {
        const event = copy(
            'https://soundcloud.com/a/sets/b?si=c8637d5b&utm_source=clipboard&utm_medium=text&utm_campaign=social_sharing',
        );
        expect(event.clipboardData.setData).toHaveBeenCalledWith('text/plain', 'https://soundcloud.com/a/sets/b');
        expect(event.preventDefault).toHaveBeenCalled();
    });

    it('keeps other parameters and the timestamp', () => {
        const event = copy('https://soundcloud.com/a/b?in=a/sets/c&si=1#t=0:30');
        expect(event.clipboardData.setData).toHaveBeenCalledWith(
            'text/plain',
            'https://soundcloud.com/a/b?in=a/sets/c#t=0:30',
        );
    });

    it('leaves everything else to the default copy', () => {
        for (const text of ['just some text', 'https://example.com/?utm_source=x', 'https://soundcloud.com/a/b']) {
            expect(copy(text).preventDefault).not.toHaveBeenCalled();
        }
    });
});

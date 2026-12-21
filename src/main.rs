// SoundCloud in a Rust window (wry = the webview Tauri uses: WKWebView on
// macOS, WebView2 on Windows), with FairPlay on macOS so Go+ tracks play (page
// fixes in fixes.js), SoundCloud's clutter hidden (clean.js), ad/tracker hosts
// blocked (adblock.rs) and the current track shown in Discord
// (nowplaying.js -> presence.rs). Env: ADBLOCK=0 and
// DISCORD=0 turn those off, TRACE=1 logs media/DRM/hls.js events to stdout.
// The default UI (custom.html) uses SoundCloud's API and plays streams itself.
// UI=web loads soundcloud.com under our title bar and settings (chrome.js).
// Each stdin line is JavaScript run in the page, so tests can drive it.

// Windows: no console window behind the app (closing it killed the app). Piped
// stdin/stdout still work; a debug build keeps its console.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod accounts;
mod adblock;
#[cfg(target_os = "linux")]
mod browser;
mod downloads;
#[cfg(target_os = "linux")]
mod goplus;
#[cfg(target_os = "linux")]
mod stream;
mod lastfm;
mod presence;
mod tray;
mod updater;

use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use wry::WebViewBuilder;

// Present as the Safari installed on this Mac: SoundCloud then serves its
// FairPlay stream, and the version matches the WebKit we really run (a stale
// one is a mismatch bot checks can see). Windows keeps WebView2's own Edge
// user agent: a Safari one would get FairPlay streams it can't play.
#[cfg(target_os = "macos")]
fn safari_ua() -> String {
    let version = std::process::Command::new("defaults")
        .args(["read", "/Applications/Safari.app/Contents/Info.plist", "CFBundleShortVersionString"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "18.0".into());
    format!(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 \
         (KHTML, like Gecko) Version/{version} Safari/605.1.15"
    )
}

enum Ev {
    // run in every tab (statuses, the downloads list), or in the shown one (stdin)
    Js(String),
    JsActive(String),
    UpdateResult(serde_json::Value),
    Snap(String),
    Place(f64, f64, f64, f64),
    // a tab's IPC message; handled here, where the window and tabs live
    Ipc(u32, String),
    // open a tab (shown or in the background), load one once its ad rules are in
    NewTab(String, bool),
    // a new tab that has drawn its page (or waited long enough) comes on
    ShowTab(u32),
    LoadTab(u32, String),
    // unload idle non-playing background tabs to reclaim webview memory
    PruneTabs,
    Tray(tray::Action),
    // Linux: yt-dlp found the full track (or did not), from the <audio> stand-in
    #[cfg(target_os = "linux")]
    Yt(String, f64),
    #[cfg(target_os = "linux")]
    YtFail(String),
    // account switcher: start again on another account, drop an old one's store
    Relaunch,
    RemoveStore(String),
}

/// One page per tab, as the Electron app's BrowserViews; idle non-playing background tabs unload (`view: None`)
struct Tab {
    id: u32,
    view: Option<View>,
    url: String,
    // what its title bar last reported: { title, path, icon }
    info: serde_json::Value,
    playing: bool,
    last_active: std::time::Instant,
}

// The webview profile every tab shares: WebView2's or WebKitGTK's folder on
// Windows and Linux; macOS picks its data store per webview.
#[cfg(any(target_os = "windows", target_os = "linux"))]
type Ctx = wry::WebContext;
#[cfg(target_os = "macos")]
type Ctx = ();

const HOME: &str = "https://soundcloud.com";

// Linux: the tabs' webviews are the pages of a GTK stack filling the window,
// the shown tab its visible page. (wry's bounds don't hold up there: they are
// taken as window coordinates, under GNOME's title bar and shadow, and its
// size request stops the window from shrinking.)
#[cfg(target_os = "linux")]
thread_local! {
    static STACK: std::cell::OnceCell<gtk::Stack> = const { std::cell::OnceCell::new() };
}

// A tab's page: a wry webview, or on Linux the page in a browser's own app
// window when one with Widevine is installed (browser.rs).
#[cfg(target_os = "macos")]
type View = wry::WebView;

// Each WebView2 instance serves its own document, including on reload.
#[cfg(target_os = "windows")]
struct View {
    inner: wry::WebView,
    html: std::rc::Rc<std::cell::RefCell<Option<Vec<u8>>>>,
}
#[cfg(target_os = "windows")]
impl std::ops::Deref for View {
    type Target = wry::WebView;
    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}
#[cfg(target_os = "linux")]
enum View {
    Wry(wry::WebView),
    Browser(browser::Page),
}
#[cfg(target_os = "linux")]
impl View {
    fn evaluate_script(&self, js: &str) -> wry::Result<()> {
        match self {
            View::Wry(v) => v.evaluate_script(js),
            View::Browser(p) => Ok(p.eval(js)),
        }
    }
    fn load_url(&self, url: &str) -> wry::Result<()> {
        match self {
            View::Wry(v) => v.load_url(url),
            View::Browser(p) => Ok(p.load(url)),
        }
    }
    // the browser lays out its own window
    fn set_bounds(&self, bounds: wry::Rect) -> wry::Result<()> {
        match self {
            View::Wry(v) => v.set_bounds(bounds),
            View::Browser(_) => Ok(()),
        }
    }
    fn focus(&self) -> wry::Result<()> {
        match self {
            View::Wry(v) => v.focus(),
            View::Browser(p) => Ok(p.front()),
        }
    }
}

/// Linux: the page is in a browser's own window, and ours is never shown.
fn hosted() -> bool {
    #[cfg(target_os = "linux")]
    return browser::found().is_some();
    #[cfg(not(target_os = "linux"))]
    false
}

/// A soundcloud.com address, the only kind a tab opens.
fn soundcloud_url(url: &str) -> bool {
    url == HOME || url.starts_with("https://soundcloud.com/")
}

fn main() -> wry::Result<()> {
    // GTK3 on GNOME Wayland gets no refresh interval and falls back to 60 Hz;
    // under XWayland it follows the monitor (240 Hz measured), equally sharp.
    #[cfg(target_os = "linux")]
    if std::env::var_os("GDK_BACKEND").is_none() {
        unsafe { std::env::set_var("GDK_BACKEND", "x11") }; // before any thread starts
    }
    // GTK names the window (X11 WM_CLASS, Wayland app id) after this; GNOME
    // matches it to soundcloud-rust.desktop by that name. StartupWMClass alone
    // did not match on GNOME 51.
    #[cfg(target_os = "linux")]
    gtk::glib::set_prgname(Some("soundcloud-rust"));
    #[cfg(target_os = "linux")]
    goplus::prepare_env();
    #[cfg(target_os = "linux")]
    appimage_launcher();
    let settings = load_settings();
    let setting = |k: &str| settings[k].as_bool().unwrap_or(true);
    let on = |k: &str, default: bool| std::env::var(k).map(|v| v != "0").unwrap_or(default);

    let url = std::env::args().nth(1).unwrap_or_else(|| HOME.into());
    let adblock = on("ADBLOCK", setting("adblock"));
    // default: SoundCloud-styled custom UI (~50% less RAM); UI=web restores raw site
    let custom = !hosted() && std::env::var("UI").as_deref() != Ok("web");
    let trace = cfg!(any(debug_assertions, feature = "devtools")) && on("TRACE", false);
    // Discord can be switched off and on from the settings panel while running.
    let mut discord = on("DISCORD", setting("discord"));
    let (np_tx, np_rx) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || presence::run(np_rx));
    let scrobbling = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(settings["lastfm"].as_bool().unwrap_or(false)));
    let (fm_tx, fm_rx) = std::sync::mpsc::channel::<String>();
    let fm_enabled = scrobbling.clone();
    std::thread::spawn(move || lastfm::run(fm_rx, fm_enabled));

    let event_loop = EventLoopBuilder::<Ev>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    #[cfg(not(target_os = "macos"))]
    {
        let p = proxy.clone();
        if already_running(move || drop(p.send_event(Ev::Tray(tray::Action::Show)))) {
            return Ok(());
        }
    }
    for id in accounts::prune(&data_dir()) {
        let _ = proxy.send_event(Ev::RemoveStore(id));
    }
    let stdin_proxy = proxy.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            // `WINDOW x y w h` places the window (logical points), for side-by-side tests.
            let place: Option<Vec<f64>> = line.strip_prefix("WINDOW ").map(|r| r.split_whitespace().filter_map(|n| n.parse().ok()).collect());
            let ev = match (line.strip_prefix("SNAP "), place) {
                _ if line == "QUIT" => Ev::Tray(tray::Action::Quit), // quit as the tray's Quit does
                (Some(path), _) => Ev::Snap(path.to_string()),
                (_, Some(v)) if v.len() == 4 => Ev::Place(v[0], v[1], v[2], v[3]),
                _ => Ev::JsActive(line),
            };
            if stdin_proxy.send_event(ev).is_err() {
                break;
            }
        }
    });

    #[allow(unused_mut)]
    let mut window = WindowBuilder::new()
        .with_title("SoundCloud")
        .with_inner_size(tao::dpi::LogicalSize::new(1200.0, 800.0))
        // SoundCloud's page is laid out for 960 and still holds together at 800
        // (its right column partly cut off); narrower falls apart
        .with_min_inner_size(tao::dpi::LogicalSize::new(800.0, 600.0))
        // shown once the first page has drawn (Ev::ShowTab), not as a blank window
        .with_visible(false);
    // Windows starts with the native frame and drops it once the page has drawn
    // its own window buttons ("frameless").
    #[cfg(target_os = "macos")]
    {
        // The page draws the title bar (chrome.js or custom.html, from the
        // Electron app's header.css); the traffic lights sit over its 32px bar.
        use tao::platform::macos::WindowBuilderExtMacOS;
        window = window
            .with_titlebar_transparent(true)
            .with_title_hidden(true)
            .with_fullsize_content_view(true);
        // The traffic lights stay where macOS puts them, which on current macOS
        // is centred on our 32px bar. Moving them (tao's inset, or by hand) made
        // AppKit move them back during resizes and when a tab's webview was added.
    }
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        let (rgba, w, h) = tray::rgba(include_bytes!("icons/app.png"));
        window = window.with_window_icon(tao::window::Icon::from_rgba(rgba, w, h).ok());
    }
    let window = window.build(&event_loop).unwrap();
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;
        use tao::platform::unix::WindowExtUnix;
        let stack = gtk::Stack::new();
        let vbox = window.default_vbox().expect("tao's GTK box");
        vbox.pack_start(&stack, true, true, 0);
        stack.show_all();
        STACK.with(|s| s.set(stack).ok());
    }
    let update_ready = updater::Ready::default();
    let mut checking_updates = false;
    if setting("autoUpdate") && std::env::var("UPDATES").as_deref() != Ok("0") {
        let p = proxy.clone();
        updater::start(data_dir(), update_ready.clone(), move |msg| {
            eprintln!("updater: {msg}");
            let _ = p.send_event(Ev::Js(format!("window.__downloadStatus && window.__downloadStatus({})", serde_json::Value::from(msg))));
        });
    }
    let tray_proxy = proxy.clone();
    let mut _tray = None; // kept alive for the app's lifetime
    #[cfg(target_os = "macos")]
    let _menu = app_menu();
    let list_proxy = proxy.clone();
    let dls = downloads::Downloads::new(move |list| {
        let _ = list_proxy.send_event(Ev::Js(format!("window.__downloads && window.__downloads({list})")));
    });

    // WebView2's profile (cookies, the Widevine CDM) goes beside our settings
    // instead of next to the exe; every tab shares it. WebKitGTK's too.
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let mut context: Ctx = wry::WebContext::new(Some(data_dir().join(match accounts::current(&data_dir()).as_str() {
        "default" => "webview".to_string(),
        id => format!("webview-{id}"),
    })));
    #[cfg(target_os = "macos")]
    let mut context: Ctx = ();
    let mut tabs: Vec<Tab> = Vec::new();
    // Linux: the Go+ track playing natively for the custom UI (goplus.rs)
    #[cfg(target_os = "linux")]
    let mut goplus: Option<goplus::Player> = None;
    let mut active = 0u32;
    let mut pending: Option<u32>; // a new tab (or the first page) waiting to come on
    let mut window_shown = false; // the window starts hidden
    let mut window_visible = false;
    let mut window_focused = false;
    let mut next_id = 0u32;
    // Rules first, then the page, so its first requests are filtered too.
    let create_view = move |id: u32, url: String, window: &tao::window::Window, context: &mut Ctx, proxy: &tao::event_loop::EventLoopProxy<Ev>| -> wry::Result<View> {
        let view = build_tab(id, window, proxy, custom, trace, context)?;
        let p = proxy.clone();
        let load = move || {
            let _ = p.send_event(Ev::LoadTab(id, url.clone()));
        };
        if adblock { adblock::install(&view, load) } else { load() }
        Ok(view)
    };
    let discard_secs: u64 = std::env::var("TAB_DISCARD_SECS").ok().and_then(|s| s.parse().ok()).unwrap_or(300);
    if discard_secs > 0 && !custom && !hosted() {
        let p = proxy.clone();
        let step = (discard_secs / 2).clamp(2, 60);
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(step));
            if p.send_event(Ev::PruneTabs).is_err() {
                break;
            }
        });
    }
    let first_view = create_view(next_id, url.clone(), &window, &mut context, &proxy)?;
    let _ = first_view.set_bounds(tab_bounds(&window, true));
    tabs.push(Tab { id: next_id, view: Some(first_view), url, info: serde_json::json!({}), playing: false, last_active: std::time::Instant::now() });
    pending = Some(next_id);
    let p = proxy.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        let _ = p.send_event(Ev::ShowTab(0));
    });
    next_id += 1;

    // Closing hides the window when "Minimize to tray" is on (the default, as
    // in the Electron app); the tray, the Dock or Quit bring it back or end it.
    let close = |window: &tao::window::Window, tabs: &[Tab], active: u32, pending: Option<u32>, window_visible: &mut bool, flow: &mut ControlFlow| {
        // hidden only where the tray icon can bring it back
        if load_settings()["minimizeToTray"].as_bool().unwrap_or(true) && tray::shown() {
            window.set_visible(false);
            *window_visible = false;
            sync_memory_usage(tabs, active, pending, false, false);
        } else {
            *flow = ControlFlow::Exit;
        }
    };
    let show = |window: &tao::window::Window, tabs: &[Tab], active: u32, pending: Option<u32>, window_visible: &mut bool, window_focused: &mut bool| {
        window.set_visible(true);
        window.set_minimized(false);
        window.set_focus();
        *window_visible = true;
        *window_focused = true;
        sync_memory_usage(tabs, active, pending, true, true);
    };
    // every tab's bar lists all of them
    let send_tabs = |tabs: &[Tab]| {
        let state = serde_json::json!({ "tabs": tabs.iter().map(|t| serde_json::json!({ "id": t.id, "info": t.info })).collect::<Vec<_>>() });
        for t in tabs {
            if let Some(v) = &t.view {
                let _ = v.evaluate_script(&format!("window.__tabs && window.__tabs({state})"));
            }
        }
    };
    // windows: off-screen bounds avoid WebView2 blank frame on unhide
    // macos: hide settled inactive tabs; windows: low memory usage on inactive tabs
    let activate = move |tabs: &mut [Tab], id: u32, pending: Option<u32>, window: &tao::window::Window, context: &mut Ctx, proxy: &tao::event_loop::EventLoopProxy<Ev>, window_on_screen: bool, window_focused: bool| {
        let now = std::time::Instant::now();
        if let Some(t) = tabs.iter_mut().find(|t| t.id == id) {
            t.last_active = now;
            if t.view.is_none() {
                match create_view(t.id, t.url.clone(), window, context, proxy) {
                    Ok(v) => t.view = Some(v),
                    Err(e) => eprintln!("tabs: could not restore: {e}"),
                }
            }
        }
        for t in tabs.iter() {
            if let Some(v) = &t.view {
                let _ = v.set_bounds(tab_bounds(window, t.id == id));
            }
        }
        sync_memory_usage(tabs, id, pending, window_on_screen, window_focused);
        if let Some(v) = tabs.iter().find(|t| t.id == id).and_then(|t| t.view.as_ref()) {
            #[cfg(target_os = "linux")]
            {
                use gtk::prelude::StackExt;
                use wry::WebViewExtUnix;
                if let View::Wry(v) = v {
                    STACK.with(|s| s.get().map(|s| s.set_visible_child(&v.webview())));
                }
            }
            let _ = v.focus();
        }
    };
    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        let shown = tabs.iter().find(|t| t.id == active).and_then(|t| t.view.as_ref());
        match event {
            // The tray (and the Dock icon) need the running app.
            Event::NewEvents(tao::event::StartCause::Init) => {
                let p = tray_proxy.clone();
                _tray = Some(tray::build(move |a| {
                    let _ = p.send_event(Ev::Tray(a));
                }));
                #[cfg(target_os = "macos")]
                tray::set_dock_icon();
            }
            Event::UserEvent(Ev::Tray(tray::Action::Show)) => {
                show(&window, &tabs, active, pending, &mut window_visible, &mut window_focused);
                if let Some(v) = shown {
                    let _ = v.focus();
                }
            }
            Event::UserEvent(Ev::Tray(tray::Action::Settings)) => {
                show(&window, &tabs, active, pending, &mut window_visible, &mut window_focused);
                if let Some(v) = shown {
                    let _ = v.evaluate_script("window.__openSettings && window.__openSettings()");
                }
            }
            Event::UserEvent(Ev::Tray(tray::Action::Quit)) => *flow = ControlFlow::Exit,
            Event::UserEvent(Ev::Relaunch) => {
                accounts::relaunch();
                *flow = ControlFlow::Exit;
            }
            Event::UserEvent(Ev::RemoveStore(id)) => {
                #[cfg(target_os = "macos")]
                if let Some(uuid) = accounts::store_id(&id) {
                    use wry::WebViewExtDarwin;
                    wry::WebView::remove_data_store(&uuid, |r| if let Err(e) = r { eprintln!("accounts: store not removed: {e}") });
                }
                #[cfg(any(target_os = "windows", target_os = "linux"))]
                let _ = std::fs::remove_dir_all(data_dir().join(format!("webview-{id}")));
                #[cfg(target_os = "linux")]
                let _ = std::fs::remove_dir_all(data_dir().join(format!("browser-{id}")));
            }
            // a click on the Dock icon while the window is hidden
            Event::Reopen { .. } => show(&window, &tabs, active, pending, &mut window_visible, &mut window_focused),
            Event::LoopDestroyed => {
                // a browser outlives its DevTools pipe: tell it to go
                #[cfg(target_os = "linux")]
                for t in &tabs {
                    if let Some(View::Browser(page)) = &t.view {
                        page.send("Browser.close", serde_json::json!({}));
                    }
                }
                dls.cancel_all();
                updater::install(&update_ready);
            }
            Event::UserEvent(Ev::UpdateResult(result)) => {
                checking_updates = false;
                let _ = proxy.send_event(Ev::Js(format!("window.__updateResult && window.__updateResult({result})")));
            }
            Event::UserEvent(Ev::Js(js)) => {
                for t in &tabs {
                    if let Some(v) = &t.view {
                        let _ = v.evaluate_script(&js);
                    }
                }
            }
            // The full track, from yt-dlp's address: the same player as a Go+
            // stream, without the decryptor. A failure goes back to the page,
            // which still has the 30-second preview to fall back on.
            #[cfg(target_os = "linux")]
            Event::UserEvent(Ev::Yt(url, volume)) => match goplus::Player::play_plain(url, volume, native_emit(&proxy)) {
                Ok(p) => goplus = Some(p),
                Err(e) => {
                    let _ = proxy.send_event(Ev::YtFail(e));
                }
            },
            #[cfg(target_os = "linux")]
            Event::UserEvent(Ev::YtFail(message)) => {
                eprintln!("stream: {message}");
                // the tab that asked falls back to its 30-second preview; the rest ignore it
                let _ = proxy.send_event(Ev::Js(format!("window.__nativeYtError && window.__nativeYtError({})", serde_json::json!(message))));
            }
            Event::UserEvent(Ev::JsActive(js)) => {
                if let Some(v) = shown {
                    let _ = v.evaluate_script(&js);
                }
            }
            Event::UserEvent(Ev::Snap(path)) => {
                if let Some(v) = shown {
                    snapshot(v, path);
                }
            }
            Event::UserEvent(Ev::Place(x, y, w, h)) => {
                window.set_outer_position(tao::dpi::LogicalPosition::new(x, y));
                window.set_inner_size(tao::dpi::LogicalSize::new(w, h));
            }
            Event::UserEvent(Ev::LoadTab(id, url)) => {
                if let Some(v) = tabs.iter().find(|t| t.id == id).and_then(|t| t.view.as_ref()) {
                    if custom {
                        load_custom(v, &load_settings(), &url);
                    } else {
                        let _ = v.load_url(&url);
                    }
                }
            }
            Event::UserEvent(Ev::PruneTabs) => {
                if discard_secs == 0 {
                    return;
                }
                let cutoff = std::time::Duration::from_secs(discard_secs);
                let mut discarded = false;
                for t in &mut tabs {
                    if t.id != active && pending != Some(t.id) && !t.playing && t.view.is_some() && t.last_active.elapsed() >= cutoff {
                        t.view = None;
                        discarded = true;
                    }
                }
                #[cfg(target_os = "macos")]
                if discarded {
                    flush_webkit_memory_cache(&tabs);
                }
                #[cfg(not(target_os = "macos"))]
                let _ = discarded;
            }
            Event::UserEvent(Ev::ShowTab(id)) => {
                if !window_shown && !hosted() {
                    window_shown = true;
                    window_visible = true;
                    window_focused = true;
                    window.set_visible(true);
                    window.set_focus();
                }
                if pending == Some(id) {
                    pending = None;
                    if tabs.iter().any(|t| t.id == id) {
                        if let Some(prev) = tabs.iter_mut().find(|t| t.id == active) {
                            prev.last_active = std::time::Instant::now();
                        }
                        active = id;
                        activate(&mut tabs, active, pending, &window, &mut context, &proxy, window_visible && !window.is_minimized(), window_focused);
                    }
                }
            }
            Event::UserEvent(Ev::NewTab(url, focus)) => {
                if !soundcloud_url(&url) {
                    return;
                }
                // a browser's app window holds one page: a link for a new tab opens in it
                if hosted() {
                    if url != HOME {
                        let _ = proxy.send_event(Ev::LoadTab(active, url));
                    }
                    return;
                }
                match create_view(next_id, url.clone(), &window, &mut context, &proxy) {
                    Ok(view) => {
                        let tab = Tab { id: next_id, view: Some(view), url, info: serde_json::json!({}), playing: false, last_active: std::time::Instant::now() };
                        // right after the shown tab, as browsers place them
                        let at = tabs.iter().position(|t| t.id == active).map_or(tabs.len(), |i| i + 1);
                        tabs.insert(at, tab);
                        // It stays just off the window until SoundCloud's content
                        // has rendered (tab:drawn from chrome.js), or the window
                        // shows an empty page for a moment; after 5 s regardless.
                        if focus {
                            pending = Some(next_id);
                            let (p, id) = (proxy.clone(), next_id);
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_secs(5));
                                let _ = p.send_event(Ev::ShowTab(id));
                            });
                        }
                        next_id += 1;
                        activate(&mut tabs, active, pending, &window, &mut context, &proxy, window_visible && !window.is_minimized(), window_focused);
                        send_tabs(&tabs);
                    }
                    Err(e) => eprintln!("tabs: could not open: {e}"),
                }
            }
            Event::UserEvent(Ev::Ipc(from, body)) => {
                #[cfg(target_os = "linux")]
                if let Some(cmd) = body.strip_prefix("native:") {
                    return native_command(&mut goplus, cmd, &proxy);
                }
                use std::sync::atomic::Ordering;
                let reply = |tabs: &[Tab], js: String| {
                    if let Some(v) = tabs.iter().find(|t| t.id == from).and_then(|t| t.view.as_ref()) {
                        let _ = v.evaluate_script(&js);
                    }
                };
                if let Some(np) = body.strip_prefix("np:") {
                    if let Some(playing) = serde_json::from_str::<serde_json::Value>(np).ok().and_then(|v| v["playing"].as_bool()) {
                        if let Some(t) = tabs.iter_mut().find(|t| t.id == from) {
                            t.playing = playing;
                        }
                    }
                    if discord {
                        let _ = np_tx.send(np.to_string());
                    }
                    let _ = fm_tx.send(np.to_string());
                } else if body == "updates:check" {
                    // All tabs receive the result of one in-flight manual check.
                    if !checking_updates {
                        checking_updates = true;
                        let (p, ready) = (proxy.clone(), update_ready.clone());
                        std::thread::spawn(move || {
                            let _ = p.send_event(Ev::UpdateResult(updater::manual_status(&ready)));
                        });
                    }
                } else if body == "sc:refresh-keys" {
                    let p = proxy.clone();
                    std::thread::spawn(move || {
                        let payload = match fetch_sc_keys() {
                            Ok(v) => v,
                            Err(e) => serde_json::json!({ "error": e }),
                        };
                        let _ = p.send_event(Ev::Js(format!("window.__scKeys && window.__scKeys({payload})")));
                    });
                } else if let Some(url) = body.strip_prefix("sc:expand:") {
                    let url = url.to_string();
                    let p = proxy.clone();
                    std::thread::spawn(move || {
                        let expanded = expand_short_url(&url);
                        let payload = serde_json::json!({ "url": url, "expanded": expanded });
                        let _ = p.send_event(Ev::Js(format!("window.__scExpanded && window.__scExpanded({payload})")));
                    });
                } else if let Some(json) = body.strip_prefix("lastfm:connect:") {
                    let v: serde_json::Value = serde_json::from_str(json).unwrap_or_default();
                    let (mut key, mut secret) = (v["key"].as_str().unwrap_or("").trim().to_string(), v["secret"].as_str().unwrap_or("").trim().to_string());
                    // no key of their own: the app's
                    if let (true, Some((k, s))) = (key.is_empty() && secret.is_empty(), lastfm::BUILTIN) {
                        (key, secret) = (k.to_string(), s.to_string());
                    }
                    if key.is_empty() || secret.is_empty() {
                        return reply(&tabs, format!("window.__lastfmStatus && window.__lastfmStatus({})", serde_json::json!({ "state": "error", "message": "Enter your API key and secret first." })));
                    }
                    let (p, fm_tx) = (proxy.clone(), fm_tx.clone());
                    lastfm::connect(key, secret, move |v| {
                        if v["state"] == "connected" {
                            let _ = fm_tx.send(lastfm::RELOAD.into());
                        }
                        let _ = p.send_event(Ev::Js(format!("window.__lastfmStatus && window.__lastfmStatus({v})")));
                    });
                } else if body == "lastfm:disconnect" {
                    lastfm::disconnect();
                    let _ = fm_tx.send(lastfm::RELOAD.into());
                    let _ = proxy.send_event(Ev::Js(format!("window.__lastfmStatus && window.__lastfmStatus({})", serde_json::json!({ "state": "disconnected", "connected": false }))));
                } else if let Some(styles) = body.strip_prefix("styles:") {
                    save_styles(styles);
                } else if let Some(json) = body.strip_prefix("settings:") {
                    let Ok(new) = serde_json::from_str::<serde_json::Value>(json) else { return };
                    scrobbling.store(new["lastfm"].as_bool().unwrap_or(false), Ordering::Relaxed);
                    let enabled = new["discord"].as_bool().unwrap_or(true);
                    if discord && !enabled {
                        let _ = np_tx.send(presence::CLEAR.into());
                    }
                    discord = enabled;
                    save_settings(&new);
                    // the other tabs' panels and themes follow
                    for t in tabs.iter().filter(|t| t.id != from) {
                        if let Some(v) = &t.view {
                            let _ = v.evaluate_script(&format!("window.__chromeState && window.__chromeState({new}, {})", lastfm::status()));
                        }
                    }
                } else if let Some(verb) = body.strip_prefix("audio:") {
                    #[cfg(target_os = "windows")]
                    if let Some(v) = tabs.iter().find(|t| t.id == from).and_then(|t| t.view.as_ref()) {
                        audio_permission(v, verb == "allow");
                    }
                    #[cfg(not(target_os = "windows"))]
                    let _ = verb;
                } else if let Some(url) = body.strip_prefix("open:") {
                    // links meant for the browser
                    if url.starts_with("https://") {
                        let _ = open_url(url);
                    }
                } else if let Some(req) = body.strip_prefix("download:") {
                    // the download buttons chrome.js puts under tracks, albums and playlists
                    if let Ok(req) = serde_json::from_str(req) {
                        dls.start(&req);
                    }
                } else if let Some(cmd) = body.strip_prefix("downloads:") {
                    let mut parts = cmd.split(':');
                    let (what, id, track) = (parts.next().unwrap_or(""), parts.next().and_then(|n| n.parse().ok()), parts.next().and_then(|n| n.parse().ok()));
                    match (what, id) {
                        ("cancel", Some(id)) => dls.cancel(id),
                        ("show", Some(id)) => {
                            if let Some(file) = dls.file(id, track) {
                                downloads::reveal(&file, true);
                            }
                        }
                        ("open-folder", _) => downloads::reveal(&downloads::folder(), false),
                        ("clear", _) => dls.clear(),
                        ("get", _) => reply(&tabs, format!("window.__downloads && window.__downloads({})", dls.list())),
                        _ => {}
                    }
                } else if let Some(me) = body.strip_prefix("account:me:") {
                    if let Ok(me) = serde_json::from_str(me) {
                        accounts::set_me(&data_dir(), &me);
                    }
                } else if let Some(id) = body.strip_prefix("account:switch:") {
                    if id != accounts::current(&data_dir()) {
                        accounts::switch(&data_dir(), id);
                        let _ = proxy.send_event(Ev::Relaunch);
                    }
                } else if body == "account:add" {
                    accounts::add(&data_dir());
                    let _ = proxy.send_event(Ev::Relaunch);
                } else if let Some(id) = body.strip_prefix("account:remove:") {
                    if let Some(id) = accounts::remove(&data_dir(), id) {
                        let _ = proxy.send_event(Ev::RemoveStore(id));
                    }
                } else if body == "tab:drawn" {
                    let _ = proxy.send_event(Ev::ShowTab(from));
                } else if body == "chrome:ready" {
                    // New tabs can start in an already maximized window.
                    reply(&tabs, format!("window.__chromeState && window.__chromeState({}, {}); window.__windowState && window.__windowState({{ maximized: {} }})", load_settings(), lastfm::status(), window.is_maximized()));
                    send_tabs(&tabs);
                } else if body == "reload" || body.starts_with("reload:") {
                    // signed in or out in an embedded SoundCloud page: start over with that session;
                    // reload:<path> after a harvest: same page, without the harvest's memory
                    let path = body.strip_prefix("reload:").unwrap_or("");
                    let _ = proxy.send_event(Ev::LoadTab(from, format!("{HOME}/{path}")));
                } else if body == "drag" {
                    let _ = window.drag_window();
                } else if body == "zoom" {
                    window.set_maximized(!window.is_maximized());
                } else if body == "minimize" {
                    window.set_minimized(true);
                    sync_memory_usage(&tabs, active, pending, false, false);
                } else if body == "close" {
                    close(&window, &tabs, active, pending, &mut window_visible, flow);
                } else if body == "frameless" {
                    // The page sends this once it draws its own window buttons, so the
                    // window is never left without a way to close it. macOS keeps its
                    // traffic lights over the page (see the window builder).
                    #[cfg(target_os = "windows")]
                    {
                        use tao::platform::windows::WindowExtWindows;
                        window.set_decorations(false);
                        window.set_undecorated_shadow(true);
                    }
                    #[cfg(target_os = "linux")]
                    window.set_decorations(false);
                } else if let Some(dir) = body.strip_prefix("resize:").and_then(resize_direction) {
                    let _ = window.drag_resize_window(dir);
                // --- tabs: new (Ctrl+T, +), open in the background (middle-click),
                // close, switch, cycle (Ctrl+Tab), by number (Ctrl+1..9), and each
                // page's title and address for the others' bars
                } else if body == "tab:new" {
                    let _ = proxy.send_event(Ev::NewTab(HOME.into(), true));
                } else if let Some(url) = body.strip_prefix("tab:open:") {
                    let _ = proxy.send_event(Ev::NewTab(url.into(), false));
                } else if let Some(path) = body.strip_prefix("tab:navigate:") {
                    reply(&tabs, format!("window.__navigate && window.__navigate({})", serde_json::json!(path)));
                } else if let Some(info) = body.strip_prefix("tab:info:") {
                    if let (Ok(info), Some(t)) = (serde_json::from_str::<serde_json::Value>(info), tabs.iter_mut().find(|t| t.id == from)) {
                        if let Some(path) = info["path"].as_str() {
                            t.url = if path.is_empty() { HOME.into() } else { format!("{HOME}/{}", path.trim_start_matches('/')) };
                        }
                        t.info = info;
                        send_tabs(&tabs);
                    }
                } else if let Some(which) = body.strip_prefix("tab:close") {
                    let id = which.strip_prefix(':').and_then(|n| n.parse().ok()).unwrap_or(from);
                    let Some(i) = tabs.iter().position(|t| t.id == id) else { return };
                    // the last tab is the window
                    if tabs.len() == 1 {
                        return close(&window, &tabs, active, pending, &mut window_visible, flow);
                    }
                    if pending == Some(id) {
                        pending = None;
                    }
                    // the next tab (or the one before) comes on before this one
                    // goes, or the empty window flashes in between
                    if id == active {
                        active = tabs[if i + 1 < tabs.len() { i + 1 } else { i - 1 }].id;
                        activate(&mut tabs, active, pending, &window, &mut context, &proxy, window_visible && !window.is_minimized(), window_focused);
                    }
                    tabs.remove(i); // dropping the webview closes its page
                    #[cfg(target_os = "macos")]
                    flush_webkit_memory_cache(&tabs);
                    send_tabs(&tabs);
                } else if let Some(id) = body.strip_prefix("tab:switch:").and_then(|n| n.parse().ok()) {
                    if tabs.iter().any(|t| t.id == id) {
                        if let Some(prev) = tabs.iter_mut().find(|t| t.id == active) {
                            prev.last_active = std::time::Instant::now();
                        }
                        active = id;
                        pending = None;
                        activate(&mut tabs, active, pending, &window, &mut context, &proxy, window_visible && !window.is_minimized(), window_focused);
                    }
                } else if let Some(step) = body.strip_prefix("tab:cycle:").and_then(|n| n.parse::<i64>().ok()) {
                    let n = tabs.len() as i64;
                    if let Some(i) = tabs.iter().position(|t| t.id == active) {
                        tabs[i].last_active = std::time::Instant::now();
                        active = tabs[(i as i64 + step).rem_euclid(n) as usize].id;
                        activate(&mut tabs, active, pending, &window, &mut context, &proxy, window_visible && !window.is_minimized(), window_focused);
                    }
                } else if let Some(n) = body.strip_prefix("tab:index:").and_then(|n| n.parse::<usize>().ok()) {
                    let i = if n >= 9 { tabs.len() - 1 } else { n.saturating_sub(1) };
                    if let Some(next_id) = tabs.get(i).map(|t| t.id) {
                        if let Some(prev) = tabs.iter_mut().find(|t| t.id == active) {
                            prev.last_active = std::time::Instant::now();
                        }
                        active = next_id;
                        activate(&mut tabs, active, pending, &window, &mut context, &proxy, window_visible && !window.is_minimized(), window_focused);
                    }
                } else {
                    println!("[page] {body}");
                }
                if let Some(t) = tabs.iter().find(|t| t.id == active) {
                    window.set_title(t.info["title"].as_str().unwrap_or("SoundCloud"));
                }
            }
            Event::WindowEvent { event: WindowEvent::Resized(_), .. } => {
                for t in &tabs {
                    if let Some(v) = &t.view {
                        let _ = v.set_bounds(tab_bounds(&window, t.id == active));
                        let _ = v.evaluate_script(&format!("window.__windowState && window.__windowState({{ maximized: {} }})", window.is_maximized()));
                    }
                }
                sync_memory_usage(&tabs, active, pending, window_visible && !window.is_minimized(), window_focused);
            }
            Event::WindowEvent { event: WindowEvent::Focused(focused), .. } => {
                window_focused = focused;
                sync_memory_usage(&tabs, active, pending, window_visible && !window.is_minimized(), window_focused);
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => close(&window, &tabs, active, pending, &mut window_visible, flow),
            _ => {}
        }
    });
}

// trim inactive/background webview memory without interrupting audio
fn sync_memory_usage(tabs: &[Tab], active: u32, pending: Option<u32>, window_on_screen: bool, window_focused: bool) {
    #[cfg(target_os = "windows")]
    {
        use wry::{MemoryUsageLevel, WebViewExtWindows};
        let _ = pending;
        let window_active = window_on_screen && window_focused;
        for t in tabs {
            if let Some(v) = &t.view {
                let level = if window_active && t.id == active { MemoryUsageLevel::Normal } else { MemoryUsageLevel::Low };
                let _ = v.set_memory_usage_level(level);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        for t in tabs {
            if let Some(v) = &t.view {
                let _ = v.set_visible(window_on_screen && (t.id == active || pending == Some(t.id)));
            }
        }
        if !window_on_screen || !window_focused {
            flush_webkit_memory_cache(tabs);
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = (tabs, active, pending, window_on_screen, window_focused);
}

#[cfg(target_os = "macos")]
fn flush_webkit_memory_cache(tabs: &[Tab]) {
    use block2::RcBlock;
    use objc2_foundation::{NSDate, NSSet};
    use objc2_web_kit::WKWebsiteDataTypeMemoryCache;
    use wry::WebViewExtMacOS;
    let Some(first) = tabs.iter().find_map(|t| t.view.as_ref()) else { return };
    unsafe {
        let store = first.webview().configuration().websiteDataStore();
        let types = NSSet::setWithObject(WKWebsiteDataTypeMemoryCache);
        let since = NSDate::distantPast();
        let done = RcBlock::new(|| {});
        store.removeDataOfTypes_modifiedSince_completionHandler(&types, &since, &done);
    }
}

// fetch client_id/app_id/follow_secret/css in rust so multi-MB bundles skip webview heap
fn fetch_sc_keys() -> Result<serde_json::Value, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(15))).build().into();
    let page = agent.get(HOME).call().map_err(|e| e.to_string())?.into_body().read_to_string().map_err(|e| e.to_string())?;
    let css = extract_quoted(&page, r#"<link rel="stylesheet" href=""#, false, "");
    for src in extract_quoted(&page, "https://a-v2.sndcdn.com/assets/", true, ".js").into_iter().rev() {
        let Ok(mut res) = agent.get(&src).call() else { continue };
        let Ok(js) = res.body_mut().read_to_string() else { continue };
        if let Some((client_id, app_id, follow_secret)) = parse_sc_keys(&js) {
            return Ok(serde_json::json!({ "clientId": client_id, "appId": app_id, "followSecret": follow_secret, "css": css }));
        }
    }
    Err("client_id not found in SoundCloud bundle".into())
}

// resolve on.soundcloud.com short links in rust because cors blocks browser redirects
fn validate_short_url(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://on.soundcloud.com/")?;
    let path = rest.split(['?', '#']).next().unwrap_or("");
    if path.is_empty() || path.len() > 128 || path.contains("..") {
        return None;
    }
    path.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/' | b'~')).then_some(url)
}

fn normalize_sc_url(loc: &str) -> Option<String> {
    let rest = ["https://soundcloud.com/", "https://www.soundcloud.com/", "https://m.soundcloud.com/", "http://soundcloud.com/", "http://www.soundcloud.com/", "http://m.soundcloud.com/"]
        .into_iter()
        .find_map(|p| loc.strip_prefix(p))?;
    let path = rest.split(['?', '#']).next().unwrap_or("").trim_end_matches('/');
    if path.is_empty() || path.bytes().any(|b| b <= b' ' || b == b'<' || b == b'>' || b == b'"') {
        return None;
    }
    Some(format!("https://soundcloud.com/{path}"))
}

fn expand_short_url(url: &str) -> Option<String> {
    let url = validate_short_url(url)?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(std::time::Duration::from_secs(10)))
        .build()
        .into();
    let res = agent.head(url).call().ok()?;
    let loc = res.headers().get("location")?.to_str().ok()?;
    normalize_sc_url(loc)
}

fn extract_quoted(html: &str, prefix: &str, keep_prefix: bool, suffix: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = html;
    while let Some(i) = rest.find(prefix) {
        let start = if keep_prefix { i } else { i + prefix.len() };
        let Some(end) = rest[start..].find('"') else { break };
        let s = &rest[start..start + end];
        if s.ends_with(suffix) {
            out.push(s.to_string());
        }
        rest = &rest[start + end + 1..];
    }
    out
}

fn parse_sc_keys(js: &str) -> Option<(String, Option<String>, Option<String>)> {
    let needle = r#"client_id:""#;
    let mut rest = js;
    let client_id = loop {
        let i = rest.find(needle)?;
        let after = &rest[i + needle.len()..];
        let cand = after.get(..32)?;
        if after.as_bytes().get(32) == Some(&b'"') && cand.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            break cand.to_string();
        }
        rest = after;
    };
    let app_id = js.find("client_application_id:").and_then(|i| {
        let n: String = js[i + 22..].chars().take_while(|c| c.is_ascii_digit()).collect();
        (!n.is_empty()).then_some(n)
    });
    let follow_secret = js.find(r#"__FOLLOWS_SIGNATURE_SECRET__=""#).and_then(|i| {
        let after = &js[i + 30..];
        let s = &after[..after.find('"')?];
        (!s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')).then(|| s.to_string())
    });
    Some((client_id, app_id, follow_secret))
}

#[cfg(target_os = "macos")]
fn macos_webview_config() -> objc2::rc::Retained<objc2_web_kit::WKWebViewConfiguration> {
    use objc2::{MainThreadMarker, sel};
    use objc2_foundation::{NSObjectProtocol, NSUUID};
    use objc2_web_kit::{WKInactiveSchedulingPolicy, WKWebViewConfiguration, WKWebsiteDataStore};
    let mtm = MainThreadMarker::new().expect("main thread");
    unsafe {
        let config = WKWebViewConfiguration::new(mtm);
        if let Some(uuid) = accounts::store_id(&accounts::current(&data_dir())) {
            let store = WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(uuid), mtm);
            config.setWebsiteDataStore(&store);
        }
        config.setAllowsAirPlayForMediaPlayback(false);
        if config.respondsToSelector(sel!(setAllowsInlinePredictions:)) {
            config.setAllowsInlinePredictions(false);
        }
        if config.respondsToSelector(sel!(setSupportsAdaptiveImageGlyph:)) {
            config.setSupportsAdaptiveImageGlyph(false);
        }
        let prefs = config.preferences();
        prefs.setFraudulentWebsiteWarningEnabled(false);
        prefs.setShouldPrintBackgrounds(false);
        if prefs.respondsToSelector(sel!(setElementFullscreenEnabled:)) {
            prefs.setElementFullscreenEnabled(false);
        }
        if prefs.respondsToSelector(sel!(setInactiveSchedulingPolicy:)) {
            prefs.setInactiveSchedulingPolicy(WKInactiveSchedulingPolicy::Throttle);
        }
        config
    }
}

// windows WebView2 flags: preserve wry defaults, drop spare renderer/BFCache, bound caches, keep GPU (software triggers bot checks)
#[cfg(target_os = "windows")]
const WEBVIEW2_ARGS: &str = concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,",
    "BackForwardCache,SpareRendererForSitePerProcess,MediaRouter,Translate,OptimizationHints ",
    "--autoplay-policy=no-user-gesture-required ",
    "--js-flags=--optimize-for-size ",
    "--process-per-site ",
    "--disk-cache-size=52428800 ",
    "--media-cache-size=33554432 ",
    "--disable-background-networking ",
    "--disable-sync ",
    "--disable-domain-reliability",
);

/// The whole window for the shown tab; the same size just left of it for the others.
fn tab_bounds(window: &tao::window::Window, shown: bool) -> wry::Rect {
    let size = window.inner_size();
    let x = if shown { 0 } else { -(size.width as i32) - 64 };
    wry::Rect { position: wry::dpi::PhysicalPosition::new(x, 0).into(), size: wry::dpi::PhysicalSize::new(size.width, size.height).into() }
}

/// A tab's webview over the whole window, with the page scripts and handlers
/// every tab has; its IPC messages go to the event loop tagged with its id.
fn build_tab(
    id: u32,
    window: &tao::window::Window,
    proxy: &tao::event_loop::EventLoopProxy<Ev>,
    custom: bool,
    trace: bool,
    #[allow(unused_variables)] context: &mut Ctx,
) -> wry::Result<View> {
    #[cfg(target_os = "linux")]
    if let Some(bin) = browser::found() {
        return browser_tab(id, bin, proxy, trace);
    }
    // fixes.js works around WebKit bugs only.
    #[cfg(target_os = "macos")]
    let builder = wry::WebViewBuilderExtMacos::with_webview_configuration(
        WebViewBuilder::new().with_user_agent(safari_ua()).with_initialization_script(include_str!("fixes.js")),
        macos_webview_config(),
    );
    // Overlay scrollbars like macOS, instead of Windows' classic ones beside
    // every scrolling box (menus, queue, the page).
    // SoundCloud refuses WebView2's Widevine licence requests (403) but serves
    // PlayReady ones, so the page is told Widevine isn't there.
    #[cfg(target_os = "windows")]
    let builder = {
        use wry::{ScrollBarStyle, WebViewBuilderExtWindows};
        WebViewBuilder::new_with_web_context(context)
            .with_scroll_bar_style(ScrollBarStyle::FluentOverlay)
            .with_additional_browser_args(WEBVIEW2_ARGS)
            .with_initialization_script(
                "(() => { const r = navigator.requestMediaKeySystemAccess?.bind(navigator); if (r) navigator.requestMediaKeySystemAccess = (ks, c) => /widevine/i.test(ks) ? Promise.reject(new DOMException('Unsupported keySystem or supportedConfigurations.', 'NotSupportedError')) : r(ks, c); })();",
            )
            .with_initialization_script(include_str!("sink.js"))
    };
    // WebKitGTK: its own user agent (an X11 Safari-like one); EME is whatever
    // GStreamer decryptors are installed.
    #[cfg(target_os = "linux")]
    let builder = WebViewBuilder::new_with_web_context(context);
    let (dl, nw, ipc) = (proxy.clone(), proxy.clone(), proxy.clone());
    let mut builder = builder
        .with_bounds(tab_bounds(window, false))
        .with_initialization_script_for_main_only(include_str!("clean.js"), false)
        // SoundCloud's track page downloads by sending its frame to the file on
        // their CDN and relying on the attachment header. WebKit plays audio it
        // can show instead, so take those navigations and save the file.
        .with_navigation_handler(move |url| {
            let host = url.strip_prefix("https://").and_then(|r| r.split(['/', '?', '#']).next()).unwrap_or("");
            // WebView2 calls this for top-level navigations only. Keep native
            // link actions and drops from replacing the frameless app shell.
            #[cfg(target_os = "windows")]
            if custom && url != APP_URL && url != "about:blank" && !host.ends_with(".sndcdn.com") {
                if soundcloud_url(&url) {
                    let path = url[HOME.len()..].trim_start_matches('/');
                    let _ = dl.send_event(Ev::Ipc(id, format!("tab:navigate:{path}")));
                } else if url.starts_with("https://") {
                    let _ = dl.send_event(Ev::Ipc(id, format!("open:{url}")));
                }
                return false;
            }
            if !host.ends_with(".sndcdn.com") {
                return true;
            }
            let proxy = dl.clone();
            download(url, move |msg| {
                let _ = proxy.send_event(Ev::Js(format!("window.__downloadStatus && window.__downloadStatus({})", serde_json::Value::from(msg))));
            });
            false
        })
        // New windows: SoundCloud pages open as a tab, other sites in the
        // browser; sign-in popups stay, they post the result back to this page.
        .with_new_window_req_handler(move |url, #[allow(unused_variables)] features| {
            let host = url.split_once("://").map(|(_, r)| r.split(['/', '?', '#', ':']).next().unwrap_or("")).unwrap_or("");
            const SIGN_IN: [&str; 4] = ["secure.soundcloud.com", "accounts.google.com", "appleid.apple.com", "www.facebook.com"];
            if !url.starts_with("http") || SIGN_IN.contains(&host) {
                // wry's own popup window on Linux has no size (GTK's minimum) and the opening URL as its title
                #[cfg(target_os = "linux")]
                return sign_in_popup(&features.opener.webview);
                #[cfg(not(target_os = "linux"))]
                return wry::NewWindowResponse::Allow;
            }
            if soundcloud_url(&url) {
                let _ = nw.send_event(Ev::NewTab(url, true));
            } else {
                let _ = open_url(&url);
            }
            wry::NewWindowResponse::Deny
        })
        .with_ipc_handler(move |req| {
            let _ = ipc.send_event(Ev::Ipc(id, req.body().clone()));
        })
        .with_devtools(cfg!(any(debug_assertions, feature = "devtools")))
        .with_back_forward_navigation_gestures(!custom)
        .with_autoplay(true);
    if custom {
        builder = builder.with_initialization_script_for_main_only(format!("window.__tabId = {id};"), true);
    } else {
        // UI=web: poll now-playing from SoundCloud's DOM and overlay our bar/settings
        builder = builder
            .with_initialization_script(include_str!("nowplaying.js"))
            .with_initialization_script_for_main_only(chrome_state(id), true)
            .with_initialization_script_for_main_only(include_str!("shell.js"), true)
            .with_initialization_script_for_main_only(include_str!("chrome.js"), true);
    }
    #[cfg(any(debug_assertions, feature = "devtools"))]
    if trace {
        builder = builder.with_initialization_script(include_str!("trace.js"));
    }
    #[cfg(not(any(debug_assertions, feature = "devtools")))]
    let _ = trace;
    #[cfg(target_os = "linux")]
    {
        let _ = window;
        use wry::WebViewBuilderExtUnix;
        STACK.with(|s| builder.build_gtk(s.get().expect("GTK container set up in main"))).map(View::Wry)
    }
    #[cfg(target_os = "windows")]
    return Ok(View { inner: builder.build_as_child(window)?, html: Default::default() });
    #[cfg(target_os = "macos")]
    builder.build_as_child(window)
}

/// The custom UI's stand-in for <audio> drives the native Go+ player:
/// play:{url, token, volume}, pause, resume, seek:<seconds>, volume:<0-1>, stop.
#[cfg(target_os = "linux")]
fn native_command(player: &mut Option<goplus::Player>, cmd: &str, proxy: &tao::event_loop::EventLoopProxy<Ev>) {
    let emit = native_emit(proxy);
    let (verb, arg) = cmd.split_once(':').unwrap_or((cmd, ""));
    match (verb, player.as_ref()) {
        ("play", _) => {
            *player = None; // the one before stops
            let v: serde_json::Value = serde_json::from_str(arg).unwrap_or_default();
            let (url, token) = (v["url"].as_str().unwrap_or_default().to_string(), v["token"].as_str().unwrap_or_default().to_string());
            match goplus::Player::play(url, token, v["volume"].as_f64().unwrap_or(1.0), emit.clone()) {
                Ok(p) => *player = Some(p),
                Err(e) => emit(&["error"], serde_json::json!({ "paused": true, "error": { "code": 4, "message": e } })),
            }
        }
        ("pause", Some(p)) => p.pause(),
        ("resume", Some(p)) => p.resume(),
        ("seek", Some(p)) => p.seek(arg.parse().unwrap_or(0.0)),
        ("volume", Some(p)) => p.set_volume(arg.parse().unwrap_or(1.0)),
        // A Go+ track the account can only preview: ask yt-dlp for the full one.
        // Resolution takes a few seconds, so it runs off the event loop and
        // comes back as an event; the page keeps its 30 s preview in hand.
        ("yt", _) => {
            *player = None;
            let v: serde_json::Value = serde_json::from_str(arg).unwrap_or_default();
            let artist = v["artist"].as_str().unwrap_or_default().to_string();
            let title = v["title"].as_str().unwrap_or_default().to_string();
            let duration = v["duration"].as_f64().unwrap_or(0.0);
            let volume = v["volume"].as_f64().unwrap_or(1.0);
            let p = proxy.clone();
            std::thread::spawn(move || {
                let event = match stream::search(&artist, &title, duration) {
                    Ok(url) => Ev::Yt(url, volume),
                    Err(e) => Ev::YtFail(e),
                };
                let _ = p.send_event(event);
            });
        }
        ("stop", _) => *player = None,
        _ => {}
    }
}

/// The page's <audio> stand-in, updated from Rust (goplus.rs).
#[cfg(target_os = "linux")]
fn native_emit(proxy: &tao::event_loop::EventLoopProxy<Ev>) -> goplus::Emit {
    let p = proxy.clone();
    std::sync::Arc::new(move |events: &[&str], state: serde_json::Value| {
        let _ = p.send_event(Ev::Js(format!("window.__native && window.__native({}, {state})", serde_json::json!(events))));
    })
}

/// What chrome.js starts from: its tab, the saved settings and accounts.
fn chrome_state(id: u32) -> String {
    format!(
        "window.__tabId = {id}; window.__settings = {}; window.__lastfm = {}; window.__appVersion = '{}'; window.__accounts = {}; window.__oledCss = {}; window.__shellCss = {};",
        load_settings(),
        lastfm::status(),
        env!("CARGO_PKG_VERSION"),
        accounts::load(&data_dir()),
        serde_json::Value::from(include_str!("../themes/OLED.css")),
        serde_json::Value::from(include_str!("shell.css")),
    )
}

/// The tab as a page in the browser's app window, with the same page scripts.
#[cfg(target_os = "linux")]
fn browser_tab(id: u32, bin: &std::path::Path, proxy: &tao::event_loop::EventLoopProxy<Ev>, trace: bool) -> wry::Result<View> {
    // not in frames, nor in the empty page the window starts on
    let main_only = |js: &str| format!("if (window.top === window && location.protocol === 'https:') {{\n{js}\n}}");
    let mut scripts = vec![
        main_only(include_str!("clean.js")),
        include_str!("nowplaying.js").to_string(),
        // __hostFrame: the browser draws the window's frame and buttons, and there is one tab
        main_only(&format!("{} window.__hostFrame = true;\n{}\n{}", chrome_state(id), include_str!("shell.js"), include_str!("chrome.js"))),
    ];
    #[cfg(any(debug_assertions, feature = "devtools"))]
    if trace {
        scripts.push(main_only(include_str!("trace.js")));
    }
    #[cfg(not(any(debug_assertions, feature = "devtools")))]
    let _ = trace;
    let profile = data_dir().join(match accounts::current(&data_dir()).as_str() {
        "default" => "browser".to_string(),
        id => format!("browser-{id}"),
    });
    let (ipc, exit) = (proxy.clone(), proxy.clone());
    let page = browser::open(
        bin,
        &profile,
        scripts,
        move |body| {
            let _ = ipc.send_event(Ev::Ipc(id, body));
        },
        // its window is the app: closing it quits
        move || {
            let _ = exit.send_event(Ev::Tray(tray::Action::Quit));
        },
    )?;
    Ok(View::Browser(page))
}

/// A sign-in popup (Google, Apple, Facebook) in a window of its own: the size
/// the page asks for (else 520x700), over the app, titled by its page, and
/// gone when the page closes it after signing in.
#[cfg(target_os = "linux")]
fn sign_in_popup(opener: &webkit2gtk::WebView) -> wry::NewWindowResponse {
    use gtk::prelude::*;
    use webkit2gtk::{WebViewExt, WindowPropertiesExt};
    let view = webkit2gtk::WebView::with_related_view(opener);
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(520, 700);
    window.set_title("Sign in");
    if let Some(parent) = opener.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok()) {
        window.set_transient_for(Some(&parent));
        window.set_position(gtk::WindowPosition::CenterOnParent);
    }
    window.add(&view);
    let w = window.clone();
    view.connect_ready_to_show(move |v| {
        if let Some(geometry) = v.window_properties().map(|p| p.geometry()) {
            if geometry.width() > 0 && geometry.height() > 0 {
                w.resize(geometry.width().max(420), geometry.height().max(560));
            }
        }
        w.show_all();
    });
    let w = window.clone();
    view.connect_title_notify(move |v| {
        if let Some(t) = v.title().filter(|t| !t.is_empty()) {
            w.set_title(&t);
        }
    });
    let w = window.clone();
    view.connect_close(move |_| unsafe { w.destroy() });
    wry::NewWindowResponse::Create { webview: view }
}

/// "resize:<edge>" from the page's frameless-window edges: n, s, e, w, ne, nw, se, sw.
fn resize_direction(edge: &str) -> Option<tao::window::ResizeDirection> {
    use tao::window::ResizeDirection::*;
    Some(match edge {
        "n" => North,
        "s" => South,
        "e" => East,
        "w" => West,
        "ne" => NorthEast,
        "nw" => NorthWest,
        "se" => SouthEast,
        "sw" => SouthWest,
        _ => return None,
    })
}

/// Opens a link in the default browser.
#[cfg(target_os = "macos")]
fn open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
fn open_url(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

// ShellExecute, not `cmd /C start`: cmd would run whatever follows an & in the URL.
#[cfg(target_os = "windows")]
fn open_url(url: &str) -> Result<(), String> {
    use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    use windows::core::{HSTRING, PCWSTR, w};
    let r = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(url), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    // "greater than 32" is success
    if r.0 as usize > 32 { Ok(()) } else { Err(format!("Could not open the browser (ShellExecute {})", r.0 as usize)) }
}

// custom.html with cached styles, shared shell, settings, hls.js
fn custom_html(settings: &serde_json::Value, initial_url: &str) -> String {
    // SoundCloud's own component CSS, cached by save_styles(), and the build of
    // their site it came from (so the page knows when to collect it again).
    let cached: serde_json::Value = std::fs::read_to_string(styles_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let css = cached["css"].as_str().unwrap_or("").replace("</style", "<\\/style");
    let version = serde_json::to_string(cached["version"].as_str().unwrap_or("")).unwrap();
    let icons = cached["icons"].to_string().replace("</script", "<\\/script");
    drop(cached);
    let lastfm = lastfm::status().to_string().replace("</script", "<\\/script");
    // clean.js for the page to run in embedded SoundCloud pages (see prepFrame)
    let clean = serde_json::to_string(include_str!("clean.js")).unwrap().replace("</script", "<\\/script");
    // as chrome.js gets them (chrome_state): accounts, version, the OLED theme
    let accounts = accounts::load(&data_dir()).to_string().replace("</script", "<\\/script");
    let oled = serde_json::Value::from(include_str!("../themes/OLED.css")).to_string().replace("</script", "<\\/script");
    let init_path = initial_url.strip_prefix("https://soundcloud.com/").unwrap_or("").trim_start_matches('/');
    let init_path = serde_json::to_string(init_path).unwrap().replace("</script", "<\\/script");
    let app_version = env!("CARGO_PKG_VERSION");
    // Split the static template first so the cached CSS and HLS bundle are
    // copied into the final document only once.
    let (head, rest) = include_str!("custom.html").split_once("/*SC_STYLES*/").unwrap();
    let (styles, rest) = rest.split_once("/*SHELL_CSS*/").unwrap();
    let (body, tail) = rest.split_once("/*HLS_JS*/").unwrap();
    let shell_css = include_str!("shell.css");
    let shell = include_str!("shell.js");
    let hls = include_str!("../vendor/hls.min.js");
    let init = format!(
        "window.__scStylesVersion = {version}; window.__scIcons = {icons}; window.__settings = {settings}; window.__lastfm = {lastfm}; window.__cleanJs = {clean}; window.__accounts = {accounts}; window.__appVersion = '{app_version}'; window.__oledCss = {oled}; window.__initialPath = {init_path};"
    );
    let next = "</script><script>";
    [head, &css, styles, shell_css, body, &init, next, shell, next, hls, tail].concat()
}

// Our page, served as https://soundcloud.com/ so SoundCloud's API, license
// server and session cookie accept it (wry's load_html gives it no origin).
#[cfg(target_os = "macos")]
fn load_custom(webview: &wry::WebView, settings: &serde_json::Value, initial_url: &str) {
    use objc2_foundation::{NSString, NSURL};
    use wry::WebViewExtMacOS;
    let html = custom_html(settings, initial_url);
    let base = NSURL::URLWithString(&NSString::from_str("https://soundcloud.com/"));
    unsafe { webview.webview().loadHTMLString_baseURL(&NSString::from_str(&html), base.as_deref()) };
}

// As on macOS: our page under soundcloud.com's origin. WebKitGTK only; a
// browser's window would need the page served to it (as Windows does).
#[cfg(target_os = "linux")]
fn load_custom(webview: &View, settings: &serde_json::Value, initial_url: &str) {
    use webkit2gtk::WebViewExt;
    use wry::WebViewExtUnix;
    match webview {
        View::Wry(v) => v.webview().load_html(&custom_html(settings, initial_url), Some("https://soundcloud.com/")),
        View::Browser(page) => {
            eprintln!("custom ui: not available in a browser's window, loading soundcloud.com");
            page.load(initial_url);
        }
    }
}

// WebView2 can't load a string under a chosen origin (NavigateToString gives
// an opaque one), so answer one made-up soundcloud.com address with our page
// and navigate there. SoundCloud's service worker (scope /) would answer that
// navigation itself, so this webview bypasses service workers first.
#[cfg(target_os = "windows")]
const APP_URL: &str = "https://soundcloud.com/__app";

#[cfg(target_os = "windows")]
fn load_custom(webview: &View, settings: &serde_json::Value, initial_url: &str) {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, WebResourceRequestedEventHandler, take_pwstr};
    use windows::Win32::UI::Shell::SHCreateMemStream;
    use windows::core::{HSTRING, PWSTR};
    use wry::WebViewExtWindows;
    let html = webview.html.clone();
    let first = html.replace(Some(custom_html(settings, initial_url).into_bytes())).is_none();
    let (wv, env) = (webview.webview(), webview.environment());
    let result = (|| -> windows::core::Result<()> {
        if first {
            add_filter(&wv, APP_URL)?;
            let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                unsafe {
                    let mut uri = PWSTR::null();
                    args.Request()?.Uri(&mut uri)?;
                    if take_pwstr(uri) == APP_URL {
                        let headers = HSTRING::from("Content-Type: text/html; charset=utf-8\nCache-Control: no-store");
                        let body = html.borrow().as_deref().and_then(|b| SHCreateMemStream(Some(b)));
                        args.SetResponse(&env.CreateWebResourceResponse(body.as_ref(), 200, &HSTRING::from("OK"), &headers)?)?;
                    }
                }
                Ok(())
            }));
            let mut token = 0;
            unsafe { wv.add_WebResourceRequested(&handler, &mut token)? };
        }
        // Network.enable, then the bypass (ignored without it), then navigate.
        let (wv2, nav) = (wv.clone(), wv.clone());
        let then_navigate = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, _| {
            if let Err(e) = result {
                eprintln!("custom ui: service workers not bypassed: {e}");
            }
            unsafe { nav.Navigate(&HSTRING::from(APP_URL)) }
        }));
        let then_bypass = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, _| unsafe {
            wv2.CallDevToolsProtocolMethod(&HSTRING::from("Network.setBypassServiceWorker"), &HSTRING::from(r#"{"bypass":true}"#), &then_navigate)
        }));
        unsafe { wv.CallDevToolsProtocolMethod(&HSTRING::from("Network.enable"), &HSTRING::from("{}"), &then_bypass) }
    })();
    if let Err(e) = result {
        eprintln!("custom ui: could not load: {e}");
    }
}

/// Microphone permission for soundcloud.com in this tab's profile: Chromium
/// shows output device ids only to a site holding it (sink.js picks the
/// device and keeps getUserMedia from the page). `allow` false puts it back.
#[cfg(target_os = "windows")]
fn audio_permission(webview: &wry::WebView, allow: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DEFAULT, ICoreWebView2_13,
        ICoreWebView2Profile4,
    };
    use webview2_com::SetPermissionStateCompletedHandler;
    use windows::core::{HSTRING, Interface};
    use wry::WebViewExtWindows;
    let wv = webview.webview();
    let page = wv.clone();
    let result = (|| -> windows::core::Result<()> {
        let profile = unsafe { wv.cast::<ICoreWebView2_13>()?.Profile()? }.cast::<ICoreWebView2Profile4>()?;
        // the page waits on this, so it hears back even on failure
        let done = SetPermissionStateCompletedHandler::create(Box::new(move |r| {
            if let Err(e) = &r {
                eprintln!("audio: permission not set: {e}");
            }
            if allow {
                unsafe { page.ExecuteScript(&HSTRING::from("window.__audioAllowed && window.__audioAllowed()"), None)? };
            }
            Ok(())
        }));
        let state = if allow { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DEFAULT };
        unsafe { profile.SetPermissionState(COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, &HSTRING::from("https://soundcloud.com"), state, &done) }
    })();
    if let Err(e) = result {
        eprintln!("audio: permission not set: {e}");
    }
}

/// Have WebResourceRequested handlers called for requests matching `filter`
/// (`*` and `?` wildcards), from pages, frames and workers.
#[cfg(target_os = "windows")]
fn add_filter(wv: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2, filter: &str) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL, ICoreWebView2_22,
    };
    use windows::core::{HSTRING, Interface};
    unsafe {
        wv.cast::<ICoreWebView2_22>()?.AddWebResourceRequestedFilterWithRequestSourceKinds(
            &HSTRING::from(filter),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )
    }
}

// "SNAP <path>" on stdin: save a PNG of the page (for checking the UI without
// a human; on macOS without screen-recording permission).
#[cfg(target_os = "windows")]
fn snapshot(webview: &wry::WebView, path: String) {
    use webview2_com::{CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG};
    use windows::Win32::{System::Com::{STGM_CREATE, STGM_SHARE_DENY_NONE, STGM_WRITE}, UI::Shell::SHCreateStreamOnFileW};
    use windows::core::HSTRING;
    use wry::WebViewExtWindows;
    let result = unsafe { SHCreateStreamOnFileW(&HSTRING::from(&path), (STGM_CREATE | STGM_WRITE | STGM_SHARE_DENY_NONE).0) }.and_then(|file| {
        let done = CapturePreviewCompletedHandler::create(Box::new(move |result| {
            match result {
                Ok(()) => println!("[snap] saved {path}"),
                Err(e) => println!("[snap] failed: {e}"),
            }
            Ok(())
        }));
        unsafe { webview.webview().CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &file, &done) }
    });
    if let Err(e) = result {
        println!("[snap] failed: {e}");
    }
}

#[cfg(target_os = "linux")]
fn snapshot(webview: &View, path: String) {
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
    use wry::WebViewExtUnix;
    let View::Wry(webview) = webview else { return println!("[snap] failed: not supported in a browser's window") };
    webview.webview().snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, gtk::gio::Cancellable::NONE, move |result| {
        let saved = result.map_err(|e| e.to_string()).and_then(|surface| {
            let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
            surface.write_to_png(&mut file).map_err(|e| e.to_string())
        });
        match saved {
            Ok(()) => println!("[snap] saved {path}"),
            Err(e) => println!("[snap] failed: {e}"),
        }
    });
}

#[cfg(target_os = "macos")]
fn snapshot(webview: &wry::WebView, path: String) {
    use block2::RcBlock;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSString};
    use wry::WebViewExtMacOS;
    let done = RcBlock::new(move |image: *mut NSImage, _err: *mut NSError| {
        let png = unsafe { image.as_ref() }
            .and_then(|i| i.TIFFRepresentation())
            .and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff))
            .and_then(|rep| unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) });
        match png {
            Some(data) => {
                data.writeToFile_atomically(&NSString::from_str(&path), true);
                println!("[snap] saved {path}");
            }
            None => println!("[snap] failed"),
        }
    });
    unsafe { webview.webview().takeSnapshotWithConfiguration_completionHandler(None, &done) };
}

/// Saves `url` to the Downloads folder under the server's file name, telling
/// the page when it starts and how it ended.
fn download(url: String, notify: impl Fn(String) + Send + 'static) {
    std::thread::spawn(move || {
        notify("Downloading…".into());
        let result = (|| -> Result<String, String> {
            let res = ureq::get(&url).call().map_err(|e| e.to_string())?;
            let header = res.headers().get("content-disposition").and_then(|v| v.to_str().ok()).unwrap_or("");
            let fallback = url.split(['?', '#']).next().unwrap_or("").rsplit('/').next().unwrap_or("");
            let name = safe_file_name(&disposition_name(header).unwrap_or_else(|| fallback.to_string()));
            let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).unwrap_or_default();
            let dir = std::path::Path::new(&home).join("Downloads");
            let (stem, ext) = match name.rfind('.') {
                Some(i) if i > 0 => (&name[..i], &name[i..]),
                _ => (name.as_str(), ""),
            };
            let path = (0..)
                .map(|n| dir.join(if n == 0 { name.clone() } else { format!("{stem} ({n}){ext}") }))
                .find(|p| !p.exists())
                .unwrap();
            // Written beside it first, so a failed download leaves no half file.
            let part = path.with_extension("part");
            let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
            let copied = std::io::copy(&mut res.into_body().into_reader(), &mut file);
            if let Err(e) = copied {
                let _ = std::fs::remove_file(&part);
                return Err(e.to_string());
            }
            std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
            Ok(path.file_name().unwrap_or_default().to_string_lossy().into_owned())
        })();
        notify(match result {
            Ok(name) => format!("Downloaded {name}"),
            Err(e) => format!("Download failed: {e}"),
        });
    });
}

/// `filename*=UTF-8''…` (percent-encoded) or `filename="…"` from a
/// Content-Disposition header.
fn disposition_name(header: &str) -> Option<String> {
    for part in header.split(';').map(str::trim) {
        if let Some(v) = part.strip_prefix("filename*=") {
            let v = v.splitn(3, '\'').nth(2).unwrap_or(v);
            let mut bytes = Vec::new();
            let mut it = v.bytes();
            while let Some(b) = it.next() {
                let hex = |b: Option<u8>| b.and_then(|b| (b as char).to_digit(16));
                if b == b'%' {
                    match (hex(it.next()), hex(it.next())) {
                        (Some(h), Some(l)) => bytes.push((h * 16 + l) as u8),
                        _ => return None,
                    }
                } else {
                    bytes.push(b);
                }
            }
            return String::from_utf8(bytes).ok().filter(|s| !s.is_empty());
        }
    }
    header.split(';').map(str::trim).find_map(|p| p.strip_prefix("filename=")).map(|v| v.trim_matches('"').to_string()).filter(|s| !s.is_empty())
}

/// A name that can't leave the Downloads folder or be hidden.
fn safe_file_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    if clean.is_empty() { "download".into() } else { clean }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn download_names() {
        assert_eq!(disposition_name(r#"attachment; filename="Song - Mix.mp3""#).as_deref(), Some("Song - Mix.mp3"));
        assert_eq!(disposition_name("attachment; filename*=UTF-8''%E5%A7%8B%E7%A5%96%20(Sah).wav; filename=\"x.wav\"").as_deref(), Some("始祖 (Sah).wav"));
        assert_eq!(disposition_name("inline"), None);
        assert_eq!(safe_file_name("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(safe_file_name("a/b:c.mp3"), "a_b_c.mp3");
        assert_eq!(safe_file_name(".."), "download");
    }

    #[test]
    fn sc_key_parsing() {
        let html = r#"<link rel="stylesheet" href="https://a-v2.sndcdn.com/assets/app.css"><script src="https://a-v2.sndcdn.com/assets/0-abc.js"></script><script src="https://a-v2.sndcdn.com/assets/1-def.js"></script>"#;
        assert_eq!(extract_quoted(html, r#"<link rel="stylesheet" href=""#, false, ""), vec!["https://a-v2.sndcdn.com/assets/app.css"]);
        assert_eq!(extract_quoted(html, "https://a-v2.sndcdn.com/assets/", true, ".js"), vec!["https://a-v2.sndcdn.com/assets/0-abc.js", "https://a-v2.sndcdn.com/assets/1-def.js"]);
        let js = r#"foo({client_id:"short",client_id:"a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6",client_application_id:12345});__FOLLOWS_SIGNATURE_SECRET__="sec99";"#;
        let (cid, app, sec) = parse_sc_keys(js).unwrap();
        assert_eq!(cid, "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6");
        assert_eq!(app.as_deref(), Some("12345"));
        assert_eq!(sec.as_deref(), Some("sec99"));
    }

    #[test]
    fn sc_short_link_helpers() {
        assert_eq!(validate_short_url("https://on.soundcloud.com/1AunHk7opTr5MVrvrM"), Some("https://on.soundcloud.com/1AunHk7opTr5MVrvrM"));
        assert_eq!(validate_short_url("https://on.soundcloud.com/"), None);
        assert_eq!(validate_short_url("https://evil.com/abc"), None);
        assert_eq!(validate_short_url("https://on.soundcloud.com/foo@evil.com"), None);
        assert_eq!(validate_short_url("http://on.soundcloud.com/abc"), None);
        assert_eq!(
            normalize_sc_url("https://soundcloud.com/1eternal/live/s-abc?ref=sc-messaging&si=123#t=1:00").as_deref(),
            Some("https://soundcloud.com/1eternal/live/s-abc")
        );
        assert_eq!(normalize_sc_url("https://m.soundcloud.com/disciple/box-breathing/").as_deref(), Some("https://soundcloud.com/disciple/box-breathing"));
        assert_eq!(normalize_sc_url("https://evil.com/disciple/box-breathing"), None);
        assert_eq!(normalize_sc_url("https://soundcloud.com/"), None);
    }
}

#[cfg(target_os = "macos")]
fn data_dir() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_default();
    std::path::Path::new(&home).join("Library/Application Support/fairplay-spike")
}

#[cfg(target_os = "windows")]
fn data_dir() -> std::path::PathBuf {
    std::path::Path::new(&std::env::var("APPDATA").unwrap_or_default()).join("fairplay-spike")
}

// $XDG_DATA_HOME/fairplay-spike, usually ~/.local/share/fairplay-spike
#[cfg(target_os = "linux")]
fn data_dir() -> std::path::PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|d| !d.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::Path::new(&std::env::var("HOME").unwrap_or_default()).join(".local/share"))
        .join("fairplay-spike")
}

/// Run as an AppImage: a launcher in the app grid, with our icon, for wherever
/// the file is now. That is the AppImage's whole install.
#[cfg(target_os = "linux")]
fn appimage_launcher() {
    let Some(appimage) = std::env::var_os("APPIMAGE") else { return };
    let (dir, icon) = (data_dir(), data_dir().join("icon.png"));
    let Some(share) = dir.parent() else { return };
    let entry = format!(
        "[Desktop Entry]
Type=Application
Name=SoundCloud
Exec=\"{}\"
Icon={}
Categories=AudioVideo;Audio;Music;
StartupWMClass=soundcloud-rust
Terminal=false
",
        appimage.to_string_lossy(),
        icon.display()
    );
    let path = share.join("applications/soundcloud-rust-appimage.desktop");
    if std::fs::read_to_string(&path).is_ok_and(|old| old == entry) {
        return;
    }
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&icon, include_bytes!("icons/app.png"));
    let _ = std::fs::create_dir_all(share.join("applications"));
    let _ = std::fs::write(&path, entry);
}

/// One app per data folder: a second launch (the Start menu while we sit in
/// the tray) has the first show its window, and returns true. The first
/// listens on a local port, kept in the `instance` file. MULTI=1 starts anyway.
#[cfg(not(target_os = "macos"))]
fn already_running(show: impl Fn() + Send + 'static) -> bool {
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, TcpListener, TcpStream};
    const ASK: &[u8; 16] = b"sc-desktop show\n";
    let file = data_dir().join("instance");
    let port = std::fs::read_to_string(&file).ok().and_then(|p| p.trim().parse::<u16>().ok()).filter(|_| std::env::var_os("MULTI").is_none());
    if let Some(mut first) = port.and_then(|p| TcpStream::connect((Ipv4Addr::LOCALHOST, p)).ok()) {
        // Windows lets only the app just launched (us) hand over the foreground
        #[cfg(windows)]
        unsafe {
            use windows::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        let _ = first.set_read_timeout(Some(std::time::Duration::from_secs(2)));
        let mut reply = [0; 2];
        // anything else on a stale port doesn't answer "ok"
        if first.write_all(ASK).is_ok() && first.read_exact(&mut reply).is_ok() && &reply == b"ok" {
            return true;
        }
    }
    let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)) else { return false };
    let _ = std::fs::create_dir_all(data_dir());
    let _ = std::fs::write(&file, listener.local_addr().map(|a| a.port().to_string()).unwrap_or_default());
    std::thread::spawn(move || {
        for mut other in listener.incoming().flatten() {
            let _ = other.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            let mut ask = [0; 16];
            if other.read_exact(&mut ask).is_ok() && &ask == ASK {
                let _ = other.write_all(b"ok");
                show();
            }
        }
    });
    false
}

fn styles_path() -> std::path::PathBuf {
    data_dir().join("sc-styles.json")
}

// The settings panel's choices; anything missing falls back to the default.
fn load_settings() -> serde_json::Value {
    let mut s = serde_json::json!({ "navButtons": true, "downloadButton": true, "downloadBarButton": true, "downloadUseAccount": true, "minimizeToTray": true, "autoUpdate": true, "theme": "dark", "discord": true, "adblock": true, "lastfm": false });
    if let Some(saved) = std::fs::read_to_string(data_dir().join("settings.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.as_object().cloned())
    {
        for (k, v) in saved {
            s[k] = v;
        }
    }
    s
}

fn save_settings(s: &serde_json::Value) {
    let _ = std::fs::create_dir_all(data_dir());
    if let Err(e) = std::fs::write(data_dir().join("settings.json"), s.to_string()) {
        eprintln!("settings: could not save: {e}");
    }
}

fn save_styles(json: &str) {
    let path = styles_path();
    let _ = std::fs::create_dir_all(path.parent().unwrap());
    match std::fs::write(&path, json) {
        Ok(()) => eprintln!("styles: cached {} KB", json.len() / 1024),
        Err(e) => eprintln!("styles: could not cache: {e}"),
    }
}

// The standard macOS menu bar. Without an Edit menu, text fields get no
// Cmd+A/C/V/X/Z (macOS routes them through its key equivalents), and without
// the app menu there's no Cmd+Q/H. (WebView2 handles Ctrl+A/C/V itself.)
#[cfg(target_os = "macos")]
fn app_menu() -> muda::Menu {
    use muda::{Menu, PredefinedMenuItem as P, Submenu};
    let sep = || P::separator();
    let menu = Menu::new();
    let app = Submenu::with_items(
        "SoundCloud",
        true,
        &[&P::about(None, None), &sep(), &P::services(None), &sep(), &P::hide(None), &P::hide_others(None), &P::show_all(None), &sep(), &P::quit(None)],
    )
    .unwrap();
    let edit = Submenu::with_items(
        "Edit",
        true,
        &[&P::undo(None), &P::redo(None), &sep(), &P::cut(None), &P::copy(None), &P::paste(None), &P::select_all(None)],
    )
    .unwrap();
    let window = Submenu::with_items("Window", true, &[&P::minimize(None), &P::maximize(None), &P::fullscreen(None), ]).unwrap();
    menu.append_items(&[&app, &edit, &window]).unwrap();
    menu.init_for_nsapp();
    menu
}

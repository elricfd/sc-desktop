// Windows: the exe's icon, and "SoundCloud" for Task Manager, the volume mixer and media controls.
fn main() {
    // Last.fm key baked in by option_env! (src/lastfm.rs)
    println!("cargo:rerun-if-env-changed=LASTFM_API_KEY");
    println!("cargo:rerun-if-env-changed=LASTFM_SECRET");
    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/icons/soundcloud-win.ico")
            .set("FileDescription", "SoundCloud")
            .set("ProductName", "SoundCloud")
            .set("OriginalFilename", "SoundCloud.exe");
        res.compile().expect("Windows resources");
    }
}

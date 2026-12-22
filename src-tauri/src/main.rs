//! ACT (Ashley's Code Tutor): the window, the menus, and quitting safely. The app itself is the
//! web page in build.noindex/web (embedded at build time); bridge.rs is how the page asks for
//! native things (files, running code, the tutor).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod appicon;
mod bridge;
mod events;
mod runner;
mod store;
mod system;
mod tutor;

use serde_json::json;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::window::Color;
use tauri::{
    AppHandle, Manager, RunEvent, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent, Wry,
};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

/// ACT's full name, from `description` in Cargo.toml. The short name, "ACT", is `productName` in
/// tauri.conf.json; build.sh puts it in the bundle, and the menus read it from the app (review FR09).
/// web/index.html's <title> is a copy for the page, and tools/check.sh checks that it matches.
const APP_NAME: &str = env!("CARGO_PKG_DESCRIPTION");
/// What's remembered about the window between launches.
const WINDOW_STATE: StateFlags = StateFlags::SIZE
    .union(StateFlags::POSITION)
    .union(StateFlags::MAXIMIZED);

static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);
static QUITTING: AtomicBool = AtomicBool::new(false);
static QUIT_HELD: AtomicBool = AtomicBool::new(false);
static QUIT_ATTEMPT: AtomicU64 = AtomicU64::new(0);

fn main() -> tauri::Result<()> {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![bridge::bridge])
        .setup(|app| {
            events::init(app.handle().clone());
            store::ensure_folders();
            if let Ok(res) = app.path().resource_dir() {
                store::sync_knowledge(&res);
                system::set_resources(res);
            }
            appicon::restore();
            app.set_menu(build_menu(app.handle())?)?;
            app.on_menu_event(|app, ev| {
                if ev.id().as_ref() == "quit" {
                    begin_quit(app);
                } else {
                    events::emit("menu", json!({ "action": ev.id().as_ref() }));
                }
            });

            let mut builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title(APP_NAME)
                    .inner_size(1560.0, 940.0)
                    .min_inner_size(1100.0, 640.0)
                    .center()
                    // Only the app's own page may load; links open in the default browser.
                    .on_navigation(|url| {
                        // Not data: or blob: documents: they couldn't reach the bridge, but they could
                        // replace ACT's page (audit ACT-B07).
                        let own = url.scheme() == "tauri"
                            || url.host_str() == Some("tauri.localhost")
                            || url.scheme() == "about";
                        if !own {
                            system::open_url(url.as_str());
                        }
                        own
                    });
            // ACT_SELFTEST=<script.js> runs a test script once the page has loaded.
            if let Ok(path) = std::env::var("ACT_SELFTEST") {
                if let Ok(js) = std::fs::read_to_string(path) {
                    builder = builder.initialization_script(format!(
                        "window.addEventListener('DOMContentLoaded', function () {{\n{js}\n}});"
                    ));
                }
            }
            let window = builder.build()?;
            set_window_color(&window, window.theme().unwrap_or(Theme::Dark));
            let w = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::ThemeChanged(theme) = event {
                    set_window_color(&w, *theme);
                }
            });
            let _ = window.restore_state(WINDOW_STATE);
            keep_running_in_background(&window);
            Ok(())
        })
        .build(tauri::generate_context!())?;

    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Ready => quit_event::install(app),
        RunEvent::ExitRequested { api, .. } if !QUITTING.load(Ordering::SeqCst) => {
            api.prevent_exit();
            begin_quit(app);
        }
        RunEvent::WindowEvent {
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if !QUITTING.load(Ordering::SeqCst) => {
            api.prevent_close();
            begin_quit(app);
        }
        _ => {}
    });
    Ok(())
}

/// Quitting: let the page save open files first, with a short safety timeout.
fn begin_quit(app: &AppHandle) {
    if QUIT_REQUESTED.swap(true, Ordering::SeqCst) {
        return;
    }
    if system::dev_mode() {
        eprintln!("[app] quitting: asking the page to save");
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(
            "(async () => { let go = true; try { if (window.ACT && ACT.app && ACT.app.quitting) go = await ACT.app.quitting(); } catch (e) {} \
             if (go) window.__TAURI__.core.invoke('bridge', { cmd: 'app.quitNow', args: {} }); })();",
        );
    }
    // If the page doesn't answer, quit anyway after 2 s, unless it's holding the quit to ask you
    // about changes it couldn't save.
    let attempt = QUIT_ATTEMPT.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        if QUIT_ATTEMPT.load(Ordering::SeqCst) == attempt && !QUIT_HELD.load(Ordering::SeqCst) {
            quit_now(&handle);
        }
    });
}

/// The page is asking you about unsaved changes: the quit waits for your answer (review R2).
pub fn hold_quit() {
    QUIT_HELD.store(true, Ordering::SeqCst);
}

/// You chose to stay: ACT keeps running, and a later quit starts over.
pub fn cancel_quit() {
    QUIT_HELD.store(false, Ordering::SeqCst);
    QUIT_ATTEMPT.fetch_add(1, Ordering::SeqCst);
    QUIT_REQUESTED.store(false, Ordering::SeqCst);
}

pub fn quit_now(app: &AppHandle) {
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    if system::dev_mode() {
        eprintln!("[app] quit");
    }
    runner::stop_now();
    tutor::stop_all();
    let _ = app.save_window_state(WINDOW_STATE);
    app.exit(0);
}

/// macOS asks apps to quit with an Apple Event: the Dock's Quit, and logging out, restarting or shutting
/// down. Tauri lets those end ACT at once, without saving, so ACT answers them itself and quits like ⌘Q.
#[cfg(target_os = "macos")]
mod quit_event {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject};
    use objc2::{
        class, define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly,
    };
    use tauri::AppHandle;

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "ACTQuitEventHandler"]
        #[ivars = AppHandle]
        struct Handler;

        impl Handler {
            #[unsafe(method(handleQuit:withReplyEvent:))]
            fn handle_quit(&self, _event: &AnyObject, _reply: &AnyObject) {
                super::begin_quit(self.ivars());
            }
        }
    );

    /// Called once the app has finished launching (`AppKit` puts in its own handler before that).
    pub fn install(app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let handler = Handler::alloc(mtm).set_ivars(app.clone());
        let handler: Retained<Handler> = unsafe { msg_send![super(handler), init] };
        let core_events = u32::from_be_bytes(*b"aevt"); // kCoreEventClass
        let quit = u32::from_be_bytes(*b"quit"); // kAEQuitApplication
        unsafe {
            let manager: Retained<AnyObject> =
                msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            let _: () = msg_send![&manager, setEventHandler: &*handler, andSelector: sel!(handleQuit:withReplyEvent:), forEventClass: core_events, andEventID: quit];
        }
        // The event manager doesn't keep the handler alive, and it's needed until ACT quits.
        std::mem::forget(handler);
    }
}

/// The window's own color follows light or dark mode, matching the page's top bar. macOS draws the
/// title bar in it, and it shows for a moment before the page does.
fn set_window_color(window: &WebviewWindow, theme: Theme) {
    let color = match theme {
        Theme::Light => Color(248, 248, 248, 255), // --bg-side in light mode
        _ => Color(24, 24, 24, 255),               // --bg-side in dark mode
    };
    let _ = window.set_background_color(Some(color));
}

/// `WKWebView` slows timers in windows that aren't in front; ACT's typing and idle chatter need them.
fn keep_running_in_background(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(|wv| unsafe {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        let view = wv.inner().cast::<AnyObject>();
        if view.is_null() {
            return;
        }
        let config: *mut AnyObject = msg_send![&*view, configuration];
        if config.is_null() {
            return;
        }
        let prefs: *mut AnyObject = msg_send![&*config, preferences];
        if prefs.is_null() {
            return;
        }
        let responds: bool =
            msg_send![&*prefs, respondsToSelector: objc2::sel!(setInactiveSchedulingPolicy:)];
        if responds {
            // WKInactiveSchedulingPolicyNone
            let _: () = msg_send![&*prefs, setInactiveSchedulingPolicy: 2isize];
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

#[allow(
    clippy::too_many_lines,
    reason = "the whole menu bar, an item a line, in the order it's shown"
)]
fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item =
        |id: &str, title: &str, accel: Option<&str>| MenuItem::with_id(app, id, title, true, accel);
    let sep = || PredefinedMenuItem::separator(app);
    let name = app.package_info().name.clone();

    let app_menu = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &item("about", &format!("About {APP_NAME}"), None)?,
            &sep()?,
            &item("settings", "Settings…", None)?,
            &sep()?,
            &PredefinedMenuItem::hide(app, Some(&format!("Hide {name}")))?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &sep()?,
            // Our own Quit (not the built-in one), so open files are saved first.
            &item("quit", &format!("Quit {name}"), Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("home", "Choose a Course…", Some("CmdOrCtrl+Shift+L"))?,
            &item("character", "Change Tutor Character…", None)?,
            &item("new-file", "New File…", Some("CmdOrCtrl+N"))?,
            &sep()?,
            &item("save", "Save", Some("CmdOrCtrl+S"))?,
            &item("reset-lesson", "Reset Lesson Code…", None)?,
            &item(
                "reveal",
                if cfg!(windows) {
                    "Show Lesson Files in Explorer"
                } else {
                    "Show Lesson Files in Finder"
                },
                None,
            )?,
            &sep()?,
            &item("settings", "Preferences…", Some("CmdOrCtrl+Comma"))?,
            &sep()?,
            &PredefinedMenuItem::close_window(app, Some("Close Window"))?,
        ],
    )?;
    // Undo/copy/paste go to the web page, where the editor handles them like VS Code does.
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &sep()?,
            &item("ask", "Ask the Tutor About Selection", Some("CmdOrCtrl+K"))?,
            &item("clear-highlights", "Clear Highlights", None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item("palette", "Command Palette…", Some("CmdOrCtrl+Shift+P"))?,
            &item(
                "toggle-lessons",
                "Toggle Lesson Tabs",
                Some("CmdOrCtrl+Alt+B"),
            )?,
            &item("minimap", "Toggle Minimap", None)?,
            &item("word-wrap", "Toggle Word Wrap (⌥Z)", None)?,
            &sep()?,
            &item("zoom-in", "Zoom In", Some("CmdOrCtrl+Equal"))?,
            &item("zoom-out", "Zoom Out", Some("CmdOrCtrl+Minus"))?,
            &item("zoom-reset", "Reset Zoom", Some("CmdOrCtrl+Digit0"))?,
            &sep()?,
            &PredefinedMenuItem::fullscreen(app, Some("Enter Full Screen"))?,
        ],
    )?;
    let run = Submenu::with_items(
        app,
        "Run",
        true,
        &[
            &item("run", "Run", Some("CmdOrCtrl+R"))?,
            &item("build", "Build Only", Some("CmdOrCtrl+Shift+B"))?,
            &item("stop", "Stop", Some("CmdOrCtrl+Period"))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &run, &window])
}

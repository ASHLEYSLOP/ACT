//! Small operating-system helpers: opening links, showing files, test/dev switches, the resources folder,
//! and keeping the Mac from napping ACT while the tutor replies.
//!
//! The `windows` branches here and in tutor.rs are untested: ACT has only been built for macOS so far (Windows is a later goal).

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

static RESOURCES: OnceLock<PathBuf> = OnceLock::new();

pub fn set_resources(dir: PathBuf) {
    let _ = RESOURCES.set(dir);
}

/// The app's Resources folder (knowledge library, icons).
pub fn resources() -> PathBuf {
    RESOURCES
        .get()
        .cloned()
        .unwrap_or_else(|| PathBuf::from("."))
}

/// ACT_DEV or a self-test script: page logs go to the terminal.
pub fn dev_mode() -> bool {
    std::env::var_os("ACT_DEV").is_some() || std::env::var_os("ACT_SELFTEST").is_some()
}

/// Test runs (a scratch data folder or a self-test script) never touch the real app in Finder.
pub fn test_mode() -> bool {
    std::env::var_os("ACT_SELFTEST").is_some() || std::env::var_os("ACT_DATA_DIR").is_some()
}

/// Opens a web link in the default browser.
pub fn open_url(url: &str) {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return;
    }
    #[cfg(target_os = "macos")]
    start(Command::new("open").arg(url));
    #[cfg(target_os = "windows")]
    start(Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]));
    #[cfg(all(unix, not(target_os = "macos")))]
    start(Command::new("xdg-open").arg(url));
}

/// Shows a file or folder selected in Finder (or Explorer).
pub fn reveal(path: &Path) {
    #[cfg(target_os = "macos")]
    start(Command::new("open").arg("-R").arg(path));
    #[cfg(target_os = "windows")]
    start(Command::new("explorer").arg(format!("/select,{}", path.display())));
    #[cfg(all(unix, not(target_os = "macos")))]
    start(Command::new("xdg-open").arg(path.parent().unwrap_or(path)));
}

/// Starts a helper (`open`, …) and waits for it on its own thread, so it doesn't linger as a zombie
/// process until ACT quits (audit ACT-B13).
fn start(cmd: &mut Command) {
    if let Ok(mut child) = cmd.spawn() {
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

pub fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// While one of these is alive, macOS doesn't slow ACT down in the background (App Nap). Ends when dropped.
#[cfg(target_os = "macos")]
pub struct Activity(
    objc2::rc::Retained<objc2::runtime::ProtocolObject<dyn objc2_foundation::NSObjectProtocol>>,
);

#[cfg(target_os = "macos")]
impl Activity {
    pub fn begin(reason: &str) -> Activity {
        use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
        let token = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
            NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
            &NSString::from_str(reason),
        );
        Activity(token)
    }
}

#[cfg(target_os = "macos")]
impl Drop for Activity {
    fn drop(&mut self) {
        unsafe { objc2_foundation::NSProcessInfo::processInfo().endActivity(&self.0) };
    }
}

#[cfg(not(target_os = "macos"))]
pub struct Activity;

#[cfg(not(target_os = "macos"))]
impl Activity {
    pub fn begin(_reason: &str) -> Activity {
        Activity
    }
}

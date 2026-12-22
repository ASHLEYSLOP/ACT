//! ACT's data folder: ~/Library/Application Support/ACT on a Mac (%APPDATA%\ACT on Windows; `ACT_DATA_DIR`
//! points tests at another folder). Everything the learner makes is here:
//!   settings.json                       preferences: name and avatar, the tutor's model and effort, skill
//!                                       level, colors, sounds, editor and terminal options, last course
//!   tracks/<track>/state.json           current lesson, started and finished lessons, added lessons, the
//!                                       chosen tutor character, the tutor's conversation id
//!   tracks/<track>/chat.json            the tutor conversation
//!   tracks/<track>/lessons/<n>/...      the learner's files for each lesson
//!   tutor/                              the tutor's working folder (Claude Code runs here)
//!   tutor/knowledge/                    reference library copied from the app on every launch
//!   builds/                             compiler output
//!   app-icon.png                        the app icon picked in Preferences
//! Three more places hold ACT's things, written by others and not moved by `ACT_DATA_DIR` (audit
//! ACT-B14):
//!   ~/Library/Application Support/local.act.codetutor/.window-state.json   the window's size and place
//!                                       (Tauri's window-state plugin, under the bundle id)
//!   ~/Library/WebKit/local.act.codetutor/  the page's localStorage: the pane sizes ("act.layout")
//!   ~/.claude/projects/<the tutor folder's path>/  Claude Code's own copy of each tutor conversation

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

static ROOT: OnceLock<PathBuf> = OnceLock::new();

pub fn root() -> &'static PathBuf {
    ROOT.get_or_init(|| {
        // ACT_DATA_DIR points tests at a scratch folder so they never touch your real lessons.
        if let Ok(custom) = std::env::var("ACT_DATA_DIR") {
            if !custom.is_empty() {
                return PathBuf::from(custom);
            }
        }
        // The data folder keeps this name even if the app is renamed, so nobody's lessons go missing.
        dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ACT")
    })
}

pub fn tutor_dir() -> PathBuf {
    root().join("tutor")
}

pub fn builds_dir() -> PathBuf {
    root().join("builds")
}

pub fn ensure_folders() {
    for dir in [
        root().clone(),
        root().join("tracks"),
        tutor_dir(),
        builds_dir(),
    ] {
        let _ = fs::create_dir_all(dir);
    }
}

/// Copies the app's reference library into the tutor's folder so Claude can read it.
pub fn sync_knowledge(resources: &Path) {
    let src = resources.join("knowledge");
    if !src.is_dir() {
        return;
    }
    let dest = tutor_dir().join("knowledge");
    let _ = fs::remove_dir_all(&dest);
    let _ = copy_dir(&src, &dest);
}

fn copy_dir(src: &Path, dest: &Path) -> io::Result<()> {
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let to = dest.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// Resolves a path from the page inside the data folder. The page may only reach what it uses:
/// settings.json (and the copies of a damaged one, settings.json.bad-<date>) and the courses under
/// tracks/. The tutor's folder, builds and the app icon are off limits (audit ACT-B07), and so is
/// anything that would leave the data folder.
pub fn resolve(path: &str) -> Result<PathBuf, String> {
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    let allowed = match parts.first() {
        Some(&"tracks") => true,
        Some(first) => *first == "settings.json" || first.starts_with("settings.json.bad-"),
        None => false,
    };
    if !allowed
        || (parts[0] != "tracks" && parts.len() > 1)
        || parts.iter().any(|p| matches!(*p, "." | ".."))
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains(':')
    {
        return Err(format!("Bad path {path}"));
    }
    let mut u = root().clone();
    for p in parts {
        u.push(p);
    }
    if !u.starts_with(root()) {
        return Err(format!("Bad path {path}"));
    }
    Ok(u)
}

/// A text file: Some(text), or None when it doesn't exist. A file that isn't UTF-8 text (a picture, tile
/// data, another encoding) is an error, so the page never opens it as an empty tab and saves that back
/// over it (audit ACT-B04).
pub fn read(path: &str) -> Result<Option<String>, String> {
    read_file(&resolve(path)?)
}

fn read_file(u: &Path) -> Result<Option<String>, String> {
    match fs::read(u) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_not_text| "not UTF-8 text".to_string()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Writes a file whole: to a temporary name first, then renamed over the old one.
pub fn write(path: &str, text: &str) -> Result<(), String> {
    write_file(&resolve(path)?, text)
}

fn write_file(u: &Path, text: &str) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = u.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Each write gets its own temporary file, so two saves of one file at once can't collide, and
    // it's flushed to disk before the rename, so a crash can't leave a half-written file.
    let name = u.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let tmp = u.with_file_name(format!("{name}.{}-{n}.act-tmp", std::process::id()));
    let written = fs::File::create(&tmp)
        .and_then(|mut f| f.write_all(text.as_bytes()).and_then(|()| f.sync_all()))
        .and_then(|()| fs::rename(&tmp, u));
    written.map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Keeps a copy of a file the page couldn't use (damaged, not UTF-8, unreadable as text), byte for
/// byte, as <path>.bad-<stamp>, and returns that name. The copy is made here, from the file's bytes, so
/// even text the page never got is kept (review R4).
pub fn keep_bad(path: &str, stamp: &str) -> Result<String, String> {
    let name = bad_name(path, stamp)?;
    fs::copy(resolve(path)?, resolve(&name)?).map_err(|e| e.to_string())?;
    Ok(name)
}

fn bad_name(path: &str, stamp: &str) -> Result<String, String> {
    if stamp.is_empty() || !stamp.chars().all(|c| c.is_ascii_digit() || c == '-') {
        return Err(format!("Bad date {stamp}"));
    }
    Ok(format!("{path}.bad-{stamp}"))
}

/// How many folders deep a lesson's files can be: `a/b/c/main.c` (app.js's validName says the same).
const MAX_FOLDERS: usize = 3;

/// The files in a folder and its sub-folders, as paths inside it (`main.c`, `res/sprites.res`), sorted,
/// without hidden files or folders. Sub-folders are followed `MAX_FOLDERS` deep, and never through a link.
/// A folder that doesn't exist has no files; one that can't be read, or a sub-folder that can't, is an
/// error, so the page never takes it for an empty lesson and saves a new, empty main file over the real
/// one (audit ACT-F09).
pub fn list(path: &str) -> Result<Vec<String>, String> {
    list_dir(&resolve(path)?)
}

fn list_dir(u: &Path) -> Result<Vec<String>, String> {
    let mut names = vec![];
    match fs::read_dir(u) {
        Ok(entries) => add_files(entries, "", &mut names)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    names.sort();
    Ok(names)
}

/// A lesson's folders that build tools fill (SGDK's out/, cc65's build/): they aren't listed, so their
/// files never open as tabs or go to the tutor (Ashley's decision, review FR10). `BUILD_FOLDERS` in
/// web/js/app.js is the same list.
const BUILD_FOLDERS: [&str; 2] = ["out", "build"];

/// Adds the files in one folder to `names`, each as `prefix` + its name, and goes into its sub-folders.
fn add_files(entries: fs::ReadDir, prefix: &str, names: &mut Vec<String>) -> Result<(), String> {
    for entry in entries.filter_map(Result::ok) {
        let Some(name) = entry.file_name().to_str().map(String::from) else {
            continue;
        };
        if name.starts_with('.') || name.ends_with(".act-tmp") {
            continue;
        }
        let path = format!("{prefix}{name}");
        // file_type doesn't follow links: a link to a folder is listed as a file, and reading it fails.
        let build_folder =
            prefix.is_empty() && BUILD_FOLDERS.contains(&name.to_lowercase().as_str());
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            names.push(path);
        } else if !build_folder && prefix.matches('/').count() < MAX_FOLDERS {
            let sub = fs::read_dir(entry.path()).map_err(|e| format!("{path}: {e}"))?;
            add_files(sub, &format!("{path}/"), names)?;
        }
    }
    Ok(())
}

/// Moves a file to the Trash (the Recycle Bin on Windows). Folders inside a lesson that this leaves empty
/// go too (`src/`, after its last file), so a file can have that name later; the lesson's own folder stays.
pub fn remove(path: &str) -> Result<(), String> {
    let u = resolve(path)?;
    if u.exists() {
        trash::delete(&u).map_err(|e| e.to_string())?;
    }
    // tracks/<course>/lessons/<lesson>/<folders…>/<file>
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() > 5 && parts[0] == "tracks" && parts[2] == "lessons" {
        remove_empty_folders(&u, parts.len() - 5);
    }
    Ok(())
}

/// Removes the file's folder if it's empty, then that folder's folder, and so on, `levels` folders up at
/// most. A folder that isn't empty (or is already gone) stops it. Finder's `.DS_Store` doesn't count: a
/// folder left behind would keep a file of its name from being saved (review FR04).
fn remove_empty_folders(file: &Path, levels: usize) {
    let mut dir = file.parent();
    for _ in 0..levels {
        match dir {
            Some(d) if empty_but_ds_store(d) && fs::remove_dir(d).is_ok() => dir = d.parent(),
            _ => break,
        }
    }
}

/// Whether the folder holds nothing but (perhaps) a `.DS_Store`, which is then deleted.
fn empty_but_ds_store(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    let names: Vec<_> = entries.flatten().map(|e| e.file_name()).collect();
    match names.as_slice() {
        [] => true,
        [only] if only == ".DS_Store" => fs::remove_file(dir.join(only)).is_ok(),
        _ => false,
    }
}

pub fn reveal(path: &str) {
    let u = resolve(path).unwrap_or_else(|_| root().clone());
    let _ = fs::create_dir_all(&u);
    crate::system::reveal(&u);
}

// Tests: where the page's paths may go, how files are read, and saves that happen at once.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_resolve_inside_the_data_folder() {
        assert_eq!(
            resolve("tracks/c/state.json").unwrap(),
            root().join("tracks").join("c").join("state.json")
        );
        assert_eq!(
            resolve("tracks//c/lessons/c-01/main.c").unwrap(),
            root().join("tracks/c/lessons/c-01/main.c")
        );
        assert_eq!(
            resolve("settings.json").unwrap(),
            root().join("settings.json")
        );
        assert_eq!(
            resolve("settings.json.bad-2026-12-05-18-00-00").unwrap(),
            root().join("settings.json.bad-2026-12-05-18-00-00")
        );
    }

    #[test]
    fn the_page_reaches_only_settings_and_courses() {
        for off_limits in [
            "tutor/.claude/settings.json",
            "tutor/CLAUDE.md",
            "builds/c/main",
            "app-icon.png",
            "settings.json/x",
            "settings.jsonx",
            "a//b",
            "./tracks/c",
            "tracks/./c",
        ] {
            assert!(
                resolve(off_limits).is_err(),
                "{off_limits:?} should be refused"
            );
        }
    }

    #[test]
    fn reading_tells_missing_files_from_ones_that_are_not_text() {
        let dir = std::env::temp_dir().join(format!("act-store-read-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("main.c"), "int x;\n").unwrap();
        fs::write(dir.join("tiles.chr"), [0x80, 0xff, 0x00, 0xc3]).unwrap();
        assert_eq!(
            read_file(&dir.join("main.c")),
            Ok(Some("int x;\n".to_string()))
        );
        assert_eq!(read_file(&dir.join("missing.c")), Ok(None));
        assert_eq!(
            read_file(&dir.join("tiles.chr")),
            Err("not UTF-8 text".to_string())
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_damaged_file_is_kept_next_to_it() {
        let name = bad_name("tracks/c/chat.json", "2026-12-05-23-40-00").unwrap();
        assert_eq!(name, "tracks/c/chat.json.bad-2026-12-05-23-40-00");
        assert!(resolve(&name).is_ok());
        let name = bad_name("settings.json", "2026-12-05-23-40-00").unwrap();
        assert!(resolve(&name).is_ok());
        for stamp in ["", "../x", "1/2", "now"] {
            assert!(bad_name("settings.json", stamp).is_err(), "{stamp:?}");
        }
    }

    #[test]
    fn listing_tells_a_missing_folder_from_one_that_cant_be_read() {
        let dir = std::env::temp_dir().join(format!("act-store-list-{}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        for name in ["main.c", ".hidden", "b.h", "main.c.1-2.act-tmp"] {
            fs::write(dir.join(name), "").unwrap();
        }
        assert_eq!(
            list_dir(&dir),
            Ok(vec!["b.h".to_string(), "main.c".to_string()])
        );
        assert_eq!(list_dir(&dir.join("missing")), Ok(vec![]));
        assert!(
            list_dir(&dir.join("main.c")).is_err(),
            "a file isn't a folder"
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn files_in_sub_folders_are_listed_by_their_path() {
        let dir = std::env::temp_dir().join(format!("act-store-tree-{}", std::process::id()));
        for name in [
            "main.c",
            "res/sprites.res",
            "src/game/player.c",
            "a/b/c/deepest.h",
            "a/b/c/d/too-deep.h",
            ".git/config",
            "res/.DS_Store",
            "out/rom.bin",
            "Build/game.o",
            "src/build/kept.c",
        ] {
            let file = dir.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "").unwrap();
        }
        assert_eq!(
            list_dir(&dir),
            Ok([
                "a/b/c/deepest.h",
                "main.c",
                "res/sprites.res",
                "src/build/kept.c",
                "src/game/player.c"
            ]
            .map(String::from)
            .to_vec())
        );
        // A sub-folder that can't be read makes the whole lesson unreadable, not smaller.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let res = dir.join("res");
            fs::set_permissions(&res, fs::Permissions::from_mode(0o000)).unwrap();
            let listed = list_dir(&dir);
            fs::set_permissions(&res, fs::Permissions::from_mode(0o755)).unwrap();
            assert!(
                listed.as_ref().is_err_and(|e| e.starts_with("res: ")),
                "{listed:?}"
            );
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn folders_left_empty_by_a_delete_go_but_no_further() {
        let dir = std::env::temp_dir().join(format!("act-store-rmdir-{}", std::process::id()));
        let deep = dir.join("lesson/src/game/player.c");
        let other = dir.join("lesson/src/main.c");
        fs::create_dir_all(deep.parent().unwrap()).unwrap();
        fs::write(&other, "").unwrap();
        // player.c was deleted: game/ is empty and goes; src/ still holds main.c and stays.
        remove_empty_folders(&deep, 2);
        assert!(!dir.join("lesson/src/game").exists());
        assert!(dir.join("lesson/src").exists());
        // main.c was deleted: src/ goes even with Finder's .DS_Store in it (review FR04), and the
        // lesson folder (beyond `levels`) stays.
        fs::remove_file(&other).unwrap();
        fs::write(dir.join("lesson/src/.DS_Store"), "").unwrap();
        remove_empty_folders(&other, 1);
        assert!(!dir.join("lesson/src").exists());
        assert!(dir.join("lesson").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn writes_to_the_same_file_at_once_all_succeed() {
        let dir = std::env::temp_dir().join(format!("act-store-test-{}", std::process::id()));
        let file = dir.join("lessons").join("main.c");
        let writers: Vec<_> = (0..8)
            .map(|i| {
                let file = file.clone();
                std::thread::spawn(move || {
                    (0..50)
                        .map(|_| write_file(&file, &format!("version {i}\n")))
                        .filter(Result::is_err)
                        .count()
                })
            })
            .collect();
        let failed: usize = writers.into_iter().map(|w| w.join().unwrap()).sum();
        let text = fs::read_to_string(&file).unwrap();
        let leftovers = fs::read_dir(file.parent().unwrap()).unwrap().count();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(failed, 0, "writes that failed");
        assert!(text.starts_with("version "), "{text:?}");
        assert_eq!(leftovers, 1, "temporary files left behind");
    }

    #[test]
    fn paths_that_could_leave_the_data_folder_are_refused() {
        for bad in [
            "",
            "/",
            "/etc/passwd",
            "../x",
            "a/../b",
            "a\\b",
            "C:x",
            "tracks/..",
        ] {
            assert!(resolve(bad).is_err(), "{bad:?} should be refused");
        }
    }
}

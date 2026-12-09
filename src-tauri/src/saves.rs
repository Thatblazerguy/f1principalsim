//! Save files on disk, in ~/Library/Application Support/<identifier>/saves.
//!
//! The game keeps its saves under keys such as `f1-save:offline-user`. Each key
//! is one JSON file. A write goes to a temporary file first and replaces the
//! save only once it is fully on disk, and the previous version is kept as
//! `<name>.bak`, so a crash mid-write never loses a career.

use std::{collections::HashMap, fs, io::Write, path::PathBuf};
use tauri::{AppHandle, Manager};

pub fn saves_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No app data folder: {e}"))?
        .join("saves");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// `f1-save:offline-user` <-> `f1-save__offline-user.json`. Keys come from the
/// game itself, but anything that could escape the folder is still refused.
fn file_for_key(key: &str) -> Result<String, String> {
    let ok = !key.is_empty()
        && key.len() <= 120
        && !key.contains("__")
        && key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
        && !key.starts_with('.');
    if !ok {
        return Err(format!("Invalid save key: {key}"));
    }
    Ok(format!("{}.json", key.replace(':', "__")))
}

fn key_for_file(name: &str) -> Option<String> {
    name.strip_suffix(".json").map(|stem| stem.replace("__", ":"))
}

#[tauri::command]
pub fn read_saves(app: AppHandle) -> Result<HashMap<String, String>, String> {
    let dir = saves_dir(&app)?;
    let mut saves = HashMap::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(key) = key_for_file(&name) else { continue };
        match fs::read_to_string(entry.path()) {
            Ok(text) => {
                saves.insert(key, text);
            }
            Err(err) => log::warn!("Skipping unreadable save {name}: {err}"),
        }
    }
    Ok(saves)
}

#[tauri::command]
pub fn write_save(app: AppHandle, key: String, contents: String) -> Result<(), String> {
    let dir = saves_dir(&app)?;
    let name = file_for_key(&key)?;
    let target = dir.join(&name);
    let tmp = dir.join(format!("{name}.tmp"));

    let mut file = fs::File::create(&tmp).map_err(|e| format!("Could not write save: {e}"))?;
    file.write_all(contents.as_bytes()).map_err(|e| format!("Could not write save: {e}"))?;
    file.sync_all().map_err(|e| format!("Could not write save: {e}"))?;
    drop(file);

    if target.exists() {
        let _ = fs::copy(&target, dir.join(format!("{name}.bak")));
    }
    fs::rename(&tmp, &target).map_err(|e| format!("Could not replace save: {e}"))
}

#[tauri::command]
pub fn delete_save(app: AppHandle, key: String) -> Result<(), String> {
    let path = saves_dir(&app)?.join(file_for_key(&key)?);
    if path.exists() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Opens the saves folder in Finder.
pub fn reveal_saves(app: &AppHandle) {
    match saves_dir(app) {
        Ok(dir) => {
            let _ = std::process::Command::new("open").arg(dir).spawn();
        }
        Err(err) => log::error!("{err}"),
    }
}

#[tauri::command]
pub fn show_saves_folder(app: AppHandle) {
    reveal_saves(&app);
}

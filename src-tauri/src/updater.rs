//! Updates from the local project folder.
//!
//! The install script stamps each build with the project folder it came from
//! and a fingerprint of the project's source files. On launch (or from
//! F1 Manager > Check for Updates…) the app recomputes the fingerprint; if it
//! differs, the code has changed since this build. "Update" rebuilds the app
//! in the background, and "Restart" swaps the new build into place and reopens.

use serde::Serialize;
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};

const PROJECT_DIR: &str = env!("F1M_PROJECT_DIR");
const BUILD_FINGERPRINT: &str = env!("F1M_BUILD_FINGERPRINT");
const BUILD_COMMIT: &str = env!("F1M_BUILD_COMMIT");
const BUILD_TIME: &str = env!("F1M_BUILD_TIME");
const TOOL_PATH: &str = env!("F1M_TOOL_PATH");

#[derive(Default)]
pub struct UpdaterState {
    building: bool,
    ready_app: Option<PathBuf>,
}

pub type SharedUpdater = Mutex<UpdaterState>;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// False for builds made without the desktop build script (e.g. `tauri dev`).
    configured: bool,
    project_dir: String,
    project_found: bool,
    update_available: bool,
    /// Commit messages added since this build, newest first.
    new_commits: Vec<String>,
    /// Files edited but not committed.
    uncommitted_files: usize,
    built_at: String,
    /// Running from an installed .app (so "Restart to update" can swap it).
    can_install: bool,
    building: bool,
    ready: bool,
    error: Option<String>,
}

#[derive(Serialize, Clone)]
struct BuildDone {
    ok: bool,
    error: Option<String>,
}

/// GUI apps start with a bare PATH, so use the one captured at build time
/// (where node, npm and cargo were found) plus the usual system folders.
fn tool_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut parts: Vec<String> = TOOL_PATH.split(':').filter(|p| !p.is_empty()).map(String::from).collect();
    for extra in [
        format!("{home}/.cargo/bin"),
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
        "/usr/bin".into(),
        "/bin".into(),
        "/usr/sbin".into(),
        "/sbin".into(),
    ] {
        if !parts.contains(&extra) {
            parts.push(extra);
        }
    }
    parts.join(":")
}

fn project_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.current_dir(PROJECT_DIR).env("PATH", tool_path());
    cmd
}

fn run_text(mut cmd: Command) -> Result<String, String> {
    let out = cmd.output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The .app bundle this process runs from, if any.
fn current_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors()
        .find(|p| p.extension().is_some_and(|ext| ext == "app"))
        .map(Path::to_path_buf)
}

fn compute_status(state: &UpdaterState) -> UpdateStatus {
    let configured = !PROJECT_DIR.is_empty() && !BUILD_FINGERPRINT.is_empty();
    let project_found = configured && Path::new(PROJECT_DIR).join("package.json").exists();
    let mut status = UpdateStatus {
        configured,
        project_dir: PROJECT_DIR.to_string(),
        project_found,
        update_available: false,
        new_commits: vec![],
        uncommitted_files: 0,
        built_at: BUILD_TIME.to_string(),
        can_install: !cfg!(debug_assertions) && current_bundle().is_some(),
        building: state.building,
        ready: state.ready_app.is_some(),
        error: None,
    };
    if !project_found {
        return status;
    }

    let mut fp = project_cmd("node");
    fp.arg("scripts/desktop/fingerprint.mjs");
    match run_text(fp) {
        Ok(current) => status.update_available = current != BUILD_FINGERPRINT,
        Err(err) => {
            status.error = Some(format!("Could not check the project: {err}"));
            return status;
        }
    }

    if !BUILD_COMMIT.is_empty() {
        let mut log = project_cmd("git");
        log.args(["log", "--format=%s", "-n", "20", &format!("{BUILD_COMMIT}..HEAD")]);
        if let Ok(text) = run_text(log) {
            status.new_commits = text.lines().filter(|l| !l.is_empty()).map(String::from).collect();
        }
    }
    let mut porcelain = project_cmd("git");
    porcelain.args(["status", "--porcelain"]);
    if let Ok(text) = run_text(porcelain) {
        status.uncommitted_files = text.lines().filter(|l| !l.is_empty()).count();
    }
    status
}

#[tauri::command]
pub async fn update_status(app: AppHandle) -> Result<UpdateStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = {
            let state = app.state::<SharedUpdater>();
            let s = state.lock().unwrap();
            UpdaterState { building: s.building, ready_app: s.ready_app.clone() }
        };
        compute_status(&snapshot)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn start_update(app: AppHandle, state: State<'_, SharedUpdater>) -> Result<(), String> {
    {
        let mut s = state.lock().unwrap();
        if s.building {
            return Ok(());
        }
        if PROJECT_DIR.is_empty() || !Path::new(PROJECT_DIR).join("package.json").exists() {
            return Err(format!("Project folder not found: {PROJECT_DIR}"));
        }
        s.building = true;
        s.ready_app = None;
    }

    std::thread::spawn(move || {
        let result = run_build(&app);
        let updater = app.state::<SharedUpdater>();
        let mut s = updater.lock().unwrap();
        s.building = false;
        let done = match result {
            Ok(path) => {
                s.ready_app = Some(path);
                BuildDone { ok: true, error: None }
            }
            Err(err) => BuildDone { ok: false, error: Some(err) },
        };
        drop(s);
        let _ = app.emit("updater://done", done);
    });
    Ok(())
}

/// Runs scripts/desktop/build.mjs, streaming its output to the window.
/// The script's last line names the built app: `F1M_APP=<path>`.
fn run_build(app: &AppHandle) -> Result<PathBuf, String> {
    let mut cmd = project_cmd("/bin/sh");
    cmd.args(["-c", "node scripts/desktop/build.mjs 2>&1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("Could not start the build: {e}"))?;

    let mut built: Option<PathBuf> = None;
    let mut tail: Vec<String> = vec![];
    if let Some(out) = child.stdout.take() {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if let Some(path) = line.strip_prefix("F1M_APP=") {
                built = Some(PathBuf::from(path.trim()));
            }
            let _ = app.emit("updater://log", line.clone());
            tail.push(line);
            if tail.len() > 12 {
                tail.remove(0);
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("The build failed:\n{}", tail.join("\n")));
    }
    built
        .filter(|p| p.exists())
        .ok_or_else(|| "The build finished but the new app was not found.".into())
}

/// Swaps the freshly built app into place and reopens it. The game saves
/// before calling this; the swap happens after this process has quit.
#[tauri::command]
pub fn apply_update(app: AppHandle, state: State<'_, SharedUpdater>) -> Result<(), String> {
    let new_app = state
        .lock()
        .unwrap()
        .ready_app
        .clone()
        .ok_or("No update has been built yet.")?;
    let dest = current_bundle().ok_or("Updates install only into the installed app.")?;
    if cfg!(debug_assertions) {
        return Err("Updates install only into the installed app, not a dev build.".into());
    }

    let script = std::env::temp_dir().join("f1-manager-update.sh");
    std::fs::write(
        &script,
        r#"#!/bin/sh
PID="$1"; NEW="$2"; DEST="$3"
while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done
rm -rf "$DEST.previous"
if mv "$DEST" "$DEST.previous"; then
  if ditto "$NEW" "$DEST"; then
    rm -rf "$DEST.previous"
  else
    rm -rf "$DEST"; mv "$DEST.previous" "$DEST"
  fi
fi
open "$DEST"
"#,
    )
    .map_err(|e| e.to_string())?;

    Command::new("/bin/sh")
        .arg(&script)
        .arg(std::process::id().to_string())
        .arg(&new_app)
        .arg(&dest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start the installer: {e}"))?;

    app.exit(0);
    Ok(())
}

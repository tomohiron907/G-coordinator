use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use serde_json::Value;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager};

// ---- Subprocess helpers ----

fn workspace_root() -> PathBuf {
    // During `tauri dev` the CWD is the workspace root (where tauri.conf.json lives)
    // adjusted one level up from src-tauri.
    let cwd = std::env::current_dir().unwrap_or_default();
    // If CWD ends in "src-tauri", go up
    if cwd.file_name().and_then(|n| n.to_str()) == Some("src-tauri") {
        cwd.parent().map(|p| p.to_path_buf()).unwrap_or(cwd)
    } else {
        cwd
    }
}

fn make_sidecar_cmd(app: &AppHandle) -> Command {
    #[cfg(debug_assertions)]
    {
        let _ = app;
        let root = workspace_root();

        #[cfg(windows)]
        let python = root.join(".venv").join("Scripts").join("python.exe");
        #[cfg(not(windows))]
        let python = root.join(".venv").join("bin").join("python3");

        let mut cmd = Command::new(python);
        cmd.arg(root.join("python").join("sidecar.py"));
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // no console window
        cmd
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = app;
        // Tauri places externalBin next to the main executable and strips the
        // target-triple suffix when bundling.
        #[cfg(windows)]
        let bin_name = "gcoord-sidecar.exe";
        #[cfg(not(windows))]
        let bin_name = "gcoord-sidecar";

        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.to_path_buf()))
            .unwrap_or_default();

        let mut cmd = Command::new(exe_dir.join(bin_name));
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // no console window
        cmd
    }
}

fn run_subprocess(mut cmd: Command, input: &str) -> Result<Value, String> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start Python: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(input.as_bytes())
            .map_err(|e| format!("Failed to write stdin: {e}"))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("Subprocess wait failed: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    // The sidecar prints one JSON line last; anything before it is stray output.
    let last_line = stdout.trim().lines().last().unwrap_or("");
    match serde_json::from_str(last_line) {
        Ok(v) => Ok(v),
        Err(e) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            Err(format!(
                "Python exited with {} ({e})\nstdout: {stdout}\nstderr: {stderr}",
                output.status
            ))
        }
    }
}

// ---- Settings ----
//
// settings.json holds only what the user chose or changed, in the flat format of
// gcoordinator 1.x: {"machine": "...", "filament": "...", "print_speed": 40, ...}.
// Everything else comes from the printer / filament presets.

const DEFAULT_SETTINGS: &str = r#"{
    "machine": "Bambu Lab A1 mini 0.4 nozzle"
}"#;

fn settings_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("settings.json")
}

// ---- Tauri commands ----

/// Send one request to the Python sidecar (see python/sidecar.py for the commands).
#[tauri::command]
async fn sidecar(request: Value, app: AppHandle) -> Result<Value, String> {
    let input = request.to_string();
    let cmd = make_sidecar_cmd(&app);
    tokio::task::spawn_blocking(move || run_subprocess(cmd, &input))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_settings(app: AppHandle) -> Result<Value, String> {
    let path = settings_path(&app);
    if path.exists() {
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read settings: {e}"))?;
        let parsed: Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid settings JSON: {e}"))?;
        // Settings of G-coordinator 3.x (gcoordinator 0.x: nested, mm/min, fan 0-255)
        // do not carry over: keep a copy and start from the printer presets.
        if parsed.get("Print").is_none() && parsed.get("Hardware").is_none() {
            return Ok(parsed);
        }
        std::fs::rename(&path, path.with_file_name("settings.v3.json")).ok();
    }
    let parsed: Value = serde_json::from_str(DEFAULT_SETTINGS).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ok();
    }
    std::fs::write(&path, DEFAULT_SETTINGS).ok();
    Ok(parsed)
}

#[tauri::command]
fn save_settings(settings: Value, app: AppHandle) -> Result<(), String> {
    let path = settings_path(&app);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create settings dir: {e}"))?;
    }
    let raw = serde_json::to_string_pretty(&settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    std::fs::write(&path, raw).map_err(|e| format!("Failed to write settings: {e}"))
}

/// Sample scripts: the repo's `examples/` in dev, the bundled copy in release.
fn examples_dir(app: &AppHandle) -> PathBuf {
    #[cfg(debug_assertions)]
    {
        let _ = app;
        workspace_root().join("examples")
    }
    #[cfg(not(debug_assertions))]
    {
        app.path()
            .resource_dir()
            .unwrap_or_else(|_| workspace_root())
            .join("examples")
    }
}

#[tauri::command]
async fn open_file(app: AppHandle) -> Result<Option<Value>, String> {
    use tauri_plugin_dialog::DialogExt;

    let mut dialog = app.dialog().file().add_filter("Python", &["py"]);
    let examples = examples_dir(&app);
    if examples.is_dir() {
        dialog = dialog.set_directory(&examples);
    }
    let file = dialog.blocking_pick_file();

    match file {
        Some(fp) => {
            let path = fp.into_path().map_err(|e| format!("Invalid path: {e}"))?;
            let path_str = path.to_string_lossy().to_string();
            let content = std::fs::read_to_string(&path)
                .map_err(|e| format!("Failed to read file: {e}"))?;
            // Files inside the app bundle must not be overwritten (it would
            // break the code signature), so the frontend treats them as templates.
            let bundled = app
                .path()
                .resource_dir()
                .map(|r| path.starts_with(r))
                .unwrap_or(false);
            Ok(Some(serde_json::json!({ "path": path_str, "content": content, "bundled": bundled })))
        }
        None => Ok(None),
    }
}

#[tauri::command]
fn save_script(path: String, code: String) -> Result<(), String> {
    std::fs::write(&path, code)
        .map_err(|e| format!("Failed to save file: {e}"))
}

#[tauri::command]
async fn save_script_dialog(code: String, app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let path = app
        .dialog()
        .file()
        .add_filter("Python", &["py"])
        .set_file_name("untitled.py")
        .blocking_save_file();

    match path {
        Some(fp) => {
            let p = fp.into_path().map_err(|e| format!("Invalid path: {e}"))?;
            let path_str = p.to_string_lossy().to_string();
            std::fs::write(&p, code)
                .map_err(|e| format!("Failed to save file: {e}"))?;
            Ok(Some(path_str))
        }
        None => Ok(None),
    }
}

/// Ask where to save the G-code. A name ending in .gcode.3mf makes a Bambu Lab
/// print file; the sidecar writes the file.
#[tauri::command]
async fn gcode_save_path(default_name: String, app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let path = app
        .dialog()
        .file()
        .add_filter("G-code", &["gcode"])
        .add_filter("Bambu Lab print file (.gcode.3mf)", &["3mf"])
        .set_file_name(&default_name)
        .blocking_save_file();

    match path {
        Some(fp) => {
            let p = fp.into_path().map_err(|e| format!("Invalid path: {e}"))?;
            Ok(Some(p.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

// ---- Native menu ----
//
// Menu items emit a "menu" event with the item id; the frontend (main.ts)
// performs the actual action so that save/open logic stays in one place.

fn build_menu<R: tauri::Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let item = |id: &str, text: &str, accel: Option<&str>| {
        MenuItem::with_id(app, id, text, true, accel)
    };

    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("new", "New", Some("CmdOrCtrl+N"))?,
            &item("open", "Open…", Some("CmdOrCtrl+O"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("save", "Save", Some("CmdOrCtrl+S"))?,
            &item("save_as", "Save As…", Some("CmdOrCtrl+Shift+S"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("export_gcode", "Export G-code…", Some("CmdOrCtrl+Shift+E"))?,
            #[cfg(not(target_os = "macos"))]
            &PredefinedMenuItem::separator(app)?,
            #[cfg(not(target_os = "macos"))]
            &item("quit", "Quit", Some("CmdOrCtrl+Q"))?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let run_menu = Submenu::with_items(
        app,
        "Run",
        true,
        &[&item("run", "Run", Some("CmdOrCtrl+R"))?],
    )?;

    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::fullscreen(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    {
        let app_menu = Submenu::with_items(
            app,
            "G-coordinator",
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::services(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &item("quit", "Quit G-coordinator", Some("CmdOrCtrl+Q"))?,
            ],
        )?;
        Menu::with_items(app, &[&app_menu, &file_menu, &edit_menu, &run_menu, &window_menu])
    }
    #[cfg(not(target_os = "macos"))]
    {
        Menu::with_items(app, &[&file_menu, &edit_menu, &run_menu, &window_menu])
    }
}

// ---- App entry point ----

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .menu(build_menu)
        .on_menu_event(|app, event| {
            let _ = app.emit("menu", event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            sidecar,
            get_settings,
            save_settings,
            open_file,
            save_script,
            save_script_dialog,
            gcode_save_path,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

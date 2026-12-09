mod saves;
mod updater;

use tauri::{
  menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu},
  AppHandle, Emitter, Runtime,
};

fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
  let sep = || PredefinedMenuItem::separator(app);
  let about = AboutMetadata {
    name: Some("F1 Manager".into()),
    comments: Some("F1 team principal management sim".into()),
    ..Default::default()
  };

  let app_menu = Submenu::with_items(
    app,
    "F1 Manager",
    true,
    &[
      &PredefinedMenuItem::about(app, Some("About F1 Manager"), Some(about))?,
      &sep()?,
      &MenuItem::with_id(app, "check-updates", "Check for Updates…", true, None::<&str>)?,
      &MenuItem::with_id(app, "show-saves", "Show Saves in Finder", true, None::<&str>)?,
      &sep()?,
      &PredefinedMenuItem::services(app, None)?,
      &sep()?,
      &PredefinedMenuItem::hide(app, None)?,
      &PredefinedMenuItem::hide_others(app, None)?,
      &PredefinedMenuItem::show_all(app, None)?,
      &sep()?,
      &PredefinedMenuItem::quit(app, None)?,
    ],
  )?;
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
    ],
  )?;
  let view = Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?;
  let window = Submenu::with_items(
    app,
    "Window",
    true,
    &[
      &PredefinedMenuItem::minimize(app, None)?,
      &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
      &sep()?,
      &PredefinedMenuItem::close_window(app, None)?,
    ],
  )?;
  Menu::with_items(app, &[&app_menu, &edit, &view, &window])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_window_state::Builder::default().build())
    .manage(updater::SharedUpdater::default())
    .menu(build_menu)
    .on_menu_event(|app, event| match event.id().as_ref() {
      "check-updates" => {
        let _ = app.emit("menu://check-updates", ());
      }
      "show-saves" => saves::reveal_saves(app),
      _ => {}
    })
    .invoke_handler(tauri::generate_handler![
      saves::read_saves,
      saves::write_save,
      saves::delete_save,
      saves::show_saves_folder,
      updater::update_status,
      updater::start_update,
      updater::apply_update,
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running F1 Manager");
}

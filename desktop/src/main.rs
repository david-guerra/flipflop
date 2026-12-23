mod folders;

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(folders::OpenFolders::default())
        .invoke_handler(tauri::generate_handler![
            folders::last_folder,
            folders::choose_folder,
            folders::remember_folder,
            folders::workspace,
        ]);
    #[cfg(feature = "webdriver")]
    let app = app.plugin(tauri_plugin_webdriver::init());
    app.run(tauri::generate_context!())
        .expect("Flipflop could not start");
}

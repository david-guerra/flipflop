fn main() {
    let app = tauri::Builder::default();
    #[cfg(feature = "webdriver")]
    let app = app.plugin(tauri_plugin_webdriver::init());
    app.run(tauri::generate_context!())
        .expect("Flipflop could not start");
}

mod folders;

use std::env;
use std::path::PathBuf;
use std::process::ExitCode;
use tauri::Context;

const VIEWER: &str = include_str!("../../dist/index.html");

fn main() -> ExitCode {
    let context = tauri::generate_context!();
    let mut arguments = env::args_os().skip(1);
    if arguments.next().is_some_and(|mode| mode == "mcp") {
        serve_agents(context, arguments.next().map(PathBuf::from))
    } else {
        open_window(context);
        ExitCode::SUCCESS
    }
}

fn serve_agents(context: Context, folder: Option<PathBuf>) -> ExitCode {
    let config = context.config().clone();
    let folder = move || folder.clone().or_else(|| folders::remembered(&config));
    match flipflop_mcp::serve(VIEWER, folder) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn open_window(context: Context) {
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
    app.run(context).expect("Flipflop could not start");
}

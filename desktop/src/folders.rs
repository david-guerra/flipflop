use flipflop_storage::{Refusal, Request, Workspace};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Config, State, WebviewWindow, command};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct OpenFolders(Mutex<HashMap<String, Workspace>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFolder {
    workspace_id: String,
    path: PathBuf,
}

impl OpenFolders {
    fn open(&self, path: &Path) -> Result<OpenedFolder, Refusal> {
        let workspace = Workspace::open(path)?;
        let opened = OpenedFolder {
            workspace_id: workspace.id().to_owned(),
            path: workspace.folder().to_owned(),
        };
        self.0
            .lock()
            .unwrap()
            .insert(opened.workspace_id.clone(), workspace);
        Ok(opened)
    }

    fn with<T>(
        &self,
        workspace_id: &str,
        action: impl FnOnce(&Workspace) -> Result<T, Refusal>,
    ) -> Result<T, Refusal> {
        match self.0.lock().unwrap().get(workspace_id) {
            Some(workspace) => action(workspace),
            None => Err("This draft belongs to a different folder.".into()),
        }
    }
}

fn note(config: &Config) -> PathBuf {
    let home = env::home_dir().unwrap_or_default();
    home.join("Library/Application Support")
        .join(&config.identifier)
        .join("folder")
}

pub fn remembered(config: &Config) -> Option<PathBuf> {
    fs::read_to_string(note(config)).ok().map(PathBuf::from)
}

#[command(async)]
pub fn last_folder(
    app: AppHandle,
    folders: State<OpenFolders>,
) -> Result<Option<OpenedFolder>, Refusal> {
    remembered(app.config())
        .map(|path| folders.open(&path))
        .transpose()
}

#[command(async)]
pub fn choose_folder(
    window: WebviewWindow,
    folders: State<OpenFolders>,
) -> Result<Option<OpenedFolder>, Refusal> {
    let chosen = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Choose a folder for your circuits")
        .set_can_create_directories(true)
        .blocking_pick_folder();
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    let path = chosen.into_path().map_err(|error| error.to_string())?;
    folders.open(&path).map(Some)
}

#[command(async)]
pub fn remember_folder(
    app: AppHandle,
    folders: State<OpenFolders>,
    workspace_id: &str,
) -> Result<(), Refusal> {
    folders.with(workspace_id, |workspace| {
        let note = note(app.config());
        note.parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| fs::write(&note, workspace.folder().as_os_str().as_encoded_bytes()))
            .map_err(|error| format!("Flipflop couldn’t remember this folder. {error}").into())
    })
}

#[command(async)]
pub fn workspace(
    folders: State<OpenFolders>,
    workspace_id: &str,
    request: Request,
) -> Result<Value, Refusal> {
    folders.with(workspace_id, |workspace| workspace.answer(request))
}

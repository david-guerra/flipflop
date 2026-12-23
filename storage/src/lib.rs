mod circuit_file;
mod index;
mod links;
#[cfg(test)]
mod tests;

pub use circuit_file::Contents;
use circuit_file::SavedCircuit;
use index::{Entry, Index, LeftOut};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, Metadata};
use std::io::{self, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::UNIX_EPOCH;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
use uuid::Uuid;

const NAME_RULE: &str = "Use 1–80 letters, numbers, spaces, hyphens or underscores for the name. Start with a letter or number.";
const LONGEST_NAME: usize = 80;
static NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*$").unwrap());

#[derive(Deserialize)]
#[serde(
    tag = "command",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    List {
        root_id: Option<String>,
    },
    ListLeftOut,
    Read {
        id: String,
    },
    OpenResolved {
        id: String,
    },
    ResolveSubcircuits {
        circuit_ids: Vec<String>,
        root_id: Option<String>,
    },
    Create {
        name: String,
        #[serde(flatten)]
        contents: Contents,
    },
    Update {
        id: String,
        base_revision: String,
        #[serde(flatten)]
        contents: Contents,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Refusal {
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_revision: Option<String>,
}

impl<T: Into<String>> From<T> for Refusal {
    fn from(error: T) -> Self {
        Self {
            error: error.into(),
            current_revision: None,
        }
    }
}

fn unusable(error: io::Error) -> Refusal {
    if error.kind() == io::ErrorKind::PermissionDenied {
        "Flipflop isn’t allowed to use the circuit folder. Check System Settings, Privacy & Security, Files & Folders.".into()
    } else {
        format!("The circuit folder can’t be used. {error}").into()
    }
}

struct Target {
    id: String,
    file: String,
    name: String,
    exists: bool,
}

pub struct Workspace {
    folder: PathBuf,
    id: String,
}

fn id_of(folder: &Metadata) -> String {
    let created = folder
        .created()
        .ok()
        .and_then(|created| created.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    format!("{}-{}", folder.ino(), created.as_nanos())
}

fn sort_key(name: &str) -> String {
    name.nfd()
        .filter(|letter| !is_combining_mark(*letter))
        .collect::<String>()
        .to_lowercase()
}

impl Workspace {
    pub fn open(folder: &Path) -> Result<Self, Refusal> {
        let opened = folder
            .canonicalize()
            .and_then(|folder| Ok((fs::metadata(&folder)?, folder)));
        match opened {
            Ok((metadata, folder)) if metadata.is_dir() => Ok(Self {
                folder,
                id: id_of(&metadata),
            }),
            _ => Err(format!(
                "The folder {} can’t be opened. Choose it again.",
                folder.display()
            )
            .into()),
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    pub fn answer(&self, request: Request) -> Result<Value, Refusal> {
        match request {
            Request::List { root_id } => self.list(root_id.as_deref()),
            Request::ListLeftOut => self.list_left_out(),
            Request::Read { id } => {
                let index = self.index()?;
                let Entry { name, circuit, .. } = index.find(&id)?;
                Ok(json!({ "name": name, "circuit": circuit }))
            }
            Request::OpenResolved { id } => self.open_resolved(&id),
            Request::ResolveSubcircuits {
                circuit_ids,
                root_id,
            } => {
                let circuits = self.index()?.circuits;
                Ok(links::resolve(circuit_ids, &circuits, root_id.as_deref()).into())
            }
            Request::Create { name, contents } => self.create(&name, contents),
            Request::Update {
                id,
                base_revision,
                contents,
            } => self.update(&id, &base_revision, contents),
        }
    }

    fn check_folder(&self) -> Result<(), Refusal> {
        match fs::metadata(&self.folder) {
            Ok(metadata) if id_of(&metadata) == self.id => Ok(()),
            _ => Err("The circuit folder was moved or replaced. Choose it again.".into()),
        }
    }

    fn index(&self) -> Result<Index, Refusal> {
        self.check_folder()?;
        Index::read(&self.folder).map_err(unusable)
    }

    fn list(&self, root_id: Option<&str>) -> Result<Value, Refusal> {
        let Index { circuits, .. } = self.index()?;
        let excluded = root_id
            .map(|id| links::with_dependents(&circuits, id))
            .unwrap_or_default();
        let mut entries: Vec<_> = circuits
            .values()
            .filter(|entry| entry.usable && !excluded.contains(&entry.circuit.id))
            .collect();
        entries.sort_by_cached_key(|entry| (sort_key(&entry.name), &entry.circuit.id));
        Ok(entries
            .iter()
            .map(|Entry { name, circuit, .. }| {
                json!({ "name": name, "id": circuit.id, "revision": circuit.revision })
            })
            .collect())
    }

    fn list_left_out(&self) -> Result<Value, Refusal> {
        let Index { mut left_out, .. } = self.index()?;
        left_out.sort_by_cached_key(|left_out| sort_key(&left_out.file));
        Ok(left_out
            .iter()
            .map(|LeftOut { file, reason, .. }| json!({ "file": file, "reason": reason }))
            .collect())
    }

    fn open_resolved(&self, id: &str) -> Result<Value, Refusal> {
        let index = self.index()?;
        let Entry { name, circuit, .. } = index.find(id)?;
        let mut parents: Vec<_> = index
            .circuits
            .values()
            .map(|parent| {
                let placed = parent.circuit.placed_ids();
                (parent, placed.filter(|placed| *placed == id).count())
            })
            .filter(|(_, count)| *count > 0)
            .collect();
        parents.sort_by_cached_key(|(parent, _)| (sort_key(&parent.name), &parent.circuit.id));
        let placements: Value = parents
            .iter()
            .map(|(parent, count)| {
                json!({ "parentId": parent.circuit.id, "parentName": parent.name, "count": count })
            })
            .collect();
        Ok(json!({
            "name": name,
            "circuit": circuit,
            "definitions": links::definitions(circuit, &index.circuits),
            "placements": placements,
        }))
    }

    fn create(&self, name: &str, contents: Contents) -> Result<Value, Refusal> {
        let name: String = name.trim().nfc().collect();
        if name.encode_utf16().count() > LONGEST_NAME || !NAME.is_match(&name) {
            return Err(NAME_RULE.into());
        }
        let _lock = self.lock()?;
        let target = Target {
            id: Uuid::new_v4().to_string(),
            file: format!("{name}.json"),
            name,
            exists: false,
        };
        self.save(&self.index()?, target, contents)
    }

    fn update(&self, id: &str, base_revision: &str, contents: Contents) -> Result<Value, Refusal> {
        let _lock = self.lock()?;
        let index = self.index()?;
        let current = index
            .find(id)
            .map_err(|reason| format!("{reason} Save a copy to keep your changes."))?;
        if current.circuit.revision != base_revision {
            return Err(Refusal {
                error: "Save conflict. The saved circuit has changed. Your draft is still open."
                    .into(),
                current_revision: Some(current.circuit.revision.clone()),
            });
        }
        let target = Target {
            id: id.to_owned(),
            file: current.file.clone(),
            name: current.name.clone(),
            exists: true,
        };
        self.save(&index, target, contents)
    }

    fn lock(&self) -> Result<File, Refusal> {
        self.check_folder()?;
        let folder = File::open(&self.folder).map_err(unusable)?;
        let _ = folder.lock();
        Ok(folder)
    }

    fn save(&self, index: &Index, target: Target, contents: Contents) -> Result<Value, Refusal> {
        let circuit = SavedCircuit {
            version: contents.oldest_version()?,
            id: target.id,
            revision: Uuid::new_v4().to_string(),
            positions: contents.positions,
            netlist: contents.netlist,
        };
        if let Some(problem) = links::problem(&circuit, &index.circuits) {
            return Err(index.explain(problem).into());
        }
        if target.exists {
            let mut after = index.circuits.clone();
            after.insert(
                circuit.id.clone(),
                Entry {
                    file: target.file.clone(),
                    name: target.name.clone(),
                    circuit: circuit.clone(),
                    usable: true,
                },
            );
            if let Some(problem) = links::broken_dependent(&index.circuits, &after, &circuit.id) {
                return Err(problem.into());
            }
        }
        self.write(&target.file, &circuit, target.exists)?;
        Ok(json!({ "name": target.name, "circuit": circuit }))
    }

    fn write(&self, file: &str, circuit: &SavedCircuit, replace: bool) -> Result<(), Refusal> {
        let mut json = serde_json::to_vec(circuit).map_err(|error| unusable(error.into()))?;
        json.push(b'\n');
        let mut staged = tempfile::Builder::new()
            .prefix(".flipflop-")
            .tempfile_in(&self.folder)
            .map_err(unusable)?;
        staged
            .write_all(&json)
            .and_then(|()| staged.as_file().sync_all())
            .map_err(unusable)?;
        self.check_folder()?;
        let path = self.folder.join(file);
        let written = if replace {
            staged.persist(path)
        } else {
            staged.persist_noclobber(path)
        };
        match written {
            Ok(_) => Ok(()),
            Err(failed) if failed.error.kind() == io::ErrorKind::AlreadyExists => {
                Err("That circuit name is already in use.".into())
            }
            Err(failed) => Err(unusable(failed.error)),
        }
    }
}

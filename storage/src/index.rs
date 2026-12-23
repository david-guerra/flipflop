use crate::circuit_file::{DAMAGED, MAX_BYTES, SavedCircuit};
use crate::links;
use regex::Regex;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;
use std::{fs, io};

pub type Circuits = BTreeMap<String, Entry>;

#[derive(Clone)]
pub struct Entry {
    pub file: String,
    pub name: String,
    pub circuit: SavedCircuit,
    pub usable: bool,
}

pub struct LeftOut {
    pub file: String,
    pub reason: String,
    pub id: Option<String>,
}

#[derive(Default)]
pub struct Index {
    pub circuits: Circuits,
    pub left_out: Vec<LeftOut>,
}

fn read_circuit(path: &Path) -> Option<Result<SavedCircuit, String>> {
    let read = fs::symlink_metadata(path).and_then(|metadata| {
        if metadata.len() > MAX_BYTES as u64 {
            Ok(None)
        } else {
            fs::read(path).map(Some)
        }
    });
    match read {
        Ok(Some(bytes)) => Some(SavedCircuit::read(&bytes).map_err(Into::into)),
        Ok(None) => Some(Err(format!(
            "Too large. A circuit file can be up to {} KiB.",
            MAX_BYTES / 1024
        ))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(_) => Some(Err("Can’t be opened. Check the file’s permissions.".into())),
    }
}

fn name_of(file: &str) -> Option<&str> {
    let (name, extension) = file.rsplit_once('.')?;
    extension.eq_ignore_ascii_case("json").then_some(name)
}

impl Index {
    pub fn read(folder: &Path) -> io::Result<Self> {
        let mut index = Self::default();
        let mut usable: BTreeMap<String, Vec<Entry>> = BTreeMap::new();
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let Ok(file) = entry.file_name().into_string() else {
                continue;
            };
            let Some(name) = name_of(&file).map(str::to_owned) else {
                continue;
            };
            if !entry.file_type()?.is_file() {
                continue;
            }
            match read_circuit(&entry.path()) {
                None => {}
                Some(Err(reason)) => index.leave_out(file, reason, None),
                Some(Ok(circuit)) => {
                    let id = circuit.id.clone();
                    let entry = Entry {
                        file,
                        name,
                        usable: circuit.version > 1
                            || links::problem(&circuit, &Circuits::new()).is_none(),
                        circuit,
                    };
                    if entry.usable {
                        usable.entry(id).or_default().push(entry);
                    } else {
                        index.leave_out(entry.file.clone(), DAMAGED.into(), Some(id.clone()));
                        index.circuits.entry(id).or_insert(entry);
                    }
                }
            }
        }
        for (id, mut entries) in usable {
            if entries.len() == 1 {
                index.circuits.insert(id, entries.remove(0));
            } else {
                index.circuits.remove(&id);
                index.leave_out_copies(&id, entries);
            }
        }
        Ok(index)
    }

    fn leave_out(&mut self, file: String, reason: String, id: Option<String>) {
        self.left_out.push(LeftOut { file, reason, id });
    }

    fn leave_out_copies(&mut self, id: &str, entries: Vec<Entry>) {
        let mut files: Vec<_> = entries.into_iter().map(|entry| entry.file).collect();
        files.sort_unstable();
        for file in &files {
            let others: Vec<_> = files
                .iter()
                .filter(|other| *other != file)
                .map(String::as_str)
                .collect();
            let reason = format!(
                "The same circuit as {}. Keep only one of them in this folder.",
                others.join(", ")
            );
            self.leave_out(file.clone(), reason, Some(id.to_owned()));
        }
    }

    fn may_be_in(&self) -> String {
        let mut files: Vec<_> = self
            .left_out
            .iter()
            .filter(|left_out| left_out.id.is_none())
            .map(|left_out| left_out.file.as_str())
            .collect();
        if files.is_empty() {
            return String::new();
        }
        files.sort_unstable();
        format!(
            " It may be in a file that can’t be used: {}.",
            files.join(", ")
        )
    }

    pub fn find(&self, id: &str) -> Result<&Entry, String> {
        if let Some(entry) = self.circuits.get(id).filter(|entry| entry.usable) {
            return Ok(entry);
        }
        Err(self
            .left_out
            .iter()
            .find(|left_out| left_out.id.as_deref() == Some(id))
            .map_or_else(
                || format!("The saved circuit was not found.{}", self.may_be_in()),
                |LeftOut { file, reason, .. }| format!("{file} was left out. {reason}"),
            ))
    }

    pub fn explain(&self, problem: String) -> String {
        static MISSING: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r#"missing saved circuit "[^"]*" for (.*)"#).unwrap());
        let mentioned = |left_out: &&LeftOut| {
            left_out
                .id
                .as_ref()
                .is_some_and(|id| problem.contains(id.as_str()))
        };
        if let Some(LeftOut { file, reason, .. }) = self.left_out.iter().find(mentioned) {
            return format!("This circuit uses {file}, which was left out. {reason}");
        }
        match MISSING.captures(&problem) {
            Some(missing) => format!(
                "The saved circuit for {} was not found.{}",
                &missing[1],
                self.may_be_in()
            ),
            None => problem,
        }
    }
}

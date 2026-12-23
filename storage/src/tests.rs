use crate::{Refusal, Request, Workspace};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs::{self, File, Permissions};
use std::io::Read;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::{env, thread};
use tempfile::TempDir;
use uuid::Uuid;

const LIMIT: usize = 256 * 1024;

struct Folder {
    _parent: TempDir,
    path: PathBuf,
    workspace: Workspace,
}

impl Folder {
    fn new() -> Self {
        let parent = tempfile::tempdir().unwrap();
        let path = parent.path().canonicalize().unwrap().join("circuits");
        fs::create_dir(&path).unwrap();
        let workspace = Workspace::open(&path).unwrap();
        Self {
            _parent: parent,
            path,
            workspace,
        }
    }

    fn beside(&self, name: &str) -> PathBuf {
        self.path.with_file_name(name)
    }

    fn try_create(&self, name: &str, contents: &Value) -> Result<Value, Refusal> {
        ask(
            &self.workspace,
            with(contents, json!({ "command": "create", "name": name })),
        )
    }

    fn create(&self, name: &str, contents: &Value) -> Value {
        self.try_create(name, contents).unwrap()["circuit"].take()
    }

    fn update(&self, base: &Value, contents: &Value) -> Result<Value, Refusal> {
        ask(
            &self.workspace,
            with(
                contents,
                json!({ "command": "update", "id": base["id"], "baseRevision": base["revision"] }),
            ),
        )
    }

    fn open(&self, circuit: &Value) -> Result<Value, Refusal> {
        ask(
            &self.workspace,
            json!({ "command": "openResolved", "id": circuit["id"] }),
        )
    }

    fn inspect(&self, circuit: &Value) -> Result<Value, Refusal> {
        ask(
            &self.workspace,
            json!({ "command": "read", "id": circuit["id"] }),
        )
    }

    fn list(&self) -> Value {
        ask(&self.workspace, json!({ "command": "list" })).unwrap()
    }

    fn names(&self) -> Vec<String> {
        texts(&self.list(), "name")
    }

    fn left_out(&self) -> Vec<(String, String)> {
        let left_out = ask(&self.workspace, json!({ "command": "listLeftOut" })).unwrap();
        texts(&left_out, "file")
            .into_iter()
            .zip(texts(&left_out, "reason"))
            .collect()
    }

    fn write(&self, file: &str, contents: impl ToString) {
        fs::write(self.path.join(file), contents.to_string()).unwrap();
    }

    fn read(&self, file: &str) -> String {
        fs::read_to_string(self.path.join(file)).unwrap()
    }

    fn copy(&self, file: &str, copy: &str) {
        fs::copy(self.path.join(file), self.path.join(copy)).unwrap();
    }

    fn rename(&self, file: &str, name: &str) {
        fs::rename(self.path.join(file), self.path.join(name)).unwrap();
    }

    fn remove(&self, file: &str) {
        fs::remove_file(self.path.join(file)).unwrap();
    }

    fn files(&self) -> Vec<String> {
        files_in(&self.path)
    }
}

fn files_in(folder: &Path) -> Vec<String> {
    let mut files: Vec<_> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    files.sort();
    files
}

fn ask(workspace: &Workspace, request: Value) -> Result<Value, Refusal> {
    workspace.answer(serde_json::from_value::<Request>(request).unwrap())
}

fn texts(list: &Value, key: &str) -> Vec<String> {
    let entries = list.as_array().unwrap().iter();
    entries
        .map(|entry| entry[key].as_str().unwrap().to_owned())
        .collect()
}

fn with(base: &Value, changes: Value) -> Value {
    let mut changed = base.clone();
    let Value::Object(changes) = changes else {
        panic!("changes are an object")
    };
    changed.as_object_mut().unwrap().extend(changes);
    changed
}

fn circuit(components: Value, wires: &[(&str, &str, &str, &str)]) -> Value {
    let positions: Map<_, _> = components
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(index, part)| {
            let id = part["id"].as_str().unwrap().to_owned();
            (id, json!({ "x": index * 75, "y": 120 }))
        })
        .collect();
    let wires: Vec<_> = wires
        .iter()
        .map(|(source, output, target, input)| {
            json!({
                "from": { "component": source, "pin": output },
                "to": { "component": target, "pin": input },
            })
        })
        .collect();
    json!({ "netlist": { "components": components, "wires": wires }, "positions": positions })
}

fn part(id: &str, kind: &str) -> Value {
    json!({ "id": id, "type": kind })
}

fn bus(id: &str, kind: &str, width: u8) -> Value {
    json!({ "id": id, "type": kind, "width": width })
}

fn placement(id: &str, placed: &Value) -> Value {
    json!({ "id": id, "type": "SUBCIRCUIT", "circuitId": placed["id"] })
}

fn one_input() -> Value {
    circuit(json!([part("A", "INPUT")]), &[])
}

fn input_named(id: &str) -> Value {
    circuit(json!([part(id, "INPUT")]), &[])
}

fn half_adder() -> Value {
    circuit(
        json!([
            { "id": "A", "type": "INPUT", "initial": 0 },
            { "id": "B", "type": "INPUT", "initial": 0 },
            part("xor", "XOR"),
            part("and", "AND"),
            part("Sum", "OUTPUT"),
            part("Carry", "OUTPUT"),
        ]),
        &[
            ("A", "out", "xor", "a"),
            ("B", "out", "xor", "b"),
            ("A", "out", "and", "a"),
            ("B", "out", "and", "b"),
            ("xor", "out", "Sum", "in"),
            ("and", "out", "Carry", "in"),
        ],
    )
}

fn moved(contents: &Value, id: &str, x: usize) -> Value {
    let mut moved = json!({ "netlist": contents["netlist"], "positions": contents["positions"] });
    moved["positions"][id] = json!({ "x": x, "y": 200 });
    moved
}

fn saved_file(version: u8, contents: &Value) -> Value {
    with(
        contents,
        json!({ "version": version, "id": Uuid::new_v4().to_string(), "revision": Uuid::new_v4().to_string() }),
    )
}

fn badly_wired(saved: &Value) -> Value {
    let wired = circuit(json!([part("A", "INPUT")]), &[("A", "missing", "A", "in")]);
    with(saved, wired)
}

fn torn(saved: &Value) -> String {
    let json = saved.to_string();
    json[..json.len() - 20].to_owned()
}

fn padded(saved: &Value, size: usize) -> String {
    let json = saved.to_string();
    let spaces = " ".repeat(size - json.len());
    json + &spaces
}

fn summary(name: &str, circuit: &Value) -> Value {
    json!({ "name": name, "id": circuit["id"], "revision": circuit["revision"] })
}

fn refusal(answer: Result<Value, Refusal>) -> Value {
    serde_json::to_value(answer.unwrap_err()).unwrap()
}

#[track_caller]
fn assert_refused(answer: Result<Value, Refusal>, parts: &[&str]) {
    let refusal = refusal(answer);
    let error = refusal["error"].as_str().unwrap();
    for part in parts {
        assert!(error.contains(part), "{error:?} says {part:?}");
    }
    assert_eq!(
        refusal,
        json!({ "error": error }),
        "only a conflict names a revision"
    );
    let words = error.split(|letter: char| !letter.is_ascii_hexdigit() && letter != '-');
    assert!(
        !words.into_iter().any(|word| Uuid::try_parse(word).is_ok()),
        "the author never meets a circuit ID: {error}"
    );
}

#[track_caller]
fn assert_left_out(folder: &Folder, expected: &[(&str, &str)]) {
    let left_out = folder.left_out();
    let files: Vec<_> = left_out.iter().map(|(file, _)| file.as_str()).collect();
    let expected_files: Vec<_> = expected.iter().map(|(file, _)| *file).collect();
    assert_eq!(files, expected_files);
    for ((file, reason), (_, part)) in left_out.iter().zip(expected) {
        assert!(reason.contains(part), "{file}: {reason:?} says {part:?}");
    }
}

#[test]
fn a_folder_keeps_its_id_after_saves_and_a_move_and_a_copy_gets_its_own() {
    let folder = Folder::new();
    let id = folder.workspace.id().to_owned();
    folder.create("half-adder", &half_adder());
    let [moved, copy] = [folder.beside("moved"), folder.beside("copy")];
    fs::rename(&folder.path, &moved).unwrap();
    fs::create_dir(&copy).unwrap();
    fs::copy(moved.join("half-adder.json"), copy.join("half-adder.json")).unwrap();

    let reopened = Workspace::open(&moved).unwrap();
    assert_eq!(reopened.id(), id);
    assert_eq!(reopened.folder(), moved);
    let another = with(
        &one_input(),
        json!({ "command": "create", "name": "another" }),
    );
    ask(&reopened, another).unwrap();
    assert_eq!(Workspace::open(&moved).unwrap().id(), id);
    let copied = Workspace::open(&copy).unwrap();
    assert_ne!(copied.id(), id);
    assert_eq!(copied.folder(), copy);
}

#[cfg(target_os = "macos")]
#[test]
fn the_top_folders_of_two_disks_have_different_ids() {
    let disks = ["/", "/System/Volumes/Preboot"].map(|disk| Workspace::open(Path::new(disk)));
    if let [Ok(system), Ok(preboot)] = disks {
        assert_ne!(system.id(), preboot.id());
    }
}

#[test]
fn a_folder_that_is_gone_or_is_a_file_is_not_opened() {
    let folder = Folder::new();
    folder.write("notes.md", "Remember the carry.");
    for path in [folder.beside("gone"), folder.path.join("notes.md")] {
        let refusal = Workspace::open(&path).err().unwrap();
        assert_eq!(
            refusal.error,
            format!(
                "The folder {} can’t be opened. Choose it again.",
                path.display()
            )
        );
    }
}

#[test]
fn a_folder_moved_or_replaced_while_open_is_not_used() {
    let folder = Folder::new();
    let saved = folder.create("half-adder", &half_adder());
    let bytes = folder.read("half-adder.json");
    let away = folder.beside("away");
    fs::rename(&folder.path, &away).unwrap();
    let assert_not_used = || {
        for answer in [
            ask(&folder.workspace, json!({ "command": "list" })),
            folder.open(&saved),
            folder.try_create("another", &half_adder()),
            folder.update(&saved, &moved(&saved, "xor", 350)),
        ] {
            assert_refused(answer, &["moved or replaced", "Choose it again"]);
        }
    };
    assert_not_used();

    fs::create_dir(&folder.path).unwrap();
    folder.write("half-adder.json", &bytes);
    assert_not_used();
    for path in [&folder.path, &away] {
        assert_eq!(files_in(path), ["half-adder.json"]);
        assert_eq!(
            fs::read_to_string(path.join("half-adder.json")).unwrap(),
            bytes
        );
    }
}

#[test]
fn a_new_circuit_is_one_whole_file_named_after_it() {
    let folder = Folder::new();
    let saved = folder.try_create("half-adder", &half_adder()).unwrap();
    assert_eq!(saved["name"], "half-adder");
    let circuit = &saved["circuit"];
    for id in ["id", "revision"] {
        assert!(Uuid::try_parse(circuit[id].as_str().unwrap()).is_ok());
    }
    let expected = with(
        &half_adder(),
        json!({ "version": 1, "id": circuit["id"], "revision": circuit["revision"] }),
    );
    assert_eq!(circuit, &expected);
    assert_eq!(folder.files(), ["half-adder.json"]);
    let file: Value = serde_json::from_str(&folder.read("half-adder.json")).unwrap();
    assert_eq!(file, expected);
    assert_eq!(folder.list(), json!([summary("half-adder", circuit)]));
}

#[test]
fn a_renamed_file_keeps_its_circuit_and_is_the_one_saved_again() {
    let folder = Folder::new();
    let first = folder.create("half-adder", &half_adder());
    folder.rename("half-adder.json", "renamed.json");
    let opened = folder.open(&first).unwrap();
    assert_eq!(
        opened,
        json!({ "name": "renamed", "circuit": first, "definitions": {}, "placements": [] })
    );
    assert_eq!(
        folder.inspect(&first).unwrap(),
        json!({ "name": "renamed", "circuit": first })
    );

    let change = moved(&first, "xor", 350);
    let saved = folder.update(&first, &change).unwrap();
    let circuit = &saved["circuit"];
    assert_eq!(saved["name"], "renamed");
    assert_eq!(circuit["id"], first["id"]);
    assert_ne!(circuit["revision"], first["revision"]);
    assert_eq!(circuit["positions"], change["positions"]);
    assert_eq!(folder.files(), ["renamed.json"]);
    let file: Value = serde_json::from_str(&folder.read("renamed.json")).unwrap();
    assert_eq!(&file, circuit);
}

#[test]
fn a_save_from_an_older_revision_is_refused_and_names_the_current_one() {
    let folder = Folder::new();
    let first = folder.create("half-adder", &half_adder());
    let second = folder.update(&first, &moved(&first, "xor", 350)).unwrap();
    let bytes = folder.read("half-adder.json");

    let refusal = refusal(folder.update(&first, &moved(&first, "xor", 400)));
    assert!(
        refusal["error"]
            .as_str()
            .unwrap()
            .starts_with("Save conflict.")
    );
    assert_eq!(refusal["currentRevision"], second["circuit"]["revision"]);
    assert_eq!(folder.read("half-adder.json"), bytes);
    assert_eq!(folder.files(), ["half-adder.json"]);
}

#[test]
fn a_circuit_the_engine_or_the_format_rejects_is_not_saved() {
    let folder = Folder::new();
    let saved = folder.create("half-adder", &half_adder());
    let bytes = folder.read("half-adder.json");
    let change = |pointer: &str, value: Value| {
        let mut changed = half_adder();
        *changed.pointer_mut(pointer).unwrap() = value;
        changed
    };
    let mut twice_driven = half_adder();
    let first_wire = twice_driven["netlist"]["wires"][0].clone();
    twice_driven["netlist"]["wires"]
        .as_array_mut()
        .unwrap()
        .push(first_wire);
    let mut unplaced = half_adder();
    unplaced["positions"].as_object_mut().unwrap().remove("xor");
    let mut rotated = half_adder();
    rotated["positions"]["xor"]["turn"] = json!(1);
    let placed_nothing = circuit(json!([part("adder", "SUBCIRCUIT")]), &[]);

    for (contents, reason) in [
        (twice_driven, "multiple drivers for xor.a"),
        (unplaced, "one position for every component ID"),
        (rotated, "not complete"),
        (change("/positions/xor/x", json!(-1)), "not complete"),
        (change("/netlist/wires/0/from", json!("A")), "not complete"),
        (placed_nothing, "not complete"),
    ] {
        assert_refused(folder.update(&saved, &contents), &[reason]);
        assert_refused(folder.try_create("another", &contents), &[reason]);
        assert_eq!(folder.files(), ["half-adder.json"]);
        assert_eq!(folder.read("half-adder.json"), bytes);
    }
}

#[test]
fn a_program_that_reads_during_saves_finds_one_whole_file_per_circuit() {
    let folder = Folder::new();
    let first = folder.create("half-adder", &half_adder());
    let path = folder.path.join("half-adder.json");
    let before = folder.read("half-adder.json");
    let mut opened_before = File::open(&path).unwrap();
    thread::scope(|scope| {
        let saves = scope.spawn(|| {
            let mut base = first.clone();
            for step in 0..20 {
                let saved = folder.update(&base, &moved(&base, "xor", step));
                base = saved.unwrap()["circuit"].take();
            }
        });
        while !saves.is_finished() {
            let read: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(read["id"], first["id"]);
            for file in folder.files() {
                assert!(
                    file == "half-adder.json" || file.starts_with(".flipflop-"),
                    "{file} is neither the circuit nor its hidden copy"
                );
            }
        }
    });
    let mut read = String::new();
    opened_before.read_to_string(&mut read).unwrap();
    assert_eq!(
        read, before,
        "a file opened before the saves still reads whole"
    );
    assert_eq!(folder.files(), ["half-adder.json"]);
}

#[test]
fn the_largest_circuit_the_engine_accepts_is_saved_and_listed_again() {
    let folder = Folder::new();
    let long_id = |start: &str| format!("{start:A<32}");
    let [first, second, out] = ["first", "second", "out"].map(long_id);
    let pins = json!([
        part(&first, "INPUT"),
        part(&second, "INPUT"),
        part(&out, "OUTPUT")
    ]);
    let child = folder.create("child", &circuit(pins, &[]));
    let ids: Vec<_> = (0..257)
        .map(|index| long_id(&format!("p{index}-")))
        .collect();
    let sheet = |ids: &[String], wires: usize| {
        let parts: Vec<_> = ids.iter().map(|id| placement(id, &child)).collect();
        let inputs = ids.iter().flat_map(|id| [(id, &first), (id, &second)]);
        let wires: Vec<_> = inputs
            .cycle()
            .take(wires)
            .map(|(id, pin)| (ids[0].as_str(), out.as_str(), id.as_str(), pin.as_str()))
            .collect();
        let mut sheet = circuit(json!(parts), &wires);
        let long_number = 1.2345678901234567e-100;
        for position in sheet["positions"].as_object_mut().unwrap().values_mut() {
            *position = json!({ "x": long_number, "y": long_number });
        }
        sheet
    };

    let largest = folder.create("largest", &sheet(&ids[..256], 512));
    assert_left_out(&folder, &[]);
    assert_eq!(
        folder.list(),
        json!([summary("child", &child), summary("largest", &largest)])
    );
    assert_eq!(folder.open(&largest).unwrap()["circuit"], largest);

    let mut longer_id = ids[..256].to_vec();
    longer_id[0].push('A');
    for (larger, reason) in [
        (sheet(&ids, 512), "1–256 components"),
        (sheet(&ids[..256], 513), "at most 512 wires"),
        (sheet(&longer_id, 512), "up to 31 letters"),
    ] {
        assert_refused(folder.try_create("larger", &larger), &[reason]);
    }
}

#[test]
fn the_format_version_is_the_oldest_that_fits_the_contents() {
    let folder = Folder::new();
    let adder = folder.create("half-adder", &half_adder());
    let linked = circuit(json!([placement("adder", &adder)]), &[]);
    for (version, contents) in [
        (1, half_adder()),
        (2, linked.clone()),
        (3, circuit(json!([bus("data", "INPUT", 4)]), &[])),
        (3, circuit(json!([bus("split", "SPLIT", 4)]), &[])),
        (3, circuit(json!([bus("join", "JOIN", 4)]), &[])),
        (3, circuit(json!([part("low", "LOW")]), &[])),
        (
            3,
            circuit(json!([placement("adder", &adder), part("low", "LOW")]), &[]),
        ),
    ] {
        let first = folder.create("changing", &half_adder());
        assert_eq!(first["version"], 1);
        let saved = folder.update(&first, &contents).unwrap();
        assert_eq!(saved["circuit"]["version"], version, "{contents}");
        let again = folder.update(&saved["circuit"], &half_adder()).unwrap();
        assert_eq!(
            again["circuit"]["version"], 1,
            "without them it is version 1 again"
        );
        folder.remove("changing.json");
    }
}

#[test]
fn versions_1_2_and_3_open_unless_they_hold_what_only_a_newer_one_allows() {
    let folder = Folder::new();
    let adder = folder.create("half-adder", &half_adder());
    let linked = circuit(json!([placement("adder", &adder)]), &[]);
    let bused = circuit(json!([bus("data", "INPUT", 4)]), &[]);
    for (file, version, contents) in [
        ("plain 1", 1, &half_adder()),
        ("plain 2", 2, &half_adder()),
        ("plain 3", 3, &half_adder()),
        ("linked 2", 2, &linked),
        ("linked 3", 3, &linked),
        ("bused 3", 3, &bused),
        ("bad linked 1", 1, &linked),
        ("bad bused 1", 1, &bused),
        ("bad bused 2", 2, &bused),
        ("bad 0", 0, &half_adder()),
    ] {
        folder.write(&format!("{file}.json"), saved_file(version, contents));
    }
    assert_eq!(
        folder.names(),
        [
            "bused 3",
            "half-adder",
            "linked 2",
            "linked 3",
            "plain 1",
            "plain 2",
            "plain 3"
        ]
    );
    assert_left_out(
        &folder,
        &[
            ("bad 0.json", "Damaged"),
            ("bad bused 1.json", "Damaged"),
            ("bad bused 2.json", "Damaged"),
            ("bad linked 1.json", "Damaged"),
        ],
    );
}

#[test]
fn linked_circuits_open_with_the_latest_definitions_and_the_circuits_that_place_them() {
    let folder = Folder::new();
    let child = folder.create("half-adder", &half_adder());
    let parent = folder.create(
        "parent",
        &circuit(
            json!([
                placement("h0", &child),
                placement("h1", &child),
                part("result", "OUTPUT")
            ]),
            &[("h0", "Sum", "result", "in")],
        ),
    );
    let outer = folder.create(
        "grandparent",
        &circuit(json!([placement("p", &parent)]), &[]),
    );
    let changed = folder.update(&child, &moved(&child, "xor", 350)).unwrap();
    folder.rename("half-adder.json", "renamed.json");
    let definition = |name: &str, circuit: &Value| json!({ "name": name, "revision": circuit["revision"], "netlist": circuit["netlist"] });
    let id = |circuit: &Value| circuit["id"].as_str().unwrap().to_owned();
    let of_child = definition("renamed", &changed["circuit"]);

    let opened = folder.open(&parent).unwrap();
    assert_eq!(opened["circuit"], parent);
    assert_eq!(opened["definitions"], json!({ id(&child): of_child }));
    assert_eq!(
        opened["placements"],
        json!([{ "parentId": outer["id"], "parentName": "grandparent", "count": 1 }])
    );
    assert_eq!(
        folder.open(&child).unwrap()["placements"],
        json!([{ "parentId": parent["id"], "parentName": "parent", "count": 2 }])
    );
    assert_eq!(
        folder.open(&outer).unwrap()["definitions"],
        json!({ id(&child): of_child, id(&parent): definition("parent", &parent) })
    );

    let damaged = badly_wired(&changed["circuit"]);
    folder.write("renamed.json", &damaged);
    let resolve = json!({
        "command": "resolveSubcircuits",
        "circuitIds": [child["id"], child["id"], parent["id"], Uuid::new_v4().to_string()],
        "rootId": parent["id"],
    });
    assert_eq!(
        ask(&folder.workspace, resolve).unwrap(),
        json!({ id(&child): definition("renamed", &damaged) }),
        "the engine can say what is wrong with a damaged but readable definition"
    );
    assert_refused(folder.open(&child), &["renamed.json", "Damaged"]);
}

#[test]
fn a_save_cannot_break_a_circuit_that_uses_it() {
    let folder = Folder::new();
    let parts = |result: &str| {
        json!([
            { "id": "source", "type": "INPUT", "initial": 0 },
            part("feedback", "INPUT"),
            part(result, "OUTPUT"),
        ])
    };
    let child = folder.create(
        "child",
        &circuit(parts("result"), &[("source", "out", "result", "in")]),
    );
    let unrelated = folder.create("unrelated", &one_input());
    let parent = folder.create(
        "parent",
        &circuit(
            json!([
                placement("other", &unrelated),
                placement("placed", &child),
                part("inverter", "NOT"),
            ]),
            &[
                ("placed", "result", "inverter", "in"),
                ("inverter", "out", "placed", "feedback"),
            ],
        ),
    );
    let bytes = folder.read("child.json");
    let renamed_pin = circuit(parts("renamed"), &[("source", "out", "renamed", "in")]);
    let loop_through_it = circuit(parts("result"), &[("feedback", "out", "result", "in")]);
    let assert_protected = || {
        assert_refused(
            folder.update(&child, &renamed_pin),
            &["Saved circuit parent: ", "wire 0", "placed.result"],
        );
        assert_refused(
            folder.update(&child, &loop_through_it),
            &["Saved circuit parent: ", "combinational cycle"],
        );
        assert_eq!(folder.read("child.json"), bytes);
    };
    assert_protected();
    assert_eq!(folder.open(&parent).unwrap()["circuit"], parent);
    assert_eq!(
        folder.files(),
        ["child.json", "parent.json", "unrelated.json"]
    );

    folder.remove("unrelated.json");
    assert_protected();
    folder.update(&child, &moved(&child, "source", 8)).unwrap();
}

#[test]
fn a_save_cannot_break_a_circuit_that_uses_it_through_another() {
    let folder = Folder::new();
    let child = folder.create(
        "child",
        &circuit(
            json!([
                part("source", "INPUT"),
                part("feedback", "INPUT"),
                part("result", "OUTPUT")
            ]),
            &[("source", "out", "result", "in")],
        ),
    );
    let rewired = |wires| {
        let mut contents = moved(&child, "source", 0);
        contents["netlist"]["wires"] = wires;
        contents
    };
    let feedback = rewired(json!([{
        "from": { "component": "feedback", "pin": "out" },
        "to": { "component": "result", "pin": "in" },
    }]));
    let parent = folder.create(
        "parent",
        &circuit(
            json!([
                part("in", "INPUT"),
                placement("child", &child),
                part("out", "OUTPUT")
            ]),
            &[
                ("in", "out", "child", "feedback"),
                ("child", "result", "out", "in"),
            ],
        ),
    );
    let unrelated = folder.create("unrelated", &one_input());
    let grandparent = folder.create(
        "grandparent",
        &circuit(
            json!([
                placement("other", &unrelated),
                placement("parent", &parent),
                part("not", "NOT")
            ]),
            &[
                ("parent", "out", "not", "in"),
                ("not", "out", "parent", "in"),
            ],
        ),
    );
    let assert_protected = || {
        assert_refused(
            folder.update(&child, &feedback),
            &[
                "Saved circuit grandparent: ",
                "combinational cycle",
                "parent/",
            ],
        );
    };
    assert_protected();

    folder.write("unrelated.json", badly_wired(&unrelated));
    assert_protected();
    folder.remove("unrelated.json");
    assert_protected();

    let mut with_old_loop = grandparent.clone();
    let netlist = &mut with_old_loop["netlist"];
    let components = netlist["components"].as_array_mut().unwrap();
    components.insert(0, part("old", "NOT"));
    netlist["wires"].as_array_mut().unwrap().push(json!({
        "from": { "component": "old", "pin": "out" },
        "to": { "component": "old", "pin": "in" },
    }));
    with_old_loop["positions"]["old"] = json!({ "x": 0, "y": 0 });
    folder.write("grandparent.json", &with_old_loop);
    assert_protected();

    folder.write("grandparent.json", &grandparent);
    assert_eq!(folder.open(&child).unwrap()["circuit"], child);
    folder.update(&child, &rewired(json!([]))).unwrap();
}

#[test]
fn what_was_already_broken_in_a_dependent_circuit_blocks_only_new_problems() {
    let folder = Folder::new();
    let child = folder.create("child", &input_named("a"));
    let other = folder.create("other", &one_input());
    let parent = folder.create(
        "parent",
        &circuit(
            json!([
                part("source", "INPUT"),
                placement("other", &other),
                placement("child", &child)
            ]),
            &[("source", "out", "child", "a")],
        ),
    );
    let mut unknown_type = other.clone();
    unknown_type["netlist"]["components"][0]["type"] = json!("NO SUCH TYPE");
    folder.write("other.json", unknown_type);
    assert_refused(
        folder.update(&child, &input_named("renamed")),
        &["Saved circuit parent: ", "child.a"],
    );

    let mut missing_pin = parent.clone();
    missing_pin["netlist"]["wires"][0]["to"]["pin"] = json!("b");
    folder.write("parent.json", missing_pin);
    folder
        .update(
            &child,
            &circuit(json!([part("a", "INPUT"), part("b", "INPUT")]), &[]),
        )
        .unwrap();
}

#[test]
fn a_circuit_can_gain_a_gate_where_a_dependent_wires_it_after_an_old_loop() {
    let folder = Folder::new();
    let child = folder.create(
        "child",
        &circuit(
            json!([part("a", "INPUT"), part("q", "OUTPUT")]),
            &[("a", "out", "q", "in")],
        ),
    );
    let looped = circuit(
        json!([part("loop", "NOT"), placement("child", &child)]),
        &[("loop", "out", "loop", "in"), ("loop", "out", "child", "a")],
    );
    folder.write("parent.json", saved_file(2, &looped));
    let inverted = circuit(
        json!([
            part("a", "INPUT"),
            part("q", "OUTPUT"),
            part("inverter", "NOT")
        ]),
        &[
            ("a", "out", "inverter", "in"),
            ("inverter", "out", "q", "in"),
        ],
    );
    folder.update(&child, &inverted).unwrap();
}

#[test]
fn a_clock_cannot_be_removed_or_renamed_once_a_parent_has_wired_it() {
    let folder = Folder::new();
    let clocked = |name: &str| {
        circuit(
            json!([part(name, "CLOCK"), { "id": "bit", "type": "DFF", "initial": 0 }]),
            &[(name, "out", "bit", "clk")],
        )
    };
    let bit = folder.create("bit", &clocked("clock"));
    folder.create("unwired", &circuit(json!([placement("placed", &bit)]), &[]));
    let ticking = folder.update(&bit, &clocked("tick")).unwrap()["circuit"].take();

    folder.create(
        "wired",
        &circuit(
            json!([part("source", "INPUT"), placement("placed", &ticking)]),
            &[("source", "out", "placed", "tick")],
        ),
    );
    let without_clock = circuit(json!([part("bit", "DFF")]), &[]);
    for contents in [clocked("clock"), without_clock] {
        assert_refused(
            folder.update(&ticking, &contents),
            &["Saved circuit wired: ", "placed.tick"],
        );
    }
    assert_eq!(folder.open(&bit).unwrap()["circuit"], ticking);
}

#[test]
fn a_circuit_cannot_contain_itself_and_is_not_offered_where_it_would() {
    let folder = Folder::new();
    let write_with_id = |name: &str, first_digit: u8, version: u8, contents: Value| {
        let id = format!("{first_digit}0000000-0000-4000-8000-000000000000");
        let saved = with(&saved_file(version, &contents), json!({ "id": id }));
        folder.write(&format!("{name}.json"), &saved);
        saved
    };
    let placing = |id: &str, placed: &Value| circuit(json!([placement(id, placed)]), &[]);
    let leaf = write_with_id("leaf", 3, 1, one_input());
    let parent = write_with_id("parent", 2, 2, placing("leaf", &leaf));
    let grandparent = write_with_id("grandparent", 1, 2, placing("parent", &parent));
    let clock = folder.create("clock", &circuit(json!([part("clock", "CLOCK")]), &[]));
    let choices = |root: &Value| {
        let request = json!({ "command": "list", "rootId": root["id"] });
        texts(&ask(&folder.workspace, request).unwrap(), "name")
    };
    assert_eq!(choices(&leaf), ["clock"]);
    assert_eq!(choices(&parent), ["clock", "leaf"]);
    assert_eq!(choices(&grandparent), ["clock", "leaf", "parent"]);
    assert_eq!(choices(&clock), ["grandparent", "leaf", "parent"]);

    let bytes = folder.read("leaf.json");
    for (placed, path) in [(&grandparent, "again/parent/leaf"), (&leaf, "again")] {
        let refusal =
            refusal(folder.update(&leaf, &circuit(json!([placement("again", placed)]), &[])));
        let error = refusal["error"].as_str().unwrap();
        assert!(error.contains("recursive subcircuit reference"), "{error}");
        assert!(error.contains(path), "{error}");
        assert_eq!(folder.read("leaf.json"), bytes);
    }
}

#[test]
fn every_placement_counts_toward_the_size_of_a_dependent_circuit() {
    let folder = Folder::new();
    let inputs = |count: usize| {
        let parts: Vec<_> = (0..count)
            .map(|index| part(&format!("i{index}"), "INPUT"))
            .collect();
        circuit(json!(parts), &[])
    };
    let copies = |count: usize, placed: &Value| {
        let parts: Vec<_> = (0..count)
            .map(|index| placement(&format!("p{index}"), placed))
            .collect();
        circuit(json!(parts), &[])
    };
    let leaf = folder.create("leaf", &inputs(62));
    let parent = folder.create("parent", &copies(4, &leaf));
    let grandparent = folder.create("grandparent", &copies(4, &parent));
    let too_many = "expanded circuit exceeds 1,024 components";
    assert_refused(
        folder.update(&leaf, &inputs(63)),
        &["Saved circuit grandparent: ", too_many],
    );
    assert_refused(
        folder.update(&grandparent, &copies(5, &parent)),
        &[too_many],
    );
    assert_eq!(folder.open(&leaf).unwrap()["circuit"], leaf);
}

#[test]
fn a_bus_a_parent_has_wired_keeps_its_width() {
    let folder = Folder::new();
    let child = folder.create("child", &circuit(json!([bus("data", "INPUT", 4)]), &[]));
    folder.create(
        "parent",
        &circuit(
            json!([bus("source", "INPUT", 4), placement("child", &child)]),
            &[("source", "out", "child", "data")],
        ),
    );
    assert_refused(
        folder.update(&child, &circuit(json!([bus("data", "INPUT", 2)]), &[])),
        &[
            "Saved circuit parent: ",
            "width mismatch",
            "4 bits",
            "2 bits",
        ],
    );
    assert_eq!(folder.open(&child).unwrap()["circuit"], child);
}

#[test]
fn files_that_cannot_be_used_are_left_out_with_a_reason_and_never_overwritten() {
    let folder = Folder::new();
    let good = folder.create("good", &one_input());
    assert_left_out(&folder, &[]);
    let input = || saved_file(1, &one_input());
    let at_limit = input();
    let rejected = badly_wired(&input());
    let newer = with(&input(), json!({ "version": 4 }));
    let files = [
        ("atlimit.json", padded(&at_limit, LIMIT), None),
        ("big.json", padded(&input(), LIMIT + 1), Some("Too large")),
        ("empty.json", String::new(), Some("Damaged")),
        ("list.json", "[]".to_owned(), Some("Damaged")),
        ("newer.json", newer.to_string(), Some("newer version")),
        (
            "newshape.json",
            json!({ "version": 12, "sheets": [] }).to_string(),
            Some("newer version"),
        ),
        (
            "noid.json",
            with(&input(), json!({ "id": "good" })).to_string(),
            Some("Damaged"),
        ),
        ("rejected.json", rejected.to_string(), Some("Damaged")),
        ("torn.json", torn(&input()), Some("Damaged")),
        (
            "unplaced.json",
            with(&input(), json!({ "positions": {} })).to_string(),
            Some("Damaged"),
        ),
    ];
    for (file, contents, _) in &files {
        folder.write(file, contents);
    }

    assert_eq!(
        folder.list(),
        json!([summary("atlimit", &at_limit), summary("good", &good)])
    );
    assert_eq!(folder.open(&good).unwrap()["circuit"], good);
    let left_out: Vec<_> = files
        .iter()
        .filter_map(|(file, _, reason)| Some((*file, (*reason)?)))
        .collect();
    assert_left_out(&folder, &left_out);
    assert_refused(folder.open(&rejected), &["rejected.json", "Damaged"]);
    assert_refused(folder.open(&newer), &["not found", "newer.json"]);

    for (file, contents, _) in &files {
        let name = file.strip_suffix(".json").unwrap();
        assert_refused(folder.try_create(name, &one_input()), &["already in use"]);
        assert_eq!(&folder.read(file), contents);
    }
    assert_eq!(folder.files().len(), files.len() + 1);
}

#[test]
fn a_name_may_use_letters_of_any_language_and_a_refused_one_says_the_rule() {
    let folder = Folder::new();
    let longest = "a".repeat(80);
    for (name, saved_as) in [
        ("Addierer für Größe", "Addierer für Größe"),
        ("加算器 2", "加算器 2"),
        ("полусумматор_1", "полусумматор_1"),
        ("अर्ध-योजक", "अर्ध-योजक"),
        ("Cafe\u{301}", "Caf\u{e9}"),
        ("  half adder ", "half adder"),
        (longest.as_str(), longest.as_str()),
    ] {
        assert_eq!(
            folder.try_create(name, &one_input()).unwrap()["name"],
            saved_as
        );
        assert!(folder.names().contains(&saved_as.to_owned()));
    }
    for same in ["half adder", "Caf\u{e9}", "Cafe\u{301}"] {
        assert_refused(folder.try_create(same, &one_input()), &["already in use"]);
    }

    let files = folder.files();
    let too_long = "a".repeat(81);
    for name in [
        "",
        "   ",
        "---",
        "...",
        "_adder",
        "-adder",
        "\u{301}a",
        "half/adder",
        "../adder",
        "half.adder",
        "half\nadder",
        "🙂",
        too_long.as_str(),
    ] {
        assert_refused(
            folder.try_create(name, &one_input()),
            &[
                "1–80",
                "letters",
                "numbers",
                "spaces",
                "hyphens",
                "underscores",
                "Start with",
            ],
        );
    }
    assert_eq!(folder.files(), files);
}

#[cfg(target_os = "macos")]
#[test]
fn a_name_in_other_capitals_is_already_in_use() {
    let folder = Folder::new();
    folder.create("half-adder", &half_adder());
    let bytes = folder.read("half-adder.json");
    assert_refused(
        folder.try_create("Half-Adder", &one_input()),
        &["already in use"],
    );
    assert_eq!(folder.files(), ["half-adder.json"]);
    assert_eq!(folder.read("half-adder.json"), bytes);
}

#[test]
fn lists_are_in_alphabetical_order_whatever_the_accents_and_capitals() {
    let folder = Folder::new();
    for name in ["zebra", "Öl", "ohm", "apfel 2", "Nand", "Äpfel"] {
        folder.create(name, &one_input());
        folder.write(&format!("{name} torn.json"), "{");
    }
    assert_eq!(
        folder.names(),
        ["Äpfel", "apfel 2", "Nand", "ohm", "Öl", "zebra"]
    );
    let damaged = "Damaged";
    assert_left_out(
        &folder,
        &[
            ("apfel 2 torn.json", damaged),
            ("Äpfel torn.json", damaged),
            ("Nand torn.json", damaged),
            ("ohm torn.json", damaged),
            ("Öl torn.json", damaged),
            ("zebra torn.json", damaged),
        ],
    );
}

#[test]
fn only_files_that_end_in_json_count_as_circuits() {
    let folder = Folder::new();
    let good = folder.create("half-adder", &half_adder());
    for copy in ["half-adder.json.bak", "half-adder", "half-adder.txt"] {
        folder.copy("half-adder.json", copy);
    }
    folder.write("notes.md", "Remember the carry.");
    let shouted = saved_file(1, &one_input());
    folder.write("SHOUTED.JSON", &shouted);
    folder.write("TORN.JSON", "{");
    fs::create_dir(folder.path.join("folder.json")).unwrap();
    fs::write(
        folder.path.join("folder.json/inside.json"),
        saved_file(1, &one_input()).to_string(),
    )
    .unwrap();
    fs::write(
        folder.beside("elsewhere.json"),
        saved_file(1, &one_input()).to_string(),
    )
    .unwrap();
    symlink(
        folder.beside("elsewhere.json"),
        folder.path.join("link.json"),
    )
    .unwrap();
    symlink(
        folder.beside("gone.json"),
        folder.path.join("dangling.json"),
    )
    .unwrap();

    assert_eq!(
        folder.list(),
        json!([summary("half-adder", &good), summary("SHOUTED", &shouted)])
    );
    assert_left_out(&folder, &[("TORN.JSON", "Damaged")]);
}

#[test]
fn saving_a_circuit_whose_file_is_damaged_or_copied_names_the_file_and_offers_a_copy() {
    let folder = Folder::new();
    let adder = folder.create("adder", &one_input());
    let bytes = folder.read("adder.json");
    let save = || folder.update(&adder, &moved(&adder, "A", 8));
    for damaged in [torn(&adder), String::new(), badly_wired(&adder).to_string()] {
        folder.write("adder.json", &damaged);
        assert_refused(save(), &["adder.json", "Save a copy"]);
        assert_eq!(
            folder.read("adder.json"),
            damaged,
            "the file is left for the author to repair"
        );
    }
    folder.write("adder.json", &bytes);
    folder.copy("adder.json", "adder copy.json");
    assert_refused(
        save(),
        &[
            "adder.json",
            "adder copy.json",
            "same circuit",
            "Save a copy",
        ],
    );
    folder.remove("adder copy.json");
    save().unwrap();
}

#[test]
fn saving_a_circuit_that_places_a_missing_damaged_or_copied_one_says_which() {
    let folder = Folder::new();
    let child = folder.create("child", &one_input());
    let parent = folder.create("parent", &circuit(json!([placement("part", &child)]), &[]));
    let save = || folder.update(&parent, &moved(&parent, "part", 8));
    folder.copy("child.json", "child copy.json");
    assert_refused(save(), &["child.json", "child copy.json", "left out"]);
    folder.remove("child copy.json");
    for unreadable in [torn(&child), String::new()] {
        folder.write("child.json", unreadable);
        assert_refused(save(), &["part", "not found", "child.json"]);
    }
    folder.write("child.json", badly_wired(&child));
    assert_refused(save(), &["part"]);
    folder.remove("child.json");
    assert_refused(save(), &["part", "not found"]);
}

#[test]
fn a_copied_file_takes_out_only_the_circuit_it_copies_until_one_copy_is_removed() {
    let folder = Folder::new();
    let twin = folder.create("twin", &half_adder());
    let other = folder.create("other", &one_input());
    let parent = folder.create(
        "parent",
        &circuit(
            json!([placement("adder", &twin), placement("other", &other)]),
            &[],
        ),
    );
    folder.copy("twin.json", "twin copy.json");
    let bytes = folder.read("twin.json");

    let edited = folder.update(&other, &moved(&other, "A", 8)).unwrap()["circuit"].take();
    let others = [summary("other", &edited), summary("parent", &parent)];
    assert_eq!(folder.list(), json!(others));
    let opened = folder.open(&parent).unwrap();
    let definitions: Vec<_> = opened["definitions"].as_object().unwrap().keys().collect();
    assert_eq!(
        definitions,
        [&other["id"]],
        "neither copy is picked as the definition"
    );

    for answer in [
        folder.open(&twin),
        folder.inspect(&twin),
        folder.update(&twin, &moved(&twin, "xor", 350)),
    ] {
        assert_refused(
            answer,
            &["twin.json", "twin copy.json", "The same circuit as"],
        );
    }
    assert_left_out(
        &folder,
        &[
            ("twin copy.json", "The same circuit as twin.json."),
            ("twin.json", "The same circuit as twin copy.json."),
        ],
    );
    for file in ["twin.json", "twin copy.json"] {
        assert_eq!(folder.read(file), bytes);
    }

    folder.copy("twin.json", "third.json");
    assert_left_out(
        &folder,
        &[
            (
                "third.json",
                "The same circuit as twin copy.json, twin.json.",
            ),
            (
                "twin copy.json",
                "The same circuit as third.json, twin.json.",
            ),
            (
                "twin.json",
                "The same circuit as third.json, twin copy.json.",
            ),
        ],
    );

    folder.remove("twin copy.json");
    folder.remove("third.json");
    assert_eq!(folder.names(), ["other", "parent", "twin"]);
    assert_eq!(folder.open(&twin).unwrap()["circuit"], twin);
    assert_left_out(&folder, &[]);
}

#[test]
fn a_valid_file_wins_over_a_damaged_one_with_the_same_circuit() {
    let folder = Folder::new();
    for (damaged_name, valid_name) in [("a", "b"), ("d", "c")] {
        let valid = saved_file(1, &one_input());
        let damaged = badly_wired(&valid).to_string();
        folder.write(&format!("{damaged_name}.json"), &damaged);
        folder.write(&format!("{valid_name}.json"), &valid);
        assert_eq!(folder.open(&valid).unwrap()["name"], valid_name);
        let saved = folder.update(&valid, &moved(&valid, "A", 8)).unwrap();
        assert_eq!(saved["name"], valid_name);
        assert_eq!(folder.read(&format!("{damaged_name}.json")), damaged);
    }
    assert_eq!(folder.names(), ["b", "c"]);
    assert_left_out(&folder, &[("a.json", "Damaged"), ("d.json", "Damaged")]);

    let copied = folder.list()[0]["id"].take();
    folder.copy("b.json", "e.json");
    let resolve = json!({ "command": "resolveSubcircuits", "circuitIds": [copied] });
    assert_eq!(ask(&folder.workspace, resolve).unwrap(), json!({}));
    assert_eq!(
        folder.names(),
        ["c"],
        "a damaged file never stands in for two valid copies"
    );
}

#[test]
fn a_file_that_cannot_be_opened_does_not_affect_the_others() {
    let folder = Folder::new();
    let good = folder.create("good", &one_input());
    let locked = folder.create("locked", &one_input());
    let path = folder.path.join("locked.json");
    fs::set_permissions(&path, Permissions::from_mode(0o000)).unwrap();
    if fs::read(&path).is_ok() {
        return;
    }
    assert_eq!(folder.list(), json!([summary("good", &good)]));
    assert_left_out(&folder, &[("locked.json", "Can’t be opened")]);
    assert_refused(folder.open(&locked), &["not found", "locked.json"]);
    fs::set_permissions(&path, Permissions::from_mode(0o600)).unwrap();
    assert_eq!(folder.open(&locked).unwrap()["circuit"], locked);
}

const SAVES_PER_WRITER: usize = 25;
const FOLDER_FOR_THE_OTHER_PROGRAM: &str = "FLIPFLOP_TEST_FOLDER";

fn save_again_and_again(folder: &Path) -> Vec<(String, String)> {
    let workspace = Workspace::open(folder).unwrap();
    let mut accepted = Vec::new();
    while accepted.len() < SAVES_PER_WRITER {
        let mut base = ask(&workspace, json!({ "command": "list" })).unwrap()[0].take();
        loop {
            let contents = moved(&half_adder(), "xor", accepted.len());
            let save =
                json!({ "command": "update", "id": base["id"], "baseRevision": base["revision"] });
            match ask(&workspace, with(&contents, save)) {
                Ok(saved) => {
                    let revision =
                        |circuit: &Value| circuit["revision"].as_str().unwrap().to_owned();
                    accepted.push((revision(&base), revision(&saved["circuit"])));
                    break;
                }
                Err(refusal) => base["revision"] = refusal.current_revision.unwrap().into(),
            }
        }
    }
    accepted
}

fn assert_no_save_was_lost(folder: &Folder, first: &Value, saves: Vec<(String, String)>) {
    let count = saves.len();
    let next: HashMap<_, _> = saves.into_iter().collect();
    assert_eq!(
        next.len(),
        count,
        "two saves started from the same revision"
    );
    let mut revision = first["revision"].as_str().unwrap();
    for _ in 0..count {
        revision = &next[revision];
    }
    assert_eq!(
        folder.list()[0]["revision"],
        revision,
        "the last save is the one in the file"
    );
    assert_eq!(folder.files(), ["half-adder.json"]);
}

#[test]
fn two_writers_in_one_program_never_lose_a_save() {
    let folder = Folder::new();
    let first = folder.create("half-adder", &half_adder());
    let saves = thread::scope(|scope| {
        let writers = [(); 2].map(|()| scope.spawn(|| save_again_and_again(&folder.path)));
        writers
            .into_iter()
            .flat_map(|writer| writer.join().unwrap())
            .collect()
    });
    assert_no_save_was_lost(&folder, &first, saves);
}

#[test]
fn two_programs_never_lose_a_save() {
    if let Some(folder) = env::var_os(FOLDER_FOR_THE_OTHER_PROGRAM) {
        for (base, revision) in save_again_and_again(Path::new(&folder)) {
            println!("saved {base} {revision}");
        }
        return;
    }
    let folder = Folder::new();
    let first = folder.create("half-adder", &half_adder());
    let programs = [(); 2].map(|()| {
        Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "tests::two_programs_never_lose_a_save",
                "--nocapture",
            ])
            .env(FOLDER_FOR_THE_OTHER_PROGRAM, &folder.path)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap()
    });
    let mut saves = Vec::new();
    for program in programs {
        let output = String::from_utf8(program.wait_with_output().unwrap().stdout).unwrap();
        saves.extend(output.lines().filter_map(|line| {
            let (_, revisions) = line.split_once("saved ")?;
            let (base, revision) = revisions.split_once(' ')?;
            Some((base.to_owned(), revision.to_owned()))
        }));
    }
    assert_eq!(saves.len(), 2 * SAVES_PER_WRITER);
    assert_no_save_was_lost(&folder, &first, saves);
}

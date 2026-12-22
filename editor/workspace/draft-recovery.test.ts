import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthoringCircuit } from "../../engine/types";
import type { Draft } from "../model/circuit-edits";
import type { DefinitionContext } from "../model/editor-model";
import { clearStoredDraft, readStoredDrafts, rememberOpenDraft, storeDraft, type RecoveredDraft } from "./draft-recovery";

let storage: Map<string, string>;
let full: boolean;

beforeEach(() => {
  storage = new Map();
  full = false;
  vi.stubGlobal("sessionStorage", {
    get length() { return storage.size; },
    key: (index: number) => Array.from(storage.keys())[index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error("The quota has been exceeded.");
      storage.set(key, value);
    },
    removeItem: (key: string) => { storage.delete(key); },
  });
});
afterEach(() => vi.unstubAllGlobals());

const cpu = { id: "cpu", name: "CPU", revision: "a", workspaceId: "workspace" };
const program = { id: "program", name: "CPU Program", revision: "b", workspaceId: "workspace" };

function contents(id: string, definitions: DefinitionContext["definitions"] = {}): { draft: Draft } & DefinitionContext {
  return {
    draft: { netlist: { components: [{ id, type: "INPUT", initial: 0 }], wires: [] }, positions: new Map([[id, { x: 120, y: 160 }]]) },
    definitions,
  };
}
const partsOf = ({ draft }: RecoveredDraft) => draft.netlist.components.map(({ id }) => id);
const parts = () => readStoredDrafts().flatMap(partsOf).sort();
const bases = () => readStoredDrafts().map(({ base }) => base);

const oldEntry = (base: object, id: string) => JSON.stringify({
  base, netlist: contents(id).draft.netlist, positions: { [id]: { x: 120, y: 160 } },
});
const oldConflictKey = (base: { workspaceId?: string; id: string; revision: string }) =>
  "logic-sim-conflicting-draft-v2:" + JSON.stringify([base.workspaceId, base.id, base.revision]);

describe("storing drafts", () => {
  test("a saved circuit's draft comes back whole, with the revision and workspace it started from", () => {
    const netlist: AuthoringCircuit = {
      components: [{ id: "A", type: "INPUT", initial: 1 }, { id: "Q", type: "OUTPUT" }],
      wires: [{ from: { component: "A", pin: "out" }, to: { component: "Q", pin: "in" } }],
    };
    const positions = new Map([["A", { x: 48, y: 96 }], ["Q", { x: 244, y: 97.5 }]]);
    const definitions = { child: { name: "Child", revision: "r", netlist: { components: [], wires: [] } } };
    expect(storeDraft({ base: cpu, workspaceId: "workspace" }, { draft: { netlist, positions }, definitions })).toBe(true);

    const [recovered, ...others] = readStoredDrafts();
    expect(others).toEqual([]);
    expect(recovered).toMatchObject({ base: cpu, conflict: false, example: false });
    expect(recovered!.draft).toEqual({ netlist, positions });
    expect(recovered!.context).toEqual({ definitions, rootId: "cpu" });
  });

  test("an untitled draft keeps its typed name, its workspace and whether it is the example", () => {
    storeDraft({ name: "My adder", example: true, workspaceId: "workspace" }, contents("A"));
    const [recovered] = readStoredDrafts();
    expect(recovered).toMatchObject({ conflict: false, name: "My adder", example: true, workspaceId: "workspace" });
    expect(recovered!.base).toBeUndefined();
    expect(recovered!.context.rootId).toBeUndefined();

    storeDraft({}, contents("B"));
    const drafts = readStoredDrafts();
    expect(drafts, "there is one untitled draft").toHaveLength(1);
    expect(drafts[0]).toMatchObject({ name: "", example: false });
    expect(drafts[0]!.workspaceId).toBeUndefined();
    expect(partsOf(drafts[0]!)).toEqual(["B"]);
  });

  test("storing a draft again replaces it, and becoming a conflict does not leave a second copy", () => {
    storeDraft({ base: cpu }, contents("First"));
    storeDraft({ base: cpu }, contents("Second"));
    expect(parts()).toEqual(["Second"]);
    storeDraft({ base: cpu, conflict: true }, contents("Third"));
    const drafts = readStoredDrafts();
    expect(drafts.map(({ base, conflict }) => ({ base, conflict }))).toEqual([{ base: cpu, conflict: true }]);
    expect(parts()).toEqual(["Third"]);
  });
});

describe("clearing drafts", () => {
  test("clearing one draft leaves other base revisions, workspaces and the untitled draft available", () => {
    const otherRevision = { ...program, revision: "c" };
    const otherWorkspace = { ...program, workspaceId: "copy" };
    for (const base of [cpu, program, otherRevision, otherWorkspace]) {
      expect(storeDraft({ base, conflict: true }, contents("A"))).toBe(true);
    }
    expect(storeDraft({ name: "Untitled one" }, contents("A"))).toBe(true);
    clearStoredDraft(program);
    expect(bases()).toHaveLength(4);
    expect(bases()).toEqual(expect.arrayContaining([cpu, otherRevision, otherWorkspace, undefined]));
  });

  test("clearing the untitled draft leaves the saved circuits' drafts", () => {
    storeDraft({}, contents("Untitled"));
    storeDraft({ base: cpu }, contents("Cpu"));
    clearStoredDraft();
    expect(parts()).toEqual(["Cpu"]);
    clearStoredDraft();
    expect(parts(), "clearing what is not there changes nothing").toEqual(["Cpu"]);
  });
});

describe("the open draft", () => {
  beforeEach(() => {
    storeDraft({ base: cpu }, contents("Cpu"));
    storeDraft({}, contents("Untitled"));
    storeDraft({ base: program }, contents("Program"));
  });
  const opened = () => readStoredDrafts().map((recovered) => [...partsOf(recovered), recovered.open]);

  test("comes first, whichever it is", () => {
    for (const [base, id] of [[program, "Program"], [cpu, "Cpu"], [undefined, "Untitled"]] as const) {
      rememberOpenDraft(base);
      const drafts = opened();
      expect(drafts).toHaveLength(3);
      expect(drafts[0]).toEqual([id, true]);
      expect(drafts.filter(([, open]) => open)).toHaveLength(1);
    }
  });

  test("can be none of the stored drafts", () => {
    rememberOpenDraft(program);
    rememberOpenDraft(null);
    expect(opened().map(([, open]) => open)).toEqual([false, false, false]);
  });

  test("being cleared leaves the others, none of them open", () => {
    rememberOpenDraft(program);
    clearStoredDraft(program);
    expect(opened().sort()).toEqual([["Cpu", false], ["Untitled", false]]);
  });
});

describe("conflicts stored by older editors", () => {
  test("come back as conflicts beside ordinary drafts", () => {
    const unverified = { id: "old", name: "Old", revision: "z" };
    storage.set("logic-sim-conflicting-draft-v1", oldEntry(unverified, "Unverified"));
    storage.set(oldConflictKey(program), oldEntry(program, "Conflict"));
    storeDraft({ base: cpu }, contents("Cpu"));
    storeDraft({}, contents("Untitled"));

    const drafts = new Map(readStoredDrafts().map((recovered) => [partsOf(recovered)[0], recovered]));
    expect([...drafts.keys()].sort()).toEqual(["Conflict", "Cpu", "Untitled", "Unverified"]);
    expect(drafts.get("Conflict")).toMatchObject({ base: program, conflict: true, context: { definitions: {}, rootId: "program" } });
    expect(drafts.get("Unverified")).toMatchObject({ base: unverified, conflict: true });
    expect(drafts.get("Unverified")!.context.rootId, "an unverified workspace gives no circuit to resolve against").toBeUndefined();
    expect(drafts.get("Cpu")!.conflict).toBe(false);
    expect(drafts.get("Untitled")!.conflict).toBe(false);

    clearStoredDraft(unverified);
    clearStoredDraft(program);
    expect(parts()).toEqual(["Cpu", "Untitled"]);
  });
});

test("the draft an older editor had open comes back open", () => {
  storage.set(oldConflictKey(program), oldEntry(program, "Conflict"));
  storage.set("logic-sim-conflicting-draft-v2:untitled", JSON.stringify({ ...JSON.parse(oldEntry(cpu, "Untitled")), base: undefined }));
  storage.set("logic-sim-open-draft", "logic-sim-conflicting-draft-v2:untitled");
  expect(readStoredDrafts().map((recovered) => [...partsOf(recovered), recovered.open])).toEqual([["Untitled", true], ["Conflict", false]]);
});

test("an older conflict stored again comes back once, with its latest contents, and is cleared for good", () => {
  const unverified = { id: "old", name: "Old", revision: "z" };
  storage.set("logic-sim-conflicting-draft-v1", oldEntry(unverified, "Before"));
  expect(storeDraft({ base: unverified, conflict: true }, contents("After"))).toBe(true);
  expect(parts()).toEqual(["After"]);
  rememberOpenDraft(unverified);
  expect(readStoredDrafts()).toMatchObject([{ base: unverified, conflict: true, open: true }]);
  clearStoredDraft(unverified);
  expect(parts()).toEqual([]);
});

describe("when storage fails", () => {
  test("a damaged open draft leaves the others, none of them open", () => {
    storeDraft({ base: cpu }, contents("Cpu"));
    storeDraft({}, contents("Untitled"));
    rememberOpenDraft(cpu);
    const [stored] = [...storage].find(([, value]) => value.includes('"Cpu"') && value.includes("netlist"))!;
    storage.set(stored, "{");
    expect(readStoredDrafts().map((recovered) => [...partsOf(recovered), recovered.open])).toEqual([["Untitled", false]]);
  });

  test("a damaged entry is left out and the others come back", () => {
    storeDraft({ base: cpu }, contents("Cpu"));
    storeDraft({}, contents("Untitled"));
    const [stored] = [...storage].find(([, value]) => value.includes('"Cpu"'))!;
    for (const damaged of ["{", "", "null", "42", "[]", "{}", '{"base":null}',
      JSON.stringify({ base: cpu, netlist: { components: "none", wires: [] }, positions: {} }),
      JSON.stringify({ base: cpu, netlist: { components: [null], wires: [] }, positions: {} }),
      JSON.stringify({ base: cpu, netlist: { components: [{ id: "Cpu", type: "INPUT" }], wires: [] }, positions: {} })]) {
      storage.set(stored, damaged);
      expect(parts(), `with ${damaged || "an empty entry"}`).toEqual(["Untitled"]);
    }
  });

  test("a full tab says the draft was not stored and keeps what was", () => {
    storeDraft({}, contents("Untitled"));
    full = true;
    expect(storeDraft({ base: cpu }, contents("Cpu"))).toBe(false);
    expect(() => rememberOpenDraft(cpu)).not.toThrow();
    expect(parts()).toEqual(["Untitled"]);
    full = false;
    expect(storeDraft({ base: cpu }, contents("Cpu")), "storing works again once there is room").toBe(true);
    expect(parts()).toEqual(["Cpu", "Untitled"]);
  });

  test("disabled storage never throws", () => {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("disabled"); } });
    expect(readStoredDrafts()).toEqual([]);
    expect(storeDraft({ base: cpu }, contents("Cpu"))).toBe(false);
    expect(() => { clearStoredDraft(cpu); clearStoredDraft(); rememberOpenDraft(cpu); rememberOpenDraft(null); }).not.toThrow();
  });
});

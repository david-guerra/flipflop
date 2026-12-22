import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdtemp, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { usesBusFormat, type AuthoringCircuit, type Circuit, type ResolvedCircuit } from "../../engine/types";
import type { CircuitDefinition, LeftOutFile, ResolvedSavedCircuit, SavedCircuit, SavedCircuitEntry } from "./companion-protocol";

export const MAX_CIRCUIT_BYTES = 256 * 1024;
const uuid = z.uuid();
const endpointShape = z.object({ component: z.string(), pin: z.string() });
const netlistShape = z.object({
  components: z.array(z.union([
    z.object({ id: z.string(), type: z.literal("SUBCIRCUIT"), circuitId: z.string() }),
    z.object({ id: z.string(), type: z.string().refine((type) => type !== "SUBCIRCUIT") }),
  ])),
  wires: z.array(z.object({ from: endpointShape, to: endpointShape })),
});
// Keep the original netlist for Rust's strict parsing and validation. This check is for safe indexing.
const hasNetlistShape = (value: unknown) => netlistShape.safeParse(value).success;
const circuitContents = z.object({
  netlist: z.custom<AuthoringCircuit>(hasNetlistShape),
  positions: z.record(z.string(), z.strictObject({ x: z.number().nonnegative(), y: z.number().nonnegative() })),
});
const savedContents = circuitContents.extend({ id: uuid, revision: uuid });
const savedCircuit = z.discriminatedUnion("version", [
  savedContents.extend({
    version: z.literal(1),
    netlist: z.custom<Circuit>((value) => {
      const parsed = netlistShape.safeParse(value);
      return parsed.success && parsed.data.components.every(({ type }) => type !== "SUBCIRCUIT");
    }),
  }),
  savedContents.extend({ version: z.literal(2), netlist: z.custom<AuthoringCircuit>((value) =>
    hasNetlistShape(value) && !usesBusFormat(value as AuthoringCircuit)) }),
  savedContents.extend({ version: z.literal(3) }),
]);
const NAME_RULE = "Use 1–80 letters, numbers, spaces, hyphens or underscores for the name. Start with a letter or number.";
const newerFormat = z.object({ version: z.number().gt(3) });
const newCircuit = circuitContents.extend({
  name: z.string().trim().normalize("NFC").max(80, NAME_RULE).regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*$/u, NAME_RULE),
});
const circuitUpdate = circuitContents.extend({ baseRevision: uuid });
const definitionRequest = z.strictObject({ circuitIds: z.array(z.string()), rootId: uuid.optional() });

export class WorkspaceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function isFileError(error: unknown, ...codes: string[]) {
  return error instanceof Error && "code" in error && codes.some((code) => code === error.code);
}

type IndexedCircuit = SavedCircuitEntry & { filename: string; invalidFlat?: boolean };
type WorkspaceIndex = Map<string, IndexedCircuit>;

const DAMAGED = "Damaged, or not a saved circuit.";

function referencedIds(netlist: AuthoringCircuit) {
  return netlist.components.flatMap((part) => part.type === "SUBCIRCUIT" ? [part.circuitId] : []);
}

function idsWithDependents(circuits: WorkspaceIndex, roots: string[]) {
  const parentsByChild = new Map<string, Set<string>>();
  for (const { circuit } of circuits.values()) {
    for (const childId of referencedIds(circuit.netlist)) {
      let parents = parentsByChild.get(childId);
      if (!parents) {
        parents = new Set();
        parentsByChild.set(childId, parents);
      }
      parents.add(circuit.id);
    }
  }
  const affected = new Set(roots);
  for (const id of affected) {
    for (const parent of parentsByChild.get(id) ?? []) affected.add(parent);
  }
  return affected;
}

function resolveDefinitions(circuitIds: string[], circuits: WorkspaceIndex, rootId?: string) {
  const definitions = new Map<string, CircuitDefinition>();
  const pending = new Set(circuitIds);
  for (const id of pending) {
    if (id === rootId) continue;
    const saved = circuits.get(id);
    if (!saved) continue; // The compiler reports a missing reference with its placement path.
    const { name, circuit: { revision, netlist } } = saved;
    definitions.set(id, { name, revision, netlist });
    for (const childId of referencedIds(netlist)) pending.add(childId);
  }
  return Object.fromEntries(definitions);
}

function hasStatefulParts(netlist: AuthoringCircuit) {
  return netlist.components.some(({ type }) => type === "CLOCK" || type === "DFF");
}

export function openWorkspace(directory: string, checkDirectory: () => Promise<void>, validators: {
  flat: (netlist: AuthoringCircuit) => void;
  resolved: (hierarchy: ResolvedCircuit) => void;
  inspect: (hierarchy: ResolvedCircuit) => string[];
}) {
  let pendingSave = Promise.resolve();

  function validatePositions({ netlist, positions }: z.infer<typeof circuitContents>) {
    if (Object.keys(positions).length !== netlist.components.length
      || netlist.components.some(({ id }) => !Object.hasOwn(positions, id))) {
      throw new WorkspaceError(400, "Provide one position for every component ID.");
    }
  }

  function circuitProblems(circuit: SavedCircuit, circuits: WorkspaceIndex, inspect = false): string[] {
    try {
      if (circuit.version === 1) validators.flat(circuit.netlist);
      else {
        const definitions = Object.entries(resolveDefinitions(referencedIds(circuit.netlist), circuits, circuit.id));
        const hierarchy = { root: circuit.netlist, rootId: circuit.id,
          definitions: Object.fromEntries(definitions.map(([id, definition]) => [id, definition.netlist])) };
        if (inspect) return validators.inspect(hierarchy);
        validators.resolved(hierarchy);
      }
      return [];
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)];
    }
  }

  function validateDependents(circuits: WorkspaceIndex, committed: WorkspaceIndex, changedId: string) {
    const dependents = idsWithDependents(circuits, [changedId]);
    dependents.delete(changedId);
    for (const id of dependents) {
      const { name, circuit } = circuits.get(id)!;
      const [problem] = circuitProblems(circuit, committed);
      if (problem === undefined) continue;
      if (circuitProblems(circuit, circuits).length === 0) {
        throw new WorkspaceError(400, `Saved circuit ${name}: ${problem}`);
      }
      const before = new Set(circuitProblems(circuit, circuits, true));
      const newProblem = circuitProblems(circuit, committed, true).find((issue) => !before.has(issue));
      if (newProblem !== undefined) throw new WorkspaceError(400, `Saved circuit ${name}: ${newProblem}`);
    }
  }

  /** The circuit in a file, or why the file is left out. Nothing if the file is gone or is not a regular file. */
  async function readCircuit(path: string): Promise<SavedCircuit | string | undefined> {
    let text: string;
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile()) return;
        if (stat.size > MAX_CIRCUIT_BYTES) return `Too large. A circuit file can be up to ${MAX_CIRCUIT_BYTES / 1024} KiB.`;
        text = await file.readFile("utf8");
      } finally {
        await file.close();
      }
    } catch (error) {
      return isFileError(error, "ENOENT", "ELOOP") ? undefined : "Can’t be opened. Check the file’s permissions.";
    }
    try {
      const contents: unknown = JSON.parse(text);
      if (newerFormat.safeParse(contents).success) return "Made by a newer version. Update the companion to use it.";
      const circuit = savedCircuit.parse(contents);
      validatePositions(circuit);
      return circuit;
    } catch {
      return DAMAGED;
    }
  }

  /** Index the usable circuits by ID, and collect the files left out. One bad file never affects the others. */
  async function scan() {
    await checkDirectory();
    const circuits: WorkspaceIndex = new Map();
    const leftOut: (LeftOutFile & { id?: string })[] = [];
    const usable = new Map<string, IndexedCircuit[]>();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.json$/i.test(entry.name)) continue;
      const circuit = await readCircuit(join(directory, entry.name));
      if (circuit === undefined) continue;
      if (typeof circuit === "string") {
        leftOut.push({ file: entry.name, reason: circuit });
        continue;
      }
      const { id } = circuit;
      const saved = { filename: entry.name, name: entry.name.replace(/\.json$/i, ""), circuit };
      if (circuit.version === 1 && circuitProblems(circuit, circuits).length > 0) {
        leftOut.push({ file: entry.name, reason: DAMAGED, id });
        // Retain a readable invalid definition for hierarchy diagnostics. A valid file takes precedence below.
        if (!circuits.has(id)) circuits.set(id, { ...saved, invalidFlat: true });
      } else {
        usable.set(id, [...usable.get(id) ?? [], saved]);
      }
    }
    for (const [id, files] of usable) {
      if (files.length === 1) {
        circuits.set(id, files[0]);
        continue;
      }
      // Nothing says which of these files the author means, so none of them is used.
      circuits.delete(id);
      const names = files.map(({ filename }) => filename).sort();
      for (const file of names) {
        const others = names.filter((name) => name !== file).join(", ");
        leftOut.push({ file, reason: `The same circuit as ${others}. Keep only one of them in this folder.`, id });
      }
    }
    return { circuits, leftOut };
  }

  /** The files whose circuit ID can't be read, which a circuit that was not found may be in. */
  function mayBeIn(leftOut: Awaited<ReturnType<typeof scan>>["leftOut"]) {
    const files = leftOut.filter(({ id }) => id === undefined).map(({ file }) => file).sort();
    return files.length === 0 ? "" : ` It may be in a file that can’t be used: ${files.join(", ")}.`;
  }

  /** A saved circuit, or an error that names the files it may be in. */
  function find({ circuits, leftOut }: Awaited<ReturnType<typeof scan>>, id: string, advice = "") {
    const saved = circuits.get(id);
    if (saved && !saved.invalidFlat) return saved;
    const skipped = leftOut.find((file) => file.id === id);
    throw new WorkspaceError(404, (skipped ? `${skipped.file} was left out. ${skipped.reason}`
      : `The saved circuit was not found.${mayBeIn(leftOut)}`) + advice);
  }

  async function replaceFile(filename: string, circuit: SavedCircuit, creating: boolean) {
    const target = join(directory, filename);
    // Stage in a subfolder on the same filesystem so readers never list a pending save.
    const staging = await mkdtemp(join(directory, ".logic-sim-"));
    const temporary = join(staging, "circuit.json");
    try {
      await writeFile(temporary, JSON.stringify(circuit) + "\n", { flag: "wx", mode: 0o600, flush: true });
      await checkDirectory();
      if (creating) await link(temporary, target);
      else await rename(temporary, target);
    } catch (error) {
      if (isFileError(error, "EEXIST")) throw new WorkspaceError(409, "That circuit name is already in use.");
      throw error;
    } finally {
      await rm(staging, { recursive: true, force: true }).catch((error: unknown) => console.error(error));
    }
  }

  /** Keep validation, the revision check and publication in one turn of the save queue. */
  async function commit(body: unknown, id?: string) {
    const index = await scan();
    const { circuits, leftOut } = index;
    let filename: string;
    let name: string;
    let contents: z.infer<typeof circuitContents>;
    if (id === undefined) {
      ({ name, ...contents } = newCircuit.parse(body));
      filename = `${name}.json`;
    } else {
      const { baseRevision, ...proposed } = circuitUpdate.parse(body);
      const current = find(index, id, " Save a copy to keep your changes.");
      if (current.circuit.revision !== baseRevision) {
        return { conflict: current.circuit.revision };
      }
      ({ filename, name } = current);
      contents = proposed;
    }

    validatePositions(contents);
    const identity = { id: id ?? randomUUID(), revision: randomUUID() };
    const circuit: SavedCircuit = usesBusFormat(contents.netlist)
      ? { version: 3, ...identity, ...contents }
      : contents.netlist.components.some(({ type }) => type === "SUBCIRCUIT")
        ? { version: 2, ...identity, ...contents }
        : { version: 1, ...identity, positions: contents.positions, netlist: contents.netlist as Circuit };
    const [problem] = circuitProblems(circuit, circuits);
    if (problem !== undefined) {
      // The compiler only knows a placement's circuit ID. The author needs the file's name, or the placement's.
      const skipped = leftOut.find((file) => file.id !== undefined && problem.includes(file.id));
      const missing = /missing saved circuit "[^"]*" for (.*)/.exec(problem);
      throw new WorkspaceError(400, skipped ? `This circuit uses ${skipped.file}, which was left out. ${skipped.reason}`
        : missing ? `The saved circuit for ${missing[1]} was not found.${mayBeIn(leftOut)}` : problem);
    }
    if (circuits.has(circuit.id)) {
      const committed = new Map(circuits).set(circuit.id, { filename, name, circuit });
      validateDependents(circuits, committed, circuit.id);
    }
    await replaceFile(filename, circuit, id === undefined);
    return { saved: { name, circuit } };
  }

  async function summaries(rootId?: string, combinationalOnly = false) {
    const { circuits } = await scan();
    const excluded = combinationalOnly ? idsWithDependents(circuits, [
      ...(rootId === undefined ? [] : [rootId]),
      ...[...circuits.values()].filter(({ circuit }) => hasStatefulParts(circuit.netlist)).map(({ circuit }) => circuit.id),
    ]) : new Set<string>();
    return [...circuits.values()]
      .filter(({ circuit, invalidFlat }) => !invalidFlat && !excluded.has(circuit.id))
      .map(({ name, circuit: { id, revision } }) => ({ name, id, revision }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  return {
    list: () => summaries(),
    async listLeftOut(): Promise<LeftOutFile[]> {
      const { leftOut } = await scan();
      return leftOut.map(({ file, reason }) => ({ file, reason })).sort((a, b) => a.file.localeCompare(b.file));
    },
    listSubcircuits: (rootId?: string) => summaries(rootId, true),
    async read(id: string) {
      const { name, circuit } = find(await scan(), id);
      return { name, circuit };
    },
    async readResolved(id: string): Promise<ResolvedSavedCircuit> {
      const index = await scan();
      const { circuits } = index;
      const { name, circuit } = find(index, id);
      const placements = [...circuits.values()].flatMap(({ name: parentName, circuit: parent }) => {
        const count = parent.netlist.components.filter((part) => part.type === "SUBCIRCUIT" && part.circuitId === id).length;
        return count ? [{ parentId: parent.id, parentName, count }] : [];
      }).sort((a, b) => a.parentName.localeCompare(b.parentName) || a.parentId.localeCompare(b.parentId));
      return { name, circuit, definitions: resolveDefinitions(referencedIds(circuit.netlist), circuits, id), placements };
    },
    async resolveSubcircuits(body: unknown) {
      const { circuitIds, rootId } = definitionRequest.parse(body);
      return resolveDefinitions(circuitIds, (await scan()).circuits, rootId);
    },
    save(body: unknown, id?: string) {
      const saved = pendingSave.then(() => commit(body, id));
      pendingSave = saved.then(() => undefined, () => undefined);
      return saved;
    },
  };
}

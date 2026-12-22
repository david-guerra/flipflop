import { z } from "zod";
import { usesBusFormat, type AuthoringCircuit, type Circuit } from "../engine/types";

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
export const circuitContents = z.object({
  netlist: z.custom<AuthoringCircuit>(hasNetlistShape),
  positions: z.record(z.string(), z.strictObject({ x: z.number().nonnegative(), y: z.number().nonnegative() })),
});
const savedContents = circuitContents.extend({ id: uuid, revision: uuid });
export const savedCircuit = z.discriminatedUnion("version", [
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
export const newerFormat = z.object({ version: z.number().gt(3) });
export const newCircuit = circuitContents.extend({
  name: z.string().trim().normalize("NFC").max(80, NAME_RULE).regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*$/u, NAME_RULE),
});

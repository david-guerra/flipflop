export type Signal = 0 | 1 | "X";
export type Signals = Record<string, Signal>;
export type CircuitValue = Signal | string;
export type CircuitValues = Record<string, CircuitValue>;
export type Kind = "INPUT" | "OUTPUT" | "AND" | "OR" | "NOT" | "XOR" | "NAND" | "NOR" | "DFF" | "CLOCK";

export interface Component {
  id: string;
  type: Kind;
  initial?: Signal;
}

export interface Wire {
  from: { component: string; pin: "out" | "q" };
  to: { component: string; pin: "a" | "b" | "in" | "d" | "clk" };
}

export interface Circuit {
  components: Component[];
  wires: Wire[];
}

export interface CircuitPinRef {
  component: string;
  pin: string;
}

export interface AuthoringWire {
  from: CircuitPinRef;
  to: CircuitPinRef;
}

export interface SubcircuitPlacement {
  id: string;
  type: "SUBCIRCUIT";
  circuitId: string;
}

export type BusComponent =
  | { id: string; type: "INPUT"; width: number; initial?: string }
  | { id: string; type: "OUTPUT" | "SPLIT" | "JOIN"; width: number };

export type AuthoringComponent = Component | SubcircuitPlacement | BusComponent | { id: string; type: "LOW" };

export function usesBusFormat({ components }: AuthoringCircuit): boolean {
  return components.some((part) => "width" in part || ["SPLIT", "JOIN", "LOW"].includes(part.type));
}

export interface AuthoringCircuit {
  components: AuthoringComponent[];
  wires: AuthoringWire[];
}

export interface ResolvedCircuit {
  root: AuthoringCircuit;
  rootId?: string;
  definitions: Record<string, AuthoringCircuit>;
}

export type Resolution = Pick<ResolvedCircuit, "definitions" | "rootId">;

export interface Snapshot<Value = Signal> {
  outputs: Record<string, Value>;
  pin_signals?: Record<string, Value>;
  stored?: Signals;
  signals: Record<string, Value>;
}

export type AuthoredSnapshot = Snapshot<CircuitValue>;

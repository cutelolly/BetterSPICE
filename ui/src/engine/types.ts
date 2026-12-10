// Shared types: the .bsc document (docs/ARCHITECTURE.md), diagnostics, frames and the LiveEngine contract.

export type Pt = [number, number];

export interface BscPart {
  id: string;
  type: string;
  variant?: string;
  /** Terminal grid points in the order given in docs/DEVICES.md. */
  pins: Pt[];
  /** Parameters in SI units. Unknown keys are kept. */
  p?: Record<string, any>;
  [k: string]: unknown;
}

export type BscWire = [number, number, number, number];

export interface BscLabel {
  name: string;
  at: Pt;
  /** show the net's voltage on the label (like a probe's value on the schematic) */
  value?: boolean;
  /** the side the flag points to, fixed by the first edit after opening: moving another label leaves it where it is */
  dir?: 'r' | 'l' | 'u' | 'd';
  /** the side was chosen by hand (Rotate): it stays when the label moves too */
  dirHand?: boolean;
  [k: string]: unknown;
}

export interface BscProbe {
  label: string;
  /** v: node voltage at `at`; vd: V(at) - V(ref); i: current into pin `pin` (default 0) of `part`; q: a physical
   *  quantity of `part`, its readout `q` (a motor's "rpm", a relay's "state", a thermistor's "T"; the engine's signal
   *  `@part[q]`, docs/ARCHITECTURE.md). */
  kind: 'v' | 'vd' | 'i' | 'q';
  at?: Pt;
  ref?: Pt;
  part?: string;
  /** i: the pin of a multi-pin part whose current is read (index in the part's pin order); 0 when left out */
  pin?: number;
  /** q: the readout key of `part` whose value the probe shows ("rpm", "angle", "T"; docs/DEVICES_EXT.md lists them) */
  q?: string;
  /** the user's own name, shown instead of `label` everywhere (engine/probeName.ts); absent = the automatic name */
  name?: string;
  /** the probe's trace colour, stored when it is made (engine/probeName.ts) */
  color?: string;
  [k: string]: unknown;
}

/** Power flag: same net name = same net, globally. style gnd (or net GND / 0) is ground. */
/** A power / ground flag. `rot`: quarter turns clockwise (0-3, absent = upright: bars and arrows up, grounds down); `mirror`
 *  flips it left-right before the turn. A part with a single pin carries the same two keys. */
export interface BscPower { net: string; at: Pt; style?: 'bar' | 'arrow' | 'gnd' | 'chassis' | string; rot?: number; mirror?: boolean; [k: string]: unknown }
/** Global label (joins across sheets). */
export interface BscGlobal { name: string; at: Pt; [k: string]: unknown }
/** Graphic decoration, no electrical meaning. Coordinates may be fractional. */
export interface BscGraphic {
  kind: 'text' | 'line' | 'rect' | 'circle' | 'arc' | 'polyline' | string;
  at: [number, number];
  to?: [number, number];
  pts?: [number, number][];
  text?: string;
  /** text height in grid units (default 0.6) / line width hint */
  size?: number;
  [k: string]: unknown;
}
/** Direction of a module pin: a label for how it is drawn, sorted and monitored, never physics (a pin marked out can
 *  carry current either way). No `dir` = both, drawn as before. */
export type PinDir = 'in' | 'out' | 'io';
export interface BscSheetPin { name: string; side: 'l' | 'r' | 't' | 'b'; offset: number; dir?: PinDir; [k: string]: unknown }
export interface BscSheet {
  id: string; name: string; file?: string; doc?: BscDoc;
  /** top-left corner (grid) */
  at: Pt;
  /** width, height (grid) */
  size: [number, number];
  pins: BscSheetPin[];
  [k: string]: unknown;
}
/** Port inside a child sheet: connects to the parent's sheet pin of the same name. */
export interface BscPort { name: string; at: Pt; [k: string]: unknown }

export interface BscSim {
  dt?: number;
  speed?: number;
  vRange?: number;
  simulate?: { stop?: number; maxStep?: number; [k: string]: unknown };
  [k: string]: unknown;
}

export interface BscDoc {
  bsc: 1;
  name: string;
  category?: string;
  description?: string;
  sim: BscSim;
  parts: BscPart[];
  wires: BscWire[];
  labels: BscLabel[];
  probes: BscProbe[];
  power?: BscPower[];
  globals?: BscGlobal[];
  graphics?: BscGraphic[];
  sheets?: BscSheet[];
  ports?: BscPort[];
  /** bus wire segments (no electrical meaning by geometry; members join by their net-label names) */
  buses?: BscWire[];
  /** bus entries: a short diagonal from a member wire end `at` to a point `to` on a bus */
  busEntries?: { at: Pt; to: Pt; [k: string]: unknown }[];
  [k: string]: unknown;
}

export type Severity = 'error' | 'warning';

export interface Diag {
  severity: Severity;
  code: string;
  message: string;
  fix: string;
  parts: string[];
  at: Pt[];
  time?: number | null;
  /** Which engine produced it ('js', 'wasm', 'editor'). */
  source?: string;
  /** The convergence doctor's suggested setup change (`{ method: 'gear', maxStep: 2e-7, gmin: 1e-9 }`): the "Fix convergence" button writes it into the simulate setup. */
  apply?: { method?: string; maxStep?: number; gmin?: number } | null;
}

export interface Frame {
  t: number;
  /** Node voltages, index = engine net id. */
  nodeV: ArrayLike<number>;
  /** Per part (doc.parts order), per pin: current INTO the part. */
  pinI: ArrayLike<number>[];
  /** "x,y" grid point -> engine net id. */
  netOfPoint: Map<string, number>;
  /** Optional per-part extra readouts (e.g. regulator target voltage). */
  extra?: Record<string, Record<string, number>>;
}

export interface AdvanceReport {
  steps: number;
  /** Simulated seconds actually advanced. */
  simTime: number;
  wallMs: number;
  /** New diagnostics raised while advancing (E_NEWTON, E_TIMESTEP, ...). */
  diags: Diag[];
  /** True when the engine stopped because of an error and cannot continue until edited. */
  halted?: boolean;
}

export interface LiveEngine {
  readonly name: string;
  /** Parse + netlist + validate + initial state. Returns diagnostics (errors mean it cannot run). */
  load(doc: BscDoc): Diag[];
  /** Advance until simSec simulated or maxMs wall time, whichever first. */
  advance(simSec: number, maxMs: number): AdvanceReport;
  frame(): Frame;
  /** Live parameter change without restart. Returns a Diag on invalid key/value. */
  setParam(id: string, key: string, value: unknown): Diag | null;
  /** A slider dragged while running: the number moves to `value` linearly over the simulated time since the drag's
   *  previous value (firstSpan s for the first, at most maxSpan s) instead of jumping. Engines without it set it outright. */
  rampParam?(id: string, key: string, value: number, firstSpan: number, maxSpan: number): Diag | null;
  /** Text typed into the Console for a part that takes it (a USB-UART bridge sends it on TXD). */
  sendText?(id: string, text: string): Diag | null;
  /** Topology edit: rebuild, keep state where nets / parts survive. */
  edit(doc: BscDoc): Diag[];
  /** Current timestep in seconds. */
  dt(): number;
  /** Change the live max step (s) without a reload; load / edit restore the circuit's own sim.dt. */
  setDt?(dt: number): void;
  /** True when the loaded circuit can be advanced. */
  runnable(): boolean;
  dispose?(): void;
  /** Device digital output channels (logic analyzer); index = channel id. Stable until load/edit. */
  digitalChannels?(): { name: string; width: number; part: string }[];
  /** Digital edges since the last call (first call: initial values). value NaN = X/Z. */
  takeDigital?(): { t: ArrayLike<number>; ch: ArrayLike<number>; value: ArrayLike<number> };
  /** Console lines from ctrl log() / print since the last call (drains). */
  takeLogs?(): { t: number; part: string; text: string }[];
}

export const pkey = (x: number, y: number) => x + ',' + y;
export const ptKey = (point: Pt) => point[0] + ',' + point[1];

/** Grid point of a sheet pin. */
export function sheetPinAt(sheet: BscSheet, sheetPin: BscSheetPin): Pt {
  const [x, y] = sheet.at, [width, height] = sheet.size;
  switch (sheetPin.side) {
    case 'r': return [x + width, y + sheetPin.offset];
    case 't': return [x + sheetPin.offset, y];
    case 'b': return [x + sheetPin.offset, y + height];
    default: return [x, y + sheetPin.offset];
  }
}
export const isGroundPower = (powerFlag: BscPower) => powerFlag.style === 'gnd' || /^(gnd|0)$/i.test(powerFlag.net);
/** Isolated ground domain of a gnd part (its `net` parameter, e.g. "ISO1"); '' for the main ground (no name, GND or 0).
 *  Rule 3a of SYMBOLS.md; bs-engine circuit.rs gnd_domain agrees. */
export const gndDomain = (parameters?: Record<string, any>) => { const domainName = String(parameters?.net ?? '').trim(); return !domainName || domainName === '0' || /^gnd$/i.test(domainName) ? '' : domainName; };
/** The kind of a `reg` block as both engines read it (bs-engine devices/ics.rs reg_kind): its `kind` parameter, else its
 *  variant (a block placed or imported as variant buck with no `kind` is a buck, D07), else ldo. */
export const regKind = (part: { variant?: string; p?: Record<string, any> }) => {
  const kind = typeof part.p?.kind === 'string' ? part.p.kind.trim() : '';
  return kind || part.variant || 'ldo';
};

const BUS_RE = /^(.*?)\[(\d+)(?:\.\.|:)(\d+)\]$/;
/** Widest bus whose members are listed (a typed `D[0..1000000]` must not freeze the editor); bs-engine hier.rs agrees. */
export const MAX_BUS_WIDTH = 1024;

/** Vector (bus) label name like D[0..7] or D[7:0] -> member names (D0..D7), else null (also for a bus wider than MAX_BUS_WIDTH). */
export function busMembers(name: string): string[] | null {
  const busMatch = BUS_RE.exec(name.trim());
  if (!busMatch) return null;
  const firstIndex = +busMatch[2], lastIndex = +busMatch[3], members: string[] = [];
  if (Math.abs(firstIndex - lastIndex) >= MAX_BUS_WIDTH) return null;
  for (let memberIndex = Math.min(firstIndex, lastIndex); memberIndex <= Math.max(firstIndex, lastIndex); memberIndex++) members.push(busMatch[1] + memberIndex);
  return members;
}
/** A vector label names a bus, never a net, whatever its width. */
export const isBusName = (name: string) => BUS_RE.test(name.trim());

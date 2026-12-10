// subckt: the generic subcircuit / IC box, crates/bs-engine/src/devices/subckt.rs line for line, as the WASM live engine runs
// it (devices/mod.rs build_plain "subckt"):
// - with a behavioural equivalent (p.equiv {type, variant?, p, pins?}, or {type: "multi", units: [...]} for a package of
//   several parts; attached from the catalog's model-equiv records, or written by a person), the engine part(s) of that
//   type run in its place (Equiv), each on the subckt pins its pin map names, the pin currents summed onto the subckt pins;
// - with a vendor model whose pin names fit a family the engine knows (half-bridge, high-side and low-side gate drivers,
//   phototransistor optocouplers, triacs, SCRs, fixed three-terminal regulators), that family's part with its default
//   parameters (auto_equiv);
// - else the pins are open (OpenPins): 1 GOhm from every pin to the box's GND pin (else to circuit ground), the GND pin
//   1 GOhm to circuit ground, plus the branches of a generic N-port equivalent (equiv type "nport": g<a>_<b> siemens).
// The load-time notices are subckt.rs diags (W_LIVE_GENERIC, W_NO_MODEL, E_MODEL accurate-only), the DC groups checks.rs
// dc_info (the inner parts' groups through the pin maps).
import type { BscPart } from '../../types';
import { Dev, DEVICES as CORE, dcGroups as coreDcGroups, stG, nv, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { J2_DEVICES, J2_OVERRIDE, j2DcGroups } from '../j2';
import { J1_DEVICES, j1DcGroups } from '../j1';
import { J4_DEVICES, j4DcGroups } from '../j4';
import { J6_DEVICES, J6_OVERRIDE, j6DcGroups } from './index';

type Json = Record<string, any>;
/** the engine part type of the JS engine, looked up as JsEngine does */
const ctorOf = (type: string): DevCtor | undefined => J2_OVERRIDE[type] ?? J6_OVERRIDE[type] ?? CORE[type] ?? J2_DEVICES[type] ?? J1_DEVICES[type] ?? J4_DEVICES[type] ?? J6_DEVICES[type];
const groupsOf = (part: BscPart): number[][] => j2DcGroups(part) ?? j1DcGroups(part) ?? j4DcGroups(part) ?? j6DcGroups(part) ?? coreDcGroups(part);

/** subckt.rs NPORT, MULTI: the equiv types of a generic N-port loading model and of a package of several parts */
const NPORT = 'nport';
const MULTI = 'multi';
/** Leak of an open pin (1 GOhm) */
const OPEN_PIN_G = 1e-9;

const str = (part: BscPart, key: string): string | undefined => (typeof part.p?.[key] === 'string' ? part.p[key] : undefined);
/** circuit.rs Part::has: set, not null, not an empty or blank text */
const has = (part: BscPart, key: string) => { const value = part.p?.[key]; return value !== undefined && value !== null && (typeof value !== 'string' || value.trim() !== ''); };
const up = (text: string) => text.replace(/[a-z]/g, ch => ch.toUpperCase());
const isDigit = (ch: string | undefined) => ch !== undefined && ch >= '0' && ch <= '9';
const isAlpha = (ch: string | undefined) => ch !== undefined && ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'));

/** Pin-name aliases of each role a family maps (subckt.rs GD_ALIASES) */
const GD_ALIASES: [string, string[]][] = [
  ['HIN', ['HIN', 'HI', 'INH', 'IN_H', 'HIN+', 'PWMH']],
  ['LIN', ['LIN', 'LI', 'INL', 'IN_L', 'LIN+', 'PWML']],
  ['IN', ['IN', 'IN+', 'INA', 'INPUT', 'PWM']],
  ['VDD', ['VDD', 'VCC', 'VDDA']],
  ['GND', ['GND', 'VSS', 'COM', 'PGND', 'AGND', '0']],
  ['HO', ['HO', 'HG', 'HDRV', 'DH', 'GH', 'UG', 'TG']],
  ['HS', ['HS', 'VS', 'SW', 'PH', 'LX']],
  ['LO', ['LO', 'LG', 'LDRV', 'DL', 'GL', 'BG']],
  ['VB', ['VB', 'HB', 'BST', 'BOOT', 'BOOST', 'CB']],
  ['OUT', ['OUT', 'OUTA', 'OUTPUT', 'DRV', 'GATE']],
  ['ANODE', ['A', 'ANODE', 'AN', 'LED+', 'LEDA']],
  ['CATHODE', ['K', 'CATHODE', 'KATHODE', 'LED-', 'LEDK']],
  ['TGATE', ['G', 'GATE', 'GT']],
  ['MT1', ['MT1', 'A1', 'T1', 'MT_1']],
  ['MT2', ['MT2', 'A2', 'T2', 'MT_2']],
  ['COLL', ['C', 'COL', 'COLL', 'COLLECTOR']],
  ['EMIT', ['E', 'EMIT', 'EMTR', 'EMITTER']],
  ['BASE', ['B', 'BASE']],
  ['RIN', ['IN', 'VIN', 'VI', 'INPUT', 'VDD']],
  ['ROUT', ['OUT', 'VOUT', 'VO', 'OUTPUT']],
  ['RGND', ['GND', 'COM', 'VSS', '0']],
];
/** The families auto_equiv knows, tried in order: engine type, variant, the roles in the part's pin order, the note */
const FAMILIES: [string, string, string[], string][] = [
  ['gatedrv', 'half_bridge', ['HIN', 'LIN', 'VDD', 'GND', 'HO', 'HS', 'LO', 'VB'], 'half-bridge gate driver'],
  ['gatedrv', 'high_boot', ['IN', 'VDD', 'GND', 'HO', 'HS', 'VB'], 'high-side gate driver'],
  ['gatedrv', 'low', ['IN', 'VDD', 'GND', 'OUT'], 'low-side gate driver'],
  ['opto', 'transistor_b', ['ANODE', 'CATHODE', 'COLL', 'EMIT', 'BASE'], 'phototransistor optocoupler'],
  ['opto', 'transistor', ['ANODE', 'CATHODE', 'COLL', 'EMIT'], 'phototransistor optocoupler'],
  ['triac', '', ['MT1', 'MT2', 'TGATE'], 'triac'],
  ['scr', '', ['ANODE', 'CATHODE', 'TGATE'], 'thyristor (SCR)'],
  ['reg', '', ['RIN', 'ROUT', 'RGND'], 'fixed linear regulator'],
];

/** subckt.rs tube_like: a vacuum-tube part name (12AX7, 6L6GC, ECC83, EL34, KT88, 300B) */
export function tubeLike(mpn: string): boolean {
  const name = [...up(mpn.trim())].filter(ch => isDigit(ch) || isAlpha(ch)).join('');
  const run = (start: number, wantDigit: boolean) => { let count = 0; while (start + count < name.length && isDigit(name[start + count]) === wantDigit) count++; return count; };
  const digits1 = run(0, true), letters1 = name.length === 0 ? 0 : run(run(0, true), false);
  if (digits1 >= 1 && digits1 <= 2 && letters1 >= 1 && letters1 <= 3) {
    const digits2 = run(digits1 + letters1, true), tail = name.length - (digits1 + letters1 + digits2);
    if (digits2 >= 1 && digits2 <= 3 && tail <= 2 && [...name.slice(digits1 + letters1 + digits2)].every(isAlpha)) return true;
  }
  return ['ECC', 'ECL', 'ECF', 'EL', 'EF', 'EC', 'EZ', 'GZ', 'PCL', 'PCC', 'PL', 'KT'].some(prefix => name.startsWith(prefix) && name.length > prefix.length && [...name.slice(prefix.length)].every(isDigit))
    || (name.length === 4 && [...name.slice(0, 3)].every(isDigit) && isAlpha(name[3]));
}
/** subckt.rs is_nc: a pin a vendor part may have beside the ones a family maps */
const isNc = (name: string) => name === 'NC' || name === 'N.C.' || name === 'N/C' || (name.startsWith('NC') && [...name.slice(2)].every(ch => isDigit(ch) || ch === '_'));

/** subckt.rs nominal_vout: the nominal output voltage from a fixed regulator's part name (78xx, LM1117-3.3, LP5907_3P8,
 *  LT1963-1.5, LP2985-33), null for an adjustable or unparsed name */
export function nominalVout(mpn: string): number | null {
  const name = up(mpn);
  if (name.includes('ADJ')) return null;
  const index78 = name.indexOf('78');
  if (index78 >= 0) {
    let tail = name.slice(index78 + 2);
    if (tail.startsWith('L') || tail.startsWith('M')) tail = tail.slice(1);
    const digits = /^[0-9]*/.exec(tail)![0];
    if (digits.length === 2 && (index78 === 0 || !isDigit(name[index78 - 1]))) {
      const volts = parseFloat(digits);
      // 78L33 / 78M33 / 7833 are the 3.3 V parts: no 78xx makes 33 V
      if (volts === 33) return 3.3;
      if (volts >= 2 && volts <= 40) return volts;
    }
  }
  for (let pos = 1; pos < name.length; pos++) {
    if (!isDigit(name[pos]) || !(name[pos - 1] === '_' || name[pos - 1] === '-')) continue;
    let end = pos;
    while (end < name.length && isDigit(name[end])) end++;
    if (end + 1 < name.length && (name[end] === 'P' || name[end] === '.' || name[end] === 'V') && isDigit(name[end + 1])) {
      let end2 = end + 1;
      while (end2 < name.length && isDigit(name[end2])) end2++;
      const volts = parseFloat(`${name.slice(pos, end)}.${name.slice(end + 1, end2)}`);
      if (volts >= 0.5 && volts <= 60) return volts;
    } else if (name[pos - 1] === '-' && (end === name.length || !(isDigit(name[end]) || isAlpha(name[end]))) && end - pos <= 2) {
      const raw = parseFloat(name.slice(pos, end));
      // two digits: -33 / -50 are 3.3 / 5.0 V; -12 / -15 / -18 are ambiguous (12 V or 1.2 V)
      let volts: number;
      if (end - pos === 2) { if (raw >= 25) volts = raw / 10; else continue; } else volts = raw;
      if (volts >= 0.5 && volts <= 60) return volts;
    }
  }
  return null;
}

/** params.rs pin_names_of for a subckt: the names of p.pinout ("name:side ..."), else the pins by number */
export function subcktPinNames(part: BscPart): string[] {
  const pinout = str(part, 'pinout');
  if (pinout !== undefined && pinout.trim() !== '') return pinout.split(/\s+/).filter(entry => entry !== '').map(entry => entry.split(':')[0]);
  return part.pins.map((_, pinIndex) => String(pinIndex + 1));
}

/** subckt.rs auto_equiv: a live-view equivalent for a vendor subcircuit that has none, from its pin names (and for a
 *  regulator the output voltage in its part name); null for anything else or when a name is ambiguous */
export function autoEquiv(part: BscPart): Json | null {
  const nonEmpty = (key: string) => { const value = str(part, key); return value !== undefined && value.trim() !== ''; };
  if (has(part, 'equiv') || !(nonEmpty('model') || nonEmpty('modelId'))) return null;
  const names = subcktPinNames(part).map(name => up(name.trim()));
  const find = (role: string): number | null => {
    const alias = GD_ALIASES.find(([roleName]) => roleName === role)?.[1];
    if (!alias) return null;
    const hits = names.map((name, index) => [name, index] as [string, number]).filter(([name]) => alias.includes(name)).map(([, index]) => index);
    return hits.length === 1 ? hits[0] : null;
  };
  const pick = (roles: string[]): number[] | null => {
    const pinList: number[] = [];
    for (const role of roles) { const pin = find(role); if (pin === null) return null; pinList.push(pin); }
    // each role on its own subckt pin, and no subckt pin left over except NC
    const seen = new Set(pinList);
    const restNc = names.every((name, index) => pinList.includes(index) || isNc(name));
    return seen.size === pinList.length && restNc ? pinList : null;
  };
  for (const [kind, variant, roles, desc] of FAMILIES) {
    const picked = pick(roles);
    if (!picked) continue;
    const params: Json = {};
    if (kind === 'scr') { const modelText = str(part, 'model') ?? str(part, 'value'); if (modelText !== undefined && tubeLike(modelText)) continue; }
    if (kind === 'reg') {
      const modelValue = str(part, 'model');
      const mpn = modelValue !== undefined && modelValue.trim() !== '' ? modelValue : str(part, 'value');
      if (mpn === undefined) return null;
      const volts = nominalVout(mpn);
      if (volts === null) continue;
      params.vset = volts;
    }
    const equiv: Json = { type: kind, p: params, pins: picked, auto: true, desc };
    if (variant !== '') equiv.variant = variant;
    return equiv;
  }
  return null;
}

/** subckt.rs equiv_value: the equiv of a subckt as stored (an object, or its JSON text) */
function equivValue(part: BscPart): Json | null {
  const raw = part.p?.equiv;
  if (typeof raw === 'string') { try { const parsed = JSON.parse(raw); return parsed !== null && typeof parsed === 'object' ? parsed : null; } catch { return null; } }
  return raw !== undefined && raw !== null && typeof raw === 'object' ? raw : null;
}
/** subckt.rs equiv_json: the declared equiv, else one built from the pin names */
function equivJson(part: BscPart): Json | null {
  const raw = part.p?.equiv;
  if (typeof raw === 'string') { try { const parsed = JSON.parse(raw); return parsed !== null && typeof parsed === 'object' ? parsed : null; } catch { return null; } }
  if (raw !== undefined) return raw !== null && typeof raw === 'object' ? raw : null;
  return autoEquiv(part);
}
export interface Unit { part: BscPart; map: number[] }
type Diag0 = { code: string; message: string; fix: string; severity?: 'error' | 'warning' };
/** subckt.rs equiv_nodes: the internal nodes of a multi equivalent (a network of the vendor's elements; unit pin n + j of
 *  an n-pin box is internal node j, n + nodes the circuit ground), 0 when absent */
export function equivNodes(part: BscPart): number {
  const equiv = equivJson(part);
  if (!equiv || equiv.type !== MULTI) return 0;
  const nodeCount = equiv.nodes;
  return typeof nodeCount === 'number' && Number.isInteger(nodeCount) && nodeCount > 0 ? Math.min(nodeCount, 1000) : 0;
}
/** subckt.rs unit_part: one engine part and its pin map from an equivalent {type, variant?, p, pins?}; `nodes` internal
 *  nodes of a multi package (pin index n + j; n + nodes is the circuit ground), null for a single equivalent */
function unitPart(part: BscPart, equiv: Json, nodeCount: number | null = null): Unit | Diag0 {
  const bad = (detail: string): Diag0 => ({ code: 'E_PARAM', message: `${part.id} (subckt) equiv ${detail}.`, fix: `Fix equiv of ${part.id}: {"type": ..., "p": {...}, "pins": [subckt pin per equivalent pin]}.`, severity: 'error' });
  const kind = typeof equiv.type === 'string' ? equiv.type : null;
  if (kind === null) return bad('has no type');
  let map: number[];
  if (Array.isArray(equiv.pins)) {
    if (!equiv.pins.every((value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0)) return bad('pins must be a list of pin indices');
    map = equiv.pins.slice();
  } else map = part.pins.map((_, pinIndex) => pinIndex);
  const top = part.pins.length + (nodeCount === null ? 0 : nodeCount + 1);
  const over = map.find(pinIndex => pinIndex >= top);
  if (over !== undefined) return bad(`pins refers to pin ${over}, but the subckt has ${part.pins.length} pins${nodeCount !== null ? `, ${nodeCount} internal nodes and the ground (pin ${part.pins.length + nodeCount})` : ''}`);
  if (kind === 'subckt') return bad('cannot be another subckt');
  if (!ctorOf(kind)) return bad(`has type ${kind}, which the engine does not support`);
  const inner = { id: part.id, type: kind, pins: map.map(pinIndex => (pinIndex < part.pins.length ? part.pins[pinIndex] : part.pins[0] ?? [0, 0])), p: equiv.p !== null && typeof equiv.p === 'object' && !Array.isArray(equiv.p) ? { ...equiv.p } : {} } as BscPart;
  if (typeof equiv.variant === 'string') (inner as Json).variant = equiv.variant;
  return { part: inner, map };
}
/** subckt.rs equiv_units: the engine parts of a subckt's equivalent with their pin maps; null for none, a generic N-port,
 *  or a multi without units */
export function equivUnits(part: BscPart): Unit[] | Diag0 | null {
  const equiv = equivJson(part);
  if (!equiv) return null;
  if (equiv.type === NPORT) return null;
  if (equiv.type === MULTI) {
    const units = Array.isArray(equiv.units) && equiv.units.length ? equiv.units : null;
    if (!units) return null;
    const out: Unit[] = [];
    const nodeCount = equivNodes(part);
    for (const unit of units) { const unitResult = unitPart(part, unit ?? {}, nodeCount); if ('code' in unitResult) return unitResult; out.push(unitResult); }
    return out;
  }
  const unitResult = unitPart(part, equiv);
  return 'code' in unitResult ? unitResult : [unitResult];
}
/** subckt.rs nport_branches: (pin a, pin b or null for circuit ground, siemens) */
function nportBranches(part: BscPart): [number, number | null, number][] {
  const equiv = equivValue(part);
  if (!equiv || equiv.type !== NPORT) return [];
  const pinCount = part.pins.length, out: [number, number | null, number][] = [];
  for (const [key, value] of Object.entries(equiv.p && typeof equiv.p === 'object' ? equiv.p : {})) {
    if (!key.startsWith('g')) continue;
    const rest = key.slice(1), underscore = rest.indexOf('_');
    if (underscore < 0) continue;
    const textA = rest.slice(0, underscore), textB = rest.slice(underscore + 1);
    if (!/^\+?[0-9]+$/.test(textA) || typeof value !== 'number') continue;
    const pinA = parseInt(textA, 10), conductance = value;
    // "n" is circuit ground, and so is a b that does not read as a pin number (Rust: parse().ok() is None)
    const pinB = textB !== 'n' && /^\+?[0-9]+$/.test(textB) ? parseInt(textB, 10) : null;
    if (pinA < pinCount && (pinB === null || (pinB < pinCount && pinB !== pinA)) && Number.isFinite(conductance) && conductance > 0) out.push([pinA, pinB, conductance]);
  }
  out.sort((left, right) => left[0] - right[0] || (left[1] === null ? -1 : right[1] === null ? 1 : left[1] - right[1]));
  return out;
}
/** subckt.rs ground_pin: the box's ground pin (GND / VSS / AGND / EP / PAD ...) */
export function groundPin(part: BscPart): number | null {
  const pinIndex = subcktPinNames(part).findIndex(name => { const upper = up(name); return upper === 'GND' || upper === 'VSS' || upper === '0' || upper.startsWith('GND') || upper.endsWith('GND') || upper === 'EP' || upper === 'PAD'; });
  return pinIndex >= 0 ? pinIndex : null;
}

/** subckt.rs diags: the load-time notices (no model, accurate-only, an approximate or generic equivalent) */
function subcktDiags(part: BscPart): Diag0[] {
  const model = str(part, 'model') ?? str(part, 'modelId') ?? '';
  if (has(part, 'equiv')) {
    const equiv = equivValue(part);
    if (equiv && equiv.approx === true) {
      const how = typeof equiv.how === 'string' ? equiv.how : 'a fitted equivalent';
      const fix = equiv.type === NPORT
        ? 'Press Simulate for the vendor model itself. The live view only loads the pins (supply current, input conductance) and does not compute the part\'s function.'
        : `Press Simulate for the vendor model itself. The live view's ${typeof equiv.type === 'string' ? equiv.type : 'equivalent'} is a fit to it, not the model.`;
      return [{ code: 'W_LIVE_GENERIC', message: `${part.id} (vendor model ${model}) runs in the live view as an approximation: ${how}. Simulate runs the vendor model.`, fix, severity: 'warning' }];
    }
    return [];
  }
  const auto = autoEquiv(part);
  if (auto) {
    return [{ code: 'W_LIVE_GENERIC', message: `${part.id} (vendor model ${model}) runs in the live view as a generic ${auto.desc ?? 'equivalent'} (default thresholds and timing). Simulate runs the vendor model.`,
      fix: `Press Simulate for the vendor model's own timing, or set ${part.id}'s equiv parameters to match its datasheet.`, severity: 'warning' }];
  }
  const modelText = str(part, 'model');
  if (modelText === undefined || modelText.trim() === '') return [{ code: 'W_NO_MODEL', message: `${part.id} has no model: assign one.`, fix: `Double-click ${part.id} and pick a model. Until then its pins are open.`, severity: 'warning' }];
  const lib = str(part, 'lib');
  return [{ code: 'E_MODEL', message: `${part.id} (vendor model ${modelText}${lib !== undefined ? ` from ${lib}` : ''}) is accurate-only: the live view has no stand-in for this model, so it leaves its pins open. Simulate runs it in ngspice.`,
    fix: `Press Simulate to run ${part.id}, or give it a behavioural equivalent (equiv).`, severity: 'warning' }];
}

/** subckt.rs OpenPins: no physics, every pin 1 GOhm to the box's GND pin (else to circuit ground), the GND pin 1 GOhm to
 *  circuit ground, and the generic N-port's branches */
class OpenPins extends Dev {
  spec: ParamSpec = {};
  gnd: number | null = null;
  extra_: [number, number | null, number][] = [];
  /** an equivalent that does not build (Rust refuses the part with this E_PARAM) */
  err: Diag0 | null = null;
  setup() {
    this.gnd = groundPin(this.part);
    this.extra_ = nportBranches(this.part);
    this.loadDiags = this.err ? [this.err] : subcktDiags(this.part);
    this.open = !!this.err;
  }
  ref() { return this.gnd !== null ? this.n[this.gnd] : 0; }
  stampA(ctx: Ctx) {
    const groundNode = this.ref();
    this.n.forEach((pinNode, pinIndex) => { if (this.gnd !== pinIndex) stG(ctx, pinNode, groundNode, OPEN_PIN_G); });
    // the box's own ground pin: 1 GOhm to circuit ground too
    if (this.gnd !== null && groundNode !== 0) stG(ctx, groundNode, 0, OPEN_PIN_G);
    for (const [pinA, pinB, conductance] of this.extra_) stG(ctx, this.n[pinA], pinB === null ? 0 : this.n[pinB], conductance);
  }
  accept(ctx: Ctx) {
    const groundNode = this.ref(), currents = this.n.map(() => 0);
    let groundLeak = 0;
    this.n.forEach((pinNode, pinIndex) => { currents[pinIndex] = this.gnd === pinIndex ? 0 : OPEN_PIN_G * (nv(ctx, pinNode) - nv(ctx, groundNode)); groundLeak += currents[pinIndex]; });
    // the ground pin returns the leaks
    if (this.gnd !== null) currents[this.gnd] = -groundLeak + (groundNode !== 0 ? OPEN_PIN_G * nv(ctx, groundNode) : 0);
    for (const [pinA, pinB, conductance] of this.extra_) { const branchCurrent = conductance * (nv(ctx, this.n[pinA]) - (pinB === null ? 0 : nv(ctx, this.n[pinB]))); currents[pinA] += branchCurrent; if (pinB !== null) currents[pinB] -= branchCurrent; }
    this.pinI = currents;
  }
}

/** subckt.rs Equiv: one engine part, or the units of a multi equivalent, each behind its pin map. The units are this
 *  engine's own parts: the wrapper hands every engine call to each of them (the internal nodes and branch rows it is
 *  given split among them in order), its pin currents are theirs summed onto the subckt pins, and the type the engine
 *  reads (part.type: the discrete parts, the self-heating ones) is the first unit's. */
class Equiv extends Dev {
  spec: ParamSpec = {};
  units: [Dev, number[]][] = [];
  /** internal nodes of a network package (equiv nodes) */
  nodes = 0;
  private sub: BscPart;
  private _internal: number[] = [];
  private _wired: number[] | null = null;
  private _br = -1;
  private _ev: string[] = [];
  constructor(part: BscPart, nets: number[]) {
    super(part, nets);
    this.sub = part;
    const self = this;
    const define = (key: string, get: () => any, set: (value: any) => void) => Object.defineProperty(this, key, { get, set, configurable: true, enumerable: true });
    define('internal', () => self._internal, (value: number[]) => { self._internal = value; self._wired = null; });
    define('br', () => self._br, (value: number) => { self._br = value; self.wireBr(); });
    define('changed', () => self.units.some(([device]) => device.changed), (value: boolean) => { for (const [device] of self.units) device.changed = value; });
    define('matrixChanged', () => self.units.some(([device]) => device.matrixChanged), (value: boolean) => { for (const [device] of self.units) device.matrixChanged = value; });
    define('fatal', () => self.units.find(([device]) => device.fatal)?.[0].fatal ?? null, (value: Dev['fatal']) => { for (const [device] of self.units) device.fatal = value; });
    define('events', () => { for (const [device] of self.units) if (device.events.length) { self._ev.push(...device.events); device.events.length = 0; } return self._ev; }, (value: string[]) => { self._ev = value; });
    define('pinI', () => {
      const currents = self.n.map(() => 0);
      // a network package's internal nodes (index n and up) are not pins
      for (const [device, pinMap] of self.units) pinMap.forEach((pinIndex, pinIndexInUnit) => { if (pinIndex < currents.length) currents[pinIndex] += device.pinI[pinIndexInUnit] ?? 0; });
      return currents;
    }, () => {});
  }
  get discrete() { return this.units.some(([device]) => device.discrete); }
  get hasExtra() { return this.units.length > 0 && this.units[0][0].hasExtra; }
  init(): string[] {
    const prev = this.units.length ? this.save() : null;
    this.sub = { ...this.part, type: 'subckt' } as BscPart;
    const units = equivUnits(this.sub) as Unit[];
    const errs: string[] = [];
    this.units = [];
    this.loadDiags = [];
    this.nodes = equivNodes(this.sub);
    for (const unit of units) {
      const Ctor = ctorOf(unit.part.type)!;
      // an internal node of the package is numbered by the engine later (wire): node 0 until then
      const device = new Ctor(unit.part, unit.map.map(pinIndex => (pinIndex < this.n.length ? this.n[pinIndex] : 0)));
      errs.push(...device.init());
      this.loadDiags.push(...device.loadDiags);
      this.units.push([device, unit.map]);
    }
    this.loadDiags.push(...subcktDiags(this.sub));
    const first = this.units[0][0];
    // the engine reads the unit's type (its discrete state, self-heating), the unit's parameters and its flags
    this.part = { ...this.sub, type: first.part.type, p: first.part.p } as BscPart;
    this.p = first.p;
    this.nl = this.units.some(([device]) => device.nl); this.iter = this.units.some(([device]) => device.iter); this.perStep = this.units.some(([device]) => device.perStep);
    // a package that mixes parts on the Rust interface (limitLoad / converged: a diode) with parts that iterate by update()
    // (a POLY source, a resistor that does not iterate) runs on the Rust interface when any unit does: limitLoad and
    // converged below then also hand the iterating units their update() (a diode array behind a series resistor had
    // the resistor's flag, and its diodes were never limited: 1e287 V)
    this.rust = this.units.some(([device]) => device.rust); this.open = this.units.some(([device]) => device.open);
    this.nInternal = this.nodes + this.units.reduce((sum, [device]) => sum + device.nInternal, 0);
    this.nBranch = this.units.reduce((sum, [device]) => sum + device.nBranch, 0);
    this._wired = null;
    if (this._br >= 0) this.wireBr();
    // the parts that talk (warnings, Console lines, text from the Console) talk through the box
    const hasMethod = (method: string) => this.units.some(([device]) => typeof (device as any)[method] === 'function');
    const self = this as any;
    if (hasMethod('takeDiags')) self.takeDiags = () => this.units.flatMap(([device]) => (typeof (device as any).takeDiags === 'function' ? (device as any).takeDiags() : []));
    if (hasMethod('takeLog')) self.takeLog = () => this.units.flatMap(([device]) => (typeof (device as any).takeLog === 'function' ? (device as any).takeLog() : []));
    if (hasMethod('textIn')) self.textIn = (text: string) => this.units.some(([device]) => typeof (device as any).textIn === 'function' && (device as any).textIn(text));
    if (prev !== null) this.restore(prev);
    return errs;
  }
  private wireBr() { let branchRow = this._br; for (const [device] of this.units) { if (device.nBranch) { device.br = branchRow; branchRow += device.nBranch; } } }
  /** the internal nodes the engine numbered for the box, given to the units in order (once, before the first stamp) */
  private wire() {
    if (this._wired === this._internal) return;
    // the package's own internal nodes first (subckt.rs Equiv::setup numbers them before its units' own)
    const boxNodes = this._internal.slice(0, this.nodes), pinCount = this.n.length;
    let cursor = this.nodes;
    for (const [device, pinMap] of this.units) {
      // past the internal nodes: the circuit ground (node 0, as built)
      if (this.nodes > 0) pinMap.forEach((pinIndex, unitPin) => { if (pinIndex >= pinCount) device.n[unitPin] = boxNodes[pinIndex - pinCount] ?? 0; });
      device.internal = this._internal.slice(cursor, cursor + device.nInternal); cursor += device.nInternal;
    }
    this._wired = this._internal;
  }
  stampA(ctx: Ctx) { this.wire(); for (const [device] of this.units) device.stampA(ctx); }
  stampZ(ctx: Ctx) { this.wire(); for (const [device] of this.units) device.stampZ(ctx); }
  stampNL(ctx: Ctx) { this.wire(); for (const [device] of this.units) device.stampNL(ctx); }
  update(ctx: Ctx) { let maxUpdate = 0; for (const [device] of this.units) maxUpdate = Math.max(maxUpdate, device.update(ctx)); return maxUpdate; }
  limitLoad(ctx: Ctx, pred: boolean) {
    this.wire(); let limited = false;
    for (const [device] of this.units) {
      if (device.rust) { if (device.limitLoad(ctx, pred)) limited = true; }
      else if (this.rust && (device.iter || device.nl) && device.update(ctx) > 0) limited = true;
    }
    return limited;
  }
  converged(ctx: Ctx) { return this.units.every(([device]) => (device.rust || !this.rust || !(device.iter || device.nl) ? device.converged(ctx) : device.update(ctx) === 0)); }
  moved(ctx: Ctx, previousSolution: Float64Array) { let maxMove = 0; for (const [device] of this.units) maxMove = Math.max(maxMove, device.moved(ctx, previousSolution)); return maxMove; }
  // every unit sees the step (no short circuit)
  accept(ctx: Ctx) { this.wire(); for (const [device] of this.units) device.accept(ctx); }
  dcAccept(ctx: Ctx) { this.wire(); for (const [device] of this.units) device.dcAccept(ctx); }
  lte(ctx: Ctx, rec: LteRec) { this.wire(); for (const [device] of this.units) device.lte(ctx, rec); }
  event(ctx: Ctx) { this.wire(); return this.units.some(([device]) => device.event(ctx)); }
  nextBreakpoint(now: number) { let best = Infinity; for (const [device] of this.units) best = Math.min(best, device.nextBreakpoint(now)); return best; }
  maxStep() { let limit = Infinity; for (const [device] of this.units) limit = Math.min(limit, device.maxStep()); return limit; }
  save(): any {
    if (this.units.length === 1) return this.units[0][0].save();
    return { units: this.units.map(([device]) => device.save()) };
  }
  restore(saved: any) {
    if (this.units.length === 1) { this.units[0][0].restore(saved); return; }
    if (saved && Array.isArray(saved.units) && saved.units.length === this.units.length) this.units.forEach(([device], index) => device.restore(saved.units[index]));
  }
  snap(): any { return this.units.map(([device]) => device.snap()); }
  unsnap(saved: any) { if (Array.isArray(saved)) this.units.forEach(([device], index) => device.unsnap(saved[index])); }
  nlDesc(ctx: Ctx) { return this.units[0][0].nlDesc(ctx); }
  // one unit's numbers stand for the package
  extra() { return this.units.length ? this.units[0][0].extra() : null; }
}

/** a subckt part: its equivalent's parts when it has one that builds, else its pins open (an equiv that does not build
 *  is an E_PARAM, as Rust refuses it) */
const Subckt = function (part: BscPart, nets: number[]) {
  const units = equivUnits(part);
  if (units === null) return new OpenPins(part, nets);
  if ('code' in units) { const device = new OpenPins(part, nets); device.err = units; return device; }
  return new Equiv(part, nets);
} as unknown as DevCtor;

export const DEVICES: Record<string, DevCtor> = { subckt: Subckt };
export const DISCRETE: string[] = [];
/** checks.rs dc_info for a subckt: the inner parts' groups through their pin maps; open pins: every pin and the GND pin
 *  to ground, or each pin to ground */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'subckt') return null;
  const pinCount = part.pins.length;
  const units = equivUnits(part);
  let groups: number[][];
  if (units !== null && !('code' in units)) {
    groups = [];
    const groundNode = pinCount + equivNodes(part);
    for (const unit of units) {
      const mapPin = (unitPin: number) => { const mapped = unitPin < 0 ? -1 : unit.map[unitPin] ?? -1; return mapped === groundNode ? -1 : mapped; };
      for (const group of groupsOf(unit.part)) groups.push(group.map(mapPin));
    }
    // checks.rs merge_internal_groups: groups that meet at an internal node of a network package are one group
    if (groups.some(group => group.some(pinIndex => pinIndex >= pinCount))) {
      for (let joined = true; joined;) {
        joined = false;
        outer: for (let left = 0; left < groups.length; left++) for (let right = left + 1; right < groups.length; right++) {
          if (groups[left].some(pinIndex => pinIndex >= pinCount && groups[right].includes(pinIndex))) { groups[left].push(...groups.splice(right, 1)[0]); joined = true; break outer; }
        }
      }
      groups = groups.map(group => [...new Set(group.filter(pinIndex => pinIndex < pinCount))].sort((left, right) => left - right)).filter(group => group.length > 0);
    }
  } else {
    const ground = groundPin(part);
    groups = ground !== null ? [Array.from({ length: pinCount }, (_, pinIndex) => pinIndex), [ground, -1]] : Array.from({ length: pinCount }, (_, pinIndex) => [pinIndex, -1]);
  }
  return groups.map(group => group.filter(pinIndex => pinIndex < 0 || pinIndex < pinCount));
}

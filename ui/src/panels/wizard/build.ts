// Builds the .bspart JSON (docs/BSPART.md) from wizard state, reads one back into wizard state (edit / import), and runs
// the checks: per field (shown next to the field) and for the whole part (the Checks card), ending with the same load
// the library does, so a part that passes always loads back.
import { parseEng, eng } from '@/shell/format';
import { CATALOG } from '@/editor/symbols/catalog';
import { bspartToDraft, liveMapping, type PartDraft } from '@/editor/bspart';
import { auditSymbol, type SymbolDoc } from '@/editor/symbols/usersym';
import { paramDefs, type ParamDef } from '@/panels/inspector/params';
import { icBox, fitBody, guessPin } from '@/symbol-editor/model';
import { sectionOf, templates, type Template, type TField, type Col } from './templates';
import { normalize, STEP, type WizState, type PinRow, type FieldVal } from './state';
import { plainLeadingNumber, checkCurve, pointsToRows, emptyCurve, type CurveDoc, type Scale } from './curves';
import { findPackage, packagesFor } from './packages';

/** The "Any device" template's kind (parts/templates/generic.json). */
export const GENERIC = 'generic.device';
/** Device types "Any device" offers: every type the engine simulates (the template's devices list). */
export const isGeneric = (t: Template | undefined) => t?.kind === GENERIC;

/* ------------------------------------------------------------ numbers with units */
const normUnit = (u: string) => u.trim().toLowerCase().replace(/\s+/g, '').replace(/[Ωω]|ohms?/g, 'ohm').replace(/°/g, '').replace(/^degc$/, 'c');
const PFX: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, k: 1e3 };
const NUM = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)([mM][eE][gG]|[TGMkKmuUnNpPfµμ])?(.*)$/;

/** A typed value in the field's unit: "10m", "4.7 k", "13 V/µs" (per-µs scaled to V/s), "250 mV" in a V field.
 *  A unit that is not the field's ("5 mA" in a V field) is an error, not silently dropped. */
export function readNum(raw: string | undefined, unit: string): { v?: number; err?: string } {
  const s0 = (raw ?? '').trim();
  if (!s0) return {};
  // a Unicode minus (PDF text) and a decimal comma ("3,3 V", "4,7k") read as in the curve grid
  const s = plainLeadingNumber(s0);
  // the field's own unit, typed as the field shows it: "5 ppm" in a ppm field is 5, not 5 pico-pm
  const own = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(\S.*)$/.exec(s);
  if (own && unit.trim().length > 1 && normUnit(own[2]) === normUnit(unit)) return { v: Number(own[1]) };
  let v = parseEng(s);
  const t = s.replace(/\s+/g, '');
  const m = NUM.exec(t);
  // "4k7" style codes and plain numbers parse without a unit part
  const rest = m && isFinite(v) && !/^[-+]?\d+[kKmMuUnNpPRr]\d+/.test(t) ? m[3] : '';
  if (!isFinite(v)) return { err: `"${s0}" is not a number (examples: 4.7k, 10m, 2.2u, 1e-3)` };
  if (rest) {
    const want = normUnit(unit), got = normUnit(rest);
    if (got !== want) {
      // per-time denominators: "V/us" in a V/s field, "A/us" in A/s
      const [wn, wd] = want.split('/'), [gn, gd] = got.split('/');
      const k = wd && gd && gn === wn && gd.length === wd.length + 1 && gd.endsWith(wd) ? PFX[gd[0]] : undefined;
      // the unit as typed, with its prefix ("mA", not "A")
      const typed = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(.*)$/.exec(t)?.[1] || rest;
      if (k) v = Number((v / k).toPrecision(12));
      else if (!unit) return { err: `"${typed}": this value has no unit. Type the number only` };
      else return { err: `"${typed}" is not ${dispUnit(unit)}. Type the value in ${dispUnit(unit)} (prefixes like m, µ, k are fine)` };
    }
  }
  return { v };
}

/** A template unit as people write it (templates spell Ω "Ohm" and °C "C"). */
export function dispUnit(u: string, ctx?: { key?: string; symbol?: string; x?: string }): string {
  // the templates spell both degrees Celsius and coulombs "C": a charge field (Q_g, Q_rr) or a charge axis shows C
  if (u === 'C' && ctx && (/^Q/.test(ctx.symbol ?? '') || /^q/.test(ctx.key ?? '') || ctx.x === 'q')) return 'C';
  return u === 'Ohm' ? 'Ω' : u === 'C' ? '°C' : u === 'C/W' ? '°C/W' : u;
}

/** Unit of a test condition key (docs/BSPART.md §6 rule 5). */
export function condUnit(k: string): string {
  if (k === 'ta' || k === 'tj') return 'C';
  if (/^(vin|vout|vcc|vs|vce|vds|vgs|vr|vz|vbe|vge|vf|vcb|veb|vk|vdd)$/.test(k)) return 'V';
  if (/^(if|ir|ic|ib|id|iz|iout|il|ie)$/.test(k)) return 'A';
  if (k === 'f' || k === 'bw') return 'Hz';
  if (k === 'rl') return 'Ohm';
  if (k === 'cl') return 'F';
  if (k === 't') return 's';
  return '';
}

/** Short engineering text for a number read from a file ("250n", "4.7k", "3.3"). */
export function numText(n: number): string {
  if (!isFinite(n)) return '';
  if (n === 0) return '0';
  const a = Math.abs(n);
  for (const [m, p] of [[1e9, 'G'], [1e6, 'meg'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']] as [number, string][]) {
    if (a >= m * 0.9999999) return String(Number((n / m).toPrecision(12))) + p;
  }
  return String(n);
}

/* ------------------------------------------------------------ per-field checks */
export interface FieldIssue { col: Col | 'page' | 'cond' | 'field'; text: string; level: 'error' | 'warn' }

export function fieldNumbers(t: TField, st: WizState): Partial<Record<Col, number>> {
  const v = st.values[t.key] ?? {};
  const out: Partial<Record<Col, number>> = {};
  for (const c of t.columns) { const r = readNum(v[c], t.unit); if (r.v !== undefined && isFinite(r.v)) out[c] = r.v; }
  return out;
}
export function isFilled(t: TField, st: WizState) { return Object.keys(fieldNumbers(t, st)).length > 0; }

export function fieldIssues(f: TField, st: WizState): FieldIssue[] {
  const raw = st.values[f.key] ?? {};
  const out: FieldIssue[] = [];
  const n = fieldNumbers(f, st);
  for (const c of f.columns) {
    const r = readNum(raw[c], f.unit);
    if (r.err) out.push({ col: c, level: 'error', text: `${c}: ${r.err}` });
    else if (r.v !== undefined && f.range && (r.v < f.range[0] || r.v > f.range[1]))
      out.push({ col: c, level: 'error', text: `${c} ${eng(r.v, dispUnit(f.unit, f))} is outside ${eng(f.range[0], dispUnit(f.unit, f))} to ${eng(f.range[1], dispUnit(f.unit, f))} (the sanity range of the part standard, check the sign and the prefix)` });
  }
  if ((n.min !== undefined && n.typ !== undefined && n.min > n.typ) || (n.typ !== undefined && n.max !== undefined && n.typ > n.max) || (n.min !== undefined && n.max !== undefined && n.min > n.max))
    out.push({ col: 'field', level: 'error', text: 'min, typ and max must be in increasing order (min ≤ typ ≤ max)' });
  if (f.required && !Object.keys(n).length && !out.some(i => i.level === 'error')) out.push({ col: 'field', level: 'error', text: 'required: the live model needs this value' });
  for (const [k, s] of Object.entries(raw.cond ?? {})) {
    const r = readNum(s, condUnit(k));
    if (r.err) out.push({ col: 'cond', level: 'error', text: `condition ${k}: ${r.err}` });
  }
  if (raw.page && raw.page.trim() && !/^[1-9]\d*$/.test(raw.page.trim())) out.push({ col: 'page', level: 'error', text: `datasheet page "${raw.page}" must be a whole number from 1` });
  return out;
}

/* ------------------------------------------------------------ combinations of fields that cannot both be true */
interface Rule { a: string; ca: Col[]; op: '<=' | '<'; b: string; cb: Col[]; why: string; level?: 'warn' | 'error' }
const RULES: Rule[] = [
  { a: 'theta_jc', ca: ['typ', 'max'], op: '<=', b: 'theta_ja', cb: ['typ', 'max'], why: 'junction to case is normally the smaller of the two thermal resistances' },
  { a: 'id_100c', ca: ['max'], op: '<=', b: 'id_max', cb: ['max'], why: 'the continuous current at 100 °C is below the one at 25 °C' },
  { a: 'id_max', ca: ['max'], op: '<=', b: 'id_pulse', cb: ['max'], why: 'the pulsed current is above the continuous current' },
  { a: 'ic_100c', ca: ['max'], op: '<=', b: 'ic_max', cb: ['max'], why: 'the continuous current at 100 °C is below the one at 25 °C' },
  { a: 'ic_max', ca: ['max'], op: '<=', b: 'ic_pulse', cb: ['max'], why: 'the pulsed current is above the continuous current' },
  { a: 'ic_max', ca: ['max'], op: '<=', b: 'ic_peak', cb: ['max'], why: 'the peak current is above the continuous current' },
  { a: 'rds_on', ca: ['typ', 'max'], op: '<=', b: 'rds_on_hot', cb: ['typ', 'max'], why: 'on-resistance rises with temperature' },
  { a: 'rds_on', ca: ['typ', 'max'], op: '<=', b: 'rds_on_low', cb: ['typ', 'max'], why: 'on-resistance rises when the gate drive is lower' },
  { a: 'vgs_th', ca: ['max', 'typ'], op: '<', b: 'vgs_max', cb: ['max'], why: 'the threshold must lie below the largest allowed gate voltage', level: 'error' },
  { a: 'if_avg', ca: ['max'], op: '<=', b: 'ifsm', cb: ['max'], why: 'the surge current is far above the average current' },
  { a: 'if_avg', ca: ['max'], op: '<=', b: 'ifrm', cb: ['max'], why: 'the repetitive peak current is above the average current' },
  { a: 'if_max', ca: ['max'], op: '<=', b: 'ifp', cb: ['max'], why: 'the peak current is above the continuous current' },
  { a: 'ir', ca: ['max', 'typ'], op: '<=', b: 'ir_hot', cb: ['max', 'typ'], why: 'leakage grows with temperature' },
  { a: 'isat_10', ca: ['typ', 'max'], op: '<=', b: 'isat_30', cb: ['typ', 'max'], why: 'inductance has fallen 10 % at a lower current than 30 %' },
  { a: 'vil', ca: ['max'], op: '<', b: 'vih', cb: ['min'], why: 'the low input level must be below the high one', level: 'error' },
  { a: 'uvlo_off', ca: ['typ'], op: '<=', b: 'uvlo_on', cb: ['typ'], why: 'the falling lockout threshold is not above the rising one' },
  { a: 'ven_l', ca: ['max'], op: '<', b: 'ven_h', cb: ['min'], why: 'the enable low level must be below the high level', level: 'error' },
  { a: 'tsd_hys', ca: ['typ'], op: '<', b: 'tsd', cb: ['typ'], why: 'the hysteresis is smaller than the shutdown temperature', level: 'error' },
  { a: 'vce_sat', ca: ['typ', 'max'], op: '<', b: 'vceo', cb: ['max'], why: 'the saturation voltage is below the breakdown voltage' },
  { a: 'izk', ca: ['typ'], op: '<=', b: 'izt', cb: ['typ'], why: 'the knee current is below the test current' },
  { a: 'izt', ca: ['typ'], op: '<=', b: 'izm', cb: ['max'], why: 'the test current is below the maximum zener current' },
  { a: 'vrwm', ca: ['max'], op: '<', b: 'vbr', cb: ['min', 'typ', 'max'], why: 'the stand-off voltage is below the breakdown voltage', level: 'error' },
  { a: 'vbr', ca: ['max', 'typ'], op: '<=', b: 'vc', cb: ['max'], why: 'the clamping voltage is above the breakdown voltage' },
  { a: 'ik_min', ca: ['min', 'typ'], op: '<=', b: 'ik_max', cb: ['max', 'typ'], why: 'the minimum cathode current is below the maximum' },
];
export interface CrossIssue { keys: string[]; text: string; level: 'warn' | 'error' }
const pick = (n: Partial<Record<Col, number>>, cols: Col[]) => { for (const c of cols) if (n[c] !== undefined) return n[c]; return undefined; };
/** Values that do not fit together, in plain sentences, with the fields they come from. */
export function crossIssues(t: Template | undefined, st: WizState): CrossIssue[] {
  if (!t) return [];
  const out: CrossIssue[] = [];
  const fld = (k: string) => t.fields.find(x => x.key === k);
  const get = (k: string, cols: Col[]) => { const f = fld(k); return f ? { f, v: pick(fieldNumbers(f, st), cols) } : undefined; };
  for (const r of RULES) {
    const a = get(r.a, r.ca), b = get(r.b, r.cb);
    if (!a || !b || a.v === undefined || b.v === undefined || a.f.unit !== b.f.unit) continue;
    if (r.op === '<=' ? a.v <= b.v * (1 + 1e-9) : a.v < b.v) continue;
    out.push({ keys: [r.a, r.b], level: r.level ?? 'warn', text: `${a.f.label} ${eng(a.v, dispUnit(a.f.unit, a.f))} is ${r.op === '<' ? 'not below' : 'above'} ${b.f.label} ${eng(b.v, dispUnit(b.f.unit, b.f))}: ${r.why}. Check the values and the columns.` });
  }
  // a second forward-voltage point at a lower current must have the lower voltage
  const vf = fld('vf'), lo = fld('vf_low');
  if (vf && lo) {
    const a = pick(fieldNumbers(vf, st), ['typ', 'max']), b = pick(fieldNumbers(lo, st), ['typ']);
    const ia = readNum(st.values.vf?.cond?.if, 'A').v, ib = readNum(st.values.vf_low?.cond?.if, 'A').v;
    if (a !== undefined && b !== undefined && ia !== undefined && ib !== undefined && ib < ia && b >= a)
      out.push({ keys: ['vf', 'vf_low'], level: 'warn', text: `V_F at the lower current ${eng(ib, 'A')} (${eng(b, 'V')}) is not below V_F at ${eng(ia, 'A')} (${eng(a, 'V')}): a diode drops less voltage at less current. Check the currents.` });
  }
  // dissipation against the thermal limit
  const pd = get('pd_max', ['max']), th = get('theta_ja', ['typ', 'max']), tj = get('tj_max', ['max']);
  if (pd?.v !== undefined && th?.v !== undefined && tj?.v !== undefined && pd.v * th.v > (tj.v - 25) * 1.6)
    out.push({ keys: ['pd_max', 'theta_ja', 'tj_max'], level: 'warn', text: `${eng(pd.v, 'W')} through ${eng(th.v, '°C/W')} would heat the junction ${Math.round(pd.v * th.v)} °C above ambient, more than T_J(max) allows (${Math.round(tj.v - 25)} °C from 25 °C). P_D is usually quoted on a better board than θ_JA: check both.` });
  if (t.kind === 'regulator.buck') {
    const vo = get('vout', ['typ', 'max']), vi = get('vin', ['min']);
    if (vo?.v !== undefined && vi?.v !== undefined && vo.v > vi.v) out.push({ keys: ['vout', 'vin'], level: 'warn', text: `A buck converter cannot make ${eng(vo.v, 'V')} from ${eng(vi.v, 'V')}: its output stays below the input.` });
  }
  if (t.kind === 'regulator.boost') {
    const vo = get('vout', ['typ', 'min']), vi = get('vin', ['max']);
    if (vo?.v !== undefined && vi?.v !== undefined && vo.v < vi.v) out.push({ keys: ['vout', 'vin'], level: 'warn', text: `A boost converter makes ${eng(vo.v, 'V')} from up to ${eng(vi.v, 'V')}: its output is above the input.` });
  }
  return out;
}

/** fieldIssues plus the combinations of fields this one takes part in (needs the template). */
export function fieldIssuesIn(f: TField, st: WizState, t: Template | undefined): FieldIssue[] {
  return [...fieldIssues(f, st), ...crossIssues(t, st).filter(c => c.keys.includes(f.key)).map(c => ({ col: 'field' as const, level: c.level, text: c.text }))];
}

export function fileName(st: WizState) {
  const m = st.identity.mpn.trim().toLowerCase().replace(/[^a-z0-9.+-]+/g, '-').replace(/^-+|-+$/g, '');
  return (m || 'new-part') + '.bspart';
}

/** Curves read on a log x axis unless the file says otherwise: frequency graphs. */
export const defaultXScale = (c: { x_unit: string; x: string }): Scale => (c.x_unit === 'Hz' || c.x === 'f' ? 'log' : 'lin');

/* ------------------------------------------------------------ device and pins */
const nf = (x: string) => String(x ?? '').toLowerCase().replace(/−/g, '-').replace(/\s+/g, '');
export const normPin = nf;

export interface Resolved { draft?: PartDraft; type?: string; variant?: string; pins: string[]; error?: string;
  /** parameters that come from the datasheet fields (the rest are model defaults or typed overrides) */
  fromFields?: Set<string> }
/** What the part simulates as (the library's own loader on the part without its symbol): device type, variant, device pins. */
export function resolve(st: WizState, t: Template | undefined): Resolved {
  if (!t) return { pins: [], error: 'no part type' };
  if (isGeneric(t) && !st.device) return { pins: [], error: 'choose the device type' };
  try {
    const bs = buildBspart({ ...st, symbol: null, identity: { ...st.identity, mpn: st.identity.mpn.trim() || 'draft' } }, t);
    const d = bspartToDraft(bs);
    const info = CATALOG[d.type];
    return { draft: d, type: d.type, variant: d.variant, pins: (info?.pinNames(d.variant, d.p) ?? []).map(nf), fromFields: new Set(Object.keys(liveMapping(bs).p)) };
  } catch (e) { return { pins: [], error: e instanceof Error ? e.message : String(e) }; }
}

/** The pin table a fresh part of this type starts with: one package pin per device pin, in device order. */
export function defaultPins(st: WizState, t: Template): PinRow[] {
  const r = resolve(st, t);
  const names = r.pins.length ? r.pins : (t.pins ?? []).map(nf);
  return names.map((fn, i) => ({ number: String(i + 1), name: fn.toUpperCase(), function: fn }));
}

/** Datasheet pin names that mean a device pin (VIN -> in, VCC -> v+ on an op-amp, ...). */
const NAME_ALIAS: [RegExp, string[]][] = [
  [/^(vin|in|input)$/, ['in', 'vin']], [/^(vout|out|output|q)$/, ['out', 'out0']], [/^(gnd|vss|agnd|pgnd|com)$/, ['gnd', 'v-']],
  [/^(vcc|vdd|v\+|vs\+|vcc\d|avdd)$/, ['v+', 'vcc', 'vdd']], [/^(vee|v-|vs-)$/, ['v-', 'gnd']], [/^(\+in|in\+|non-?inv|inp)$/, ['in+']], [/^(-in|in-|inv|inn)$/, ['in-']],
  [/^(en|enable|shdn|on)$/, ['en']], [/^(a|anode)$/, ['anode', 'a']], [/^(k|c|cathode)$/, ['cathode', 'c']], [/^(g|gate)$/, ['g', 'gate']], [/^(d|drain)$/, ['d']],
  [/^(s|source)$/, ['s']], [/^(b|base)$/, ['b']], [/^(e|emitter)$/, ['e']], [/^(c|collector)$/, ['c']], [/^(fb|adj)$/, ['fb', 'adj']], [/^(sw|lx)$/, ['sw']],
  [/^(ref|r)$/, ['ref']], [/^(trig|tr)$/, ['trig']], [/^(thr|th|thres)$/, ['thr']], [/^(dis|disch)$/, ['dis']], [/^(rst|reset)$/, ['reset']], [/^(cv|ctrl)$/, ['ctrl']],
];
/** Pins without a function get one when their datasheet name says which device pin they are. Returns the new rows. */
export function autoAssign(pins: PinRow[], device: string[]): PinRow[] {
  const used = new Set(pins.map(p => nf(p.function)).filter(Boolean));
  return pins.map(p => {
    if (p.function) return p;
    const n = nf(p.name);
    if (/^n\.?c\.?$/.test(n)) return { ...p, function: 'nc' };
    let hit = device.find(d => d === n && !used.has(d));
    if (!hit) for (const [re, cands] of NAME_ALIAS) if (re.test(n)) { hit = cands.find(c => device.includes(c) && !used.has(c)); if (hit) break; }
    if (!hit) return p;
    used.add(hit);
    return { ...p, function: hit };
  });
}

/* ------------------------------------------------------------ symbol and pin table */
export interface SymSync { missingInTable: string[]; missingOnSymbol: string[]; renamed: string[]; inSync: boolean }
/** `devPins`: the device's own pins. A device with a pin called nc (a relay's normally-closed contact) has a real pin there: only
 *  then is the function "nc" a contact and not "not connected". */
export function symbolSync(sym: SymbolDoc | null | undefined, pins: PinRow[], devPins: string[] = []): SymSync {
  if (!sym) return { missingInTable: [], missingOnSymbol: [], renamed: [], inSync: true };
  const nums = new Set(pins.map(p => p.number.trim()).filter(Boolean));
  const symNums = new Set(sym.pins.map(p => p.number));
  const missingInTable = sym.pins.map(p => p.number).filter(n => !nums.has(n));
  const missingOnSymbol = pins.filter(p => p.number.trim() && (nf(p.function) !== 'nc' || devPins.includes('nc')) && !symNums.has(p.number.trim())).map(p => p.number.trim());
  const renamed = sym.pins.filter(sp => { const r = pins.find(p => p.number.trim() === sp.number); return r && r.name.trim() && r.name.trim() !== sp.name; }).map(sp => sp.number);
  return { missingInTable, missingOnSymbol, renamed, inSync: !missingInTable.length && !missingOnSymbol.length && !renamed.length };
}

/** The symbol with the pin table's numbers and names: pins the table lacks are removed, renamed pins take the table
 *  name, table pins it lacks are added (a plain box is laid out again, a drawn body gets them along its sides). */
export function syncSymbol(sym: SymbolDoc, pins: PinRow[], title?: string, devPins: string[] = []): SymbolDoc {
  const rows = pins.filter(p => p.number.trim());
  const byNum = new Map(rows.map(p => [p.number.trim(), p]));
  const kept = sym.pins.filter(p => byNum.has(p.number)).map(p => ({ ...p, name: byNum.get(p.number)!.name.trim() || p.name }));
  const have = new Set(kept.map(p => p.number));
  const add = rows.filter(p => !have.has(p.number.trim()) && (nf(p.function) !== 'nc' || devPins.includes('nc')));
  if (!sym.graphics?.length) {
    // plain box: lay every pin out again, keeping the sides already chosen
    const specs = [...kept.map(p => ({ number: p.number, name: p.name, function: byNum.get(p.number)?.function, role: p.role, side: p.side })),
      ...add.map(p => ({ number: p.number.trim(), name: p.name.trim() || p.number.trim(), function: p.function }))];
    return { ...sym, ...icBox(specs, (sym.title ?? title ?? '') || '', true) };
  }
  const out = [...kept];
  for (const p of add) {
    const g = guessPin({ number: p.number.trim(), name: p.name, function: p.function });
    const [x0, y0, x1, y1] = sym.body;
    const same = out.filter(q => q.side === g.side);
    let at: [number, number];
    if (g.side === 'l' || g.side === 'r') at = [g.side === 'l' ? x0 - 2 : x1 + 2, same.length ? Math.max(...same.map(q => q.at[1])) + 1 : Math.ceil(y0) + 1];
    else at = [same.length ? Math.max(...same.map(q => q.at[0])) + 1 : Math.ceil(x0) + 1, g.side === 't' ? y0 - 2 : y1 + 2];
    out.push({ name: p.name.trim() || p.number.trim(), number: p.number.trim(), at: [Math.round(at[0]), Math.round(at[1])], side: g.side, role: g.role });
  }
  const next = { ...sym, pins: out };
  const fb = fitBody(next, 1);
  return { ...next, body: [Math.min(fb[0], sym.body[0]), Math.min(fb[1], sym.body[1]), Math.max(fb[2], sym.body[2]), Math.max(fb[3], sym.body[3])] };
}

/* ------------------------------------------------------------ live parameters */
/** Inspector fields of the device the part simulates as (the wizard and the inspector show the same parameters). */
export function liveDefs(r: Resolved): ParamDef[] {
  if (!r.type) return [];
  return paramDefs({ type: r.type, variant: r.variant, p: r.draft?.p }) ?? [];
}
function liveValue(d: ParamDef | undefined, raw: string): { v?: number | string; err?: string } {
  const s = raw.trim();
  if (!s) return {};
  if (d?.text) return { v: s };
  if (d?.options?.length) return { v: isFinite(Number(s)) && s !== '' ? Number(s) : s };
  const r = readNum(s, d?.unit === 'Ω' ? 'Ohm' : d?.unit ?? '');
  if (r.err) {
    const plain = parseEng(s);
    // units the inspector writes differently ("°", "A/A") are not worth refusing when the number reads
    if (isFinite(plain)) return { v: plain };
    return { err: r.err };
  }
  return { v: r.v };
}

/* ------------------------------------------------------------ build */
const MANAGED = new Set(['bspart', 'kind', 'identity', 'package', 'electrical', 'noise', 'thermal', 'curves', 'model', 'provenance', 'symbol']);

function quantity(f: TField, fv: FieldVal, nums: Partial<Record<Col, number>>): Record<string, unknown> {
  const { source: xsrc, ...xrest } = (fv.extra ?? {}) as { source?: Record<string, unknown> };
  const q: Record<string, unknown> = { ...nums, unit: f.unit };
  const conds: Record<string, number> = {};
  for (const [k, s] of Object.entries(fv.cond ?? {})) { const r = readNum(s, condUnit(k)); if (r.v !== undefined && isFinite(r.v)) conds[k] = r.v; }
  if (Object.keys(conds).length) q.conditions = conds;
  const src: Record<string, unknown> = { ...(xsrc && typeof xsrc === 'object' ? xsrc : {}) };
  delete src.page;
  if (fv.page && /^[1-9]\d*$/.test(fv.page.trim())) src.page = Number(fv.page.trim());
  if (Object.keys(src).length) q.source = src;
  return { ...xrest, ...q };
}

export function buildBspart(st: WizState, t: Template | undefined): Record<string, unknown> {
  const o = st.orig && typeof st.orig === 'object' ? st.orig : {};
  const out: Record<string, unknown> = { bspart: typeof o.bspart === 'string' && /^1\./.test(o.bspart) ? o.bspart : '1.0', kind: t?.kind ?? o.kind ?? '' };
  // identity: the wizard's fields over the imported ones (aliases, tags, lifecycle stay)
  const id: Record<string, unknown> = { ...(o.identity && typeof o.identity === 'object' ? o.identity : {}) };
  const I = st.identity;
  const setId = (k: string, v: string) => { if (v.trim()) id[k] = v.trim(); else delete id[k]; };
  id.mpn = I.mpn.trim();
  setId('manufacturer', I.manufacturer); setId('family', I.family); setId('description', I.description);
  // the device variant lives where the file had it (identity, model.live, or both for a new part)
  const idHad = typeof o.identity?.variant === 'string', liveHad = typeof o.model?.live?.variant === 'string';
  const variantInId = !st.orig || idHad || !liveHad, variantInLive = !st.orig || liveHad || !idHad;
  if (variantInId) setId('variant', I.variant); else delete id.variant;
  setId('function', I.function); setId('polarity', I.polarity); setId('topology', I.topology); setId('color', I.color);
  out.identity = id;
  const pkg: Record<string, unknown> = { ...(o.package && typeof o.package === 'object' ? o.package : {}) };
  delete pkg.pins; delete pkg.fields; delete pkg.name;
  if (st.pkg.name.trim()) pkg.name = st.pkg.name.trim();
  pkg.mounting = st.pkg.mounting;
  if (st.pkg.pins.length) pkg.pins = st.pkg.pins.map(p => ({ number: p.number.trim(), name: p.name.trim(), ...(p.function ? { function: p.function } : {}) }));
  // sections: the template's fields from the wizard; keys the template does not know are kept from the imported part
  const keys = new Set((t?.fields ?? []).map(f => f.key));
  const keep = (sec: any) => Object.fromEntries(Object.entries(sec && typeof sec === 'object' ? sec : {}).filter(([k]) => !keys.has(k)));
  const sections: Record<string, Record<string, unknown>> = { electrical: keep(o.electrical), noise: keep(o.noise), thermal: keep(o.thermal), package: keep(o.package?.fields) };
  for (const f of t?.fields ?? []) {
    const nums = fieldNumbers(f, st);
    const kept = (st.values[f.key]?.extra ?? {}) as Record<string, unknown>;
    if (!Object.keys(nums).length && !['min', 'typ', 'max'].some(c => typeof kept[c] === 'number')) continue;
    sections[sectionOf(f.group)][f.key] = quantity(f, st.values[f.key] ?? {}, nums);
  }
  if (Object.keys(sections.package).length) pkg.fields = sections.package;
  out.package = pkg;
  for (const s of ['electrical', 'noise', 'thermal'] as const) if (Object.keys(sections[s]).length) out[s] = sections[s];
  const curves: Record<string, unknown> = Object.fromEntries(Object.entries(o.curves && typeof o.curves === 'object' ? o.curves : {}).filter(([k]) => !(t?.curves ?? []).some(c => c.key === k)));
  let newCurveKeys = false;
  for (const c of t?.curves ?? []) {
    const doc = st.curves[c.key];
    if (!doc) continue;
    const chk = checkCurve(doc, c.x_unit, c.y_unit, defaultXScale(c));
    // points the grid cannot read are left out here (the Checks card names them); duplicates of x keep the first
    const pts = chk.points.filter((p, i, a) => i === 0 || p[0] > a[i - 1][0]);
    if (!pts.length) continue;
    const prev = o.curves?.[c.key] && typeof o.curves[c.key] === 'object' ? o.curves[c.key] : {};
    const q: Record<string, unknown> = { ...prev, x: c.x, x_unit: c.x_unit, y_unit: c.y_unit, points: pts };
    for (const k of ['x_scale', 'y_scale', 'digitized', 'note', 'conditions', 'unverified']) delete q[k];
    if (doc.xScale && doc.xScale !== defaultXScale(c)) { q.x_scale = doc.xScale; newCurveKeys = true; }
    if (doc.yScale && doc.yScale !== 'lin') { q.y_scale = doc.yScale; newCurveKeys = true; }
    if (doc.digitized) { q.digitized = true; newCurveKeys = true; }
    if (doc.note.trim()) { q.note = doc.note.trim(); newCurveKeys = true; }
    if (doc.unverified) q.unverified = true;
    const conds: Record<string, number> = {};
    for (const [k, s2] of Object.entries(doc.cond)) { const r = readNum(s2, condUnit(k)); if (r.v !== undefined && isFinite(r.v)) conds[k] = r.v; }
    if (Object.keys(conds).length) q.conditions = conds;
    const src: Record<string, unknown> = { ...(q.source && typeof q.source === 'object' ? q.source as Record<string, unknown> : {}) };
    delete src.page;
    if (/^[1-9]\d*$/.test(doc.page.trim())) src.page = Number(doc.page.trim());
    if (Object.keys(src).length) q.source = src; else delete q.source;
    curves[c.key] = q;
  }
  if (Object.keys(curves).length) out.curves = curves;
  if (newCurveKeys && out.bspart === '1.0') out.bspart = '1.1';
  // model: live (device for "Any device", variant, parameters typed on the model step) and the vendor SPICE file
  const model: Record<string, unknown> = {};
  const live: Record<string, unknown> = {};
  if (isGeneric(t) && st.device) live.device = st.device;
  if (I.variant.trim() && variantInLive) live.variant = I.variant.trim();
  if (st.orig && o.kind === t?.kind && !isGeneric(t) && typeof o.model?.live?.device === 'string') live.device = o.model.live.device;
  // a file that mapped device pins to package pins keeps doing so: written from the pin functions of the table
  if (st.orig && o.kind === t?.kind && o.model?.live?.pins && typeof o.model.live.pins === 'object') {
    const map: Record<string, string | string[]> = {};
    for (const pr of st.pkg.pins) {
      const fn = pr.function.trim();
      if (!fn || fn === 'nc' || fn === 'other' || !pr.number.trim()) continue;
      const cur = map[fn];
      map[fn] = cur === undefined ? pr.number.trim() : Array.isArray(cur) ? [...cur, pr.number.trim()] : [cur, pr.number.trim()];
    }
    if (Object.keys(map).length) live.pins = map;
  }
  const p: Record<string, unknown> = {};
  // a number where the text reads as one ("4.7k", "2.2 µF"), else the text (a colour, a logic family, firmware)
  for (const [k, raw] of Object.entries(st.live)) {
    const s = raw.trim();
    if (!s) continue;
    const n = parseEng(s);
    p[k] = isFinite(n) ? n : s;
  }
  if (Object.keys(p).length) live.p = p;
  if (Object.keys(live).length) model.live = live;
  if (st.spice.file.trim()) {
    model.spice = {
      file: st.spice.file.trim(), dialect: st.spice.dialect,
      ...(st.spice.subckt.trim() ? { name: st.spice.subckt.trim(), type: 'subckt' } : {}),
      ...(st.spice.pins.some(x => x.trim()) ? { pins: st.spice.pins.map(x => x.trim()) } : {}),
      ...(st.spice.encrypted ? { encrypted: true } : {}),
    };
  }
  if (Object.keys(model).length) out.model = model;
  const prev = o.provenance && typeof o.provenance === 'object' ? o.provenance : {};
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const prov: Record<string, unknown> = { ...prev, author: prev.author || 'BetterSPICE Part Wizard', created: prev.created || now, tool: 'BetterSPICE Part Wizard' };
  if (prev.created) prov.modified = now;
  const ds = { ...(prev.datasheet && typeof prev.datasheet === 'object' ? prev.datasheet : {}) } as Record<string, unknown>;
  if (I.datasheetUrl.trim()) ds.url = I.datasheetUrl.trim(); else delete ds.url;
  if (I.datasheetFile.trim()) ds.file = I.datasheetFile.trim(); else delete ds.file;
  if (Object.keys(ds).length) prov.datasheet = ds; else delete prov.datasheet;
  out.provenance = prov;
  if (st.symbol) { const { bssym: _v, ...section } = st.symbol as any; out.symbol = section; }
  // anything else the imported part carried (a later minor version's sections) goes back unchanged
  for (const [k, v] of Object.entries(o)) if (!MANAGED.has(k)) out[k] = v;
  return out;
}

/* ------------------------------------------------------------ import (edit an existing part) */
/** Wizard state from a .bspart: every field the wizard edits, the rest kept in `orig` and written back on save. Throws
 *  with the reason when the file is not a part the wizard can open. */
export function bspartToWiz(bs: any, templates: Template[], editing: WizState['editing'] = null): WizState {
  if (!bs || typeof bs !== 'object' || Array.isArray(bs)) throw new Error('not a .bspart: expected a JSON object');
  if (typeof bs.bspart !== 'string' || !/^1\./.test(bs.bspart)) throw new Error(`bspart: version ${JSON.stringify(bs.bspart)} is not supported. The wizard reads 1.x`);
  const t = templates.find(x => x.kind === bs.kind);
  if (!t) throw new Error(`kind: ${JSON.stringify(bs.kind)} is not a part type this build knows`);
  const id = bs.identity && typeof bs.identity === 'object' ? bs.identity : {};
  const values: Record<string, FieldVal> = {};
  const secs = [bs.electrical, bs.noise, bs.thermal, bs.package?.fields];
  for (const f of t.fields) {
    const q = secs.map(s => (s && typeof s === 'object' ? s[f.key] : undefined)).find(x => x !== undefined);
    if (q === undefined) continue;
    if (typeof q !== 'number' && (!q || typeof q !== 'object')) continue;
    const qo: any = typeof q === 'number' ? { typ: q } : q;
    const fv: FieldVal = {};
    // a column the template does not show (a typ on a max-only field) stays in the file as it was: it is kept in `extra`
    // and written back, never moved to another column (that would change what the number means)
    const hidden: Record<string, number> = {};
    for (const c of ['min', 'typ', 'max'] as const) if (typeof qo[c] === 'number') { if (f.columns.includes(c)) fv[c] = numText(qo[c]); else hidden[c] = qo[c]; }
    if (qo.conditions && typeof qo.conditions === 'object') fv.cond = Object.fromEntries(Object.entries(qo.conditions).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, numText(v as number)]));
    if (qo.source && typeof qo.source.page === 'number') fv.page = String(qo.source.page);
    const { min: _a, typ: _b, max: _c, unit: _u, conditions: _d, ...rest } = qo;
    if (rest.source && typeof rest.source === 'object') { const { page: _p, ...src } = rest.source; if (Object.keys(src).length) rest.source = src; else delete rest.source; }
    Object.assign(rest, hidden);
    if (Object.keys(rest).length) fv.extra = rest;
    values[f.key] = fv;
  }
  const live = bs.model?.live && typeof bs.model.live === 'object' ? bs.model.live : {};
  const pins: PinRow[] = (Array.isArray(bs.package?.pins) ? bs.package.pins : []).filter((p: any) => p && typeof p === 'object')
    .map((p: any) => ({ number: String(p.number ?? ''), name: String(p.name ?? ''), function: p.function ? String(p.function) : '' }));
  // model.live.pins (device pin -> package pin) become pin functions, which the wizard edits
  if (live.pins && typeof live.pins === 'object') for (const [dev, num] of Object.entries(live.pins)) for (const n of (Array.isArray(num) ? num : [num]).map(String)) { const r = pins.find(p => p.number === n); if (r) r.function = nf(dev); }
  const sp = bs.model?.spice && typeof bs.model.spice === 'object' ? bs.model.spice : null;
  const curves: Record<string, CurveDoc> = {};
  for (const c of t.curves ?? []) {
    const q = bs.curves?.[c.key];
    if (!q || typeof q !== 'object' || !Array.isArray(q.points)) continue;
    const doc = emptyCurve();
    doc.rows = pointsToRows(q.points.filter((p: any) => Array.isArray(p) && p.length >= 2 && isFinite(p[0]) && isFinite(p[1])).map((p: number[]) => [p[0], p[1]] as [number, number]), 12);
    if (q.x_scale === 'lin' || q.x_scale === 'log') doc.xScale = q.x_scale;
    if (q.y_scale === 'lin' || q.y_scale === 'log') doc.yScale = q.y_scale;
    doc.digitized = !!q.digitized; doc.unverified = !!q.unverified; doc.note = typeof q.note === 'string' ? q.note : '';
    if (q.conditions && typeof q.conditions === 'object') doc.cond = Object.fromEntries(Object.entries(q.conditions).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, numText(v as number)]));
    if (q.source && typeof q.source.page === 'number') doc.page = String(q.source.page);
    curves[c.key] = doc;
  }
  const ds = bs.provenance?.datasheet ?? {};
  // the stored state keeps model.live.pins out: the functions now carry the mapping
  const orig = structuredClone(bs);
  return normalize({
    step: 1, template: t.kind,
    identity: { mpn: id.mpn ?? '', manufacturer: id.manufacturer ?? '', family: id.family ?? '', description: id.description ?? '', datasheetUrl: ds.url ?? '', datasheetFile: ds.file ?? '',
      variant: live.variant ?? id.variant ?? '', function: id.function ?? '', polarity: id.polarity ?? '', topology: id.topology ?? '', color: id.color ?? '' },
    device: typeof live.device === 'string' && t.kind === GENERIC ? live.device : '',
    values,
    live: Object.fromEntries(Object.entries(live.p && typeof live.p === 'object' ? live.p : {}).map(([k, v]) => [k, typeof v === 'number' ? numText(v) : String(v)])),
    pkg: { name: bs.package?.name ?? '', mounting: bs.package?.mounting ?? 'smd', pins },
    spice: sp ? { file: sp.file ?? '', dialect: sp.dialect ?? 'spice3', subckt: sp.name ?? sp.subckt ?? '', encrypted: !!sp.encrypted, pins: Array.isArray(sp.pins) ? sp.pins.map(String) : [], nodes: [], found: [] } : undefined,
    curves,
    symbol: bs.symbol && typeof bs.symbol === 'object' ? { ...bs.symbol, id: bs.symbol.id || String(id.mpn ?? 'part').toLowerCase().replace(/[^a-z0-9._-]+/g, '-') } : null,
    editing, orig,
  });
}

/* ------------------------------------------------------------ whole-part checks */
export interface Check { level: 'ok' | 'warn' | 'error'; text: string; step?: number }

export function stepOfField(f: TField): number {
  const s = sectionOf(f.group);
  return s === 'thermal' ? 4 : s === 'package' ? 3 : 2;
}

export function runChecks(st: WizState, t: Template | undefined): Check[] {
  const out: Check[] = [];
  if (!t) return [{ level: 'error', text: 'Choose a part type on step 1.', step: 0 }];
  if (isGeneric(t) && !st.device) out.push({ level: 'error', text: 'Any device: choose the device type the part simulates as (step 1).', step: 0 });
  if (!st.identity.mpn.trim()) out.push({ level: 'error', text: 'Part number (MPN) is required.', step: 1 });
  let fieldErr = 0;
  for (const f of t.fields) for (const i of fieldIssues(f, st)) if (i.level === 'error') { fieldErr++; out.push({ level: 'error', text: `${f.label}: ${i.text}`, step: stepOfField(f) }); }
  for (const ci of crossIssues(t, st)) out.push({ level: ci.level, text: ci.text, step: stepOfField(t.fields.find(x => x.key === ci.keys[0])!) });
  if (!fieldErr && t.fields.length) out.push({ level: 'ok', text: 'Every value is a number in its unit, inside its range, with min ≤ typ ≤ max' });
  const g = (k: string, c: Col) => { const f = t.fields.find(x => x.key === k); return f ? fieldNumbers(f, st)[c] : undefined; };
  if (t.kind === 'regulator.ldo') {
    const vinMin = g('vin', 'min'), vout = g('vout', 'typ') ?? g('vout', 'max'), vdo = g('vdo', 'max') ?? g('vdo', 'typ');
    if (vinMin !== undefined && vout !== undefined && vdo !== undefined) {
      out.push(vinMin - vout >= vdo ? { level: 'ok', text: `Dropout below V_IN min minus V_OUT (${eng(vinMin - vout, 'V')}): OK` }
        : { level: 'warn', text: `V_IN min − V_OUT = ${eng(vinMin - vout, 'V')} is below the dropout ${eng(vdo, 'V')}: the output will sag at minimum input.`, step: 2 });
    }
  }
  // curves
  for (const c of t.curves ?? []) {
    const doc = st.curves[c.key];
    if (!doc) continue;
    for (const i of checkCurve(doc, c.x_unit, c.y_unit, defaultXScale(c)).issues) out.push({ level: i.level, text: `${c.label}: ${i.text}`, step: STEP.curves });
    if (doc.page.trim() && !/^[1-9]\d*$/.test(doc.page.trim())) out.push({ level: 'error', text: `${c.label}: datasheet page "${doc.page}" must be a whole number from 1`, step: STEP.curves });
    for (const [k, v] of Object.entries(doc.cond)) { const r = readNum(v, condUnit(k)); if (r.err) out.push({ level: 'error', text: `${c.label}: condition ${k}: ${r.err}`, step: STEP.curves }); }
  }
  // model parameters typed on the model step
  const r = resolve(st, t);
  const defs = liveDefs(r);
  for (const [k, raw] of Object.entries(st.live)) {
    const lv = liveValue(defs.find(d => d.key === k || d.canon === k), raw);
    if (lv.err) out.push({ level: 'error', text: `Model parameter ${k}: ${lv.err}`, step: isGeneric(t) ? STEP.electrical : STEP.model });
  }
  // pins
  const pins = st.pkg.pins;
  const devPins = r.pins;
  if (pins.length) {
    const empty = pins.findIndex(p => !p.number.trim());
    if (empty >= 0) out.push({ level: 'error', text: `Pin row ${empty + 1} has no pin number.`, step: 3 });
    const nums = pins.map(p => p.number.trim());
    const dups = [...new Set(nums.filter((n, i) => n && nums.indexOf(n) !== i))];
    for (const d of dups) out.push({ level: 'error', text: `Pin number "${d}" is used twice. Every package pin needs its own number.`, step: 3 });
    const unassigned = pins.filter(p => !p.function);
    if (unassigned.length) out.push({ level: 'warn', text: `Pin ${unassigned.map(p => p.number || '?').join(', ')} has no function: pick its device pin, or "nc" when it is not connected.`, step: 3 });
    const missing = devPins.filter(dp => !pins.some(p => nf(p.function) === dp));
    if (missing.length) out.push({ level: st.symbol ? 'error' : 'warn', text: `No package pin is mapped to the device pin${missing.length > 1 ? 's' : ''} ${missing.join(', ')}${st.symbol ? ' (the custom symbol needs every one)' : ''}.`, step: 3 });
    else if (devPins.length) out.push({ level: 'ok', text: `Every device pin (${devPins.join(', ')}) has a package pin` });
    const tied = devPins.filter(dp => pins.filter(p => nf(p.function) === dp).length > 1);
    if (tied.length) out.push({ level: 'warn', text: `Several package pins share ${tied.join(', ')}: they are tied together in the model (fine for four source pins, but for a dual part map one unit and mark the other unit's pins nc).`, step: 3 });
    const extra = [...new Set(pins.map(p => nf(p.function)).filter(f => f && f !== 'nc' && f !== 'other' && devPins.length && !devPins.includes(f)))];
    if (extra.length) out.push({ level: 'warn', text: `${extra.join(', ')} ${extra.length > 1 ? 'are not pins' : 'is not a pin'} of the ${r.type ?? 'device'} model: kept in the file, left open in the simulation.`, step: 3 });
    const pre = findPackage(st.pkg.name);
    if (pre && pre.pins !== pins.length) out.push({ level: 'warn', text: `${pre.name} has ${pre.pins} pins${pre.note ? ` (${pre.note})` : ''}, but the pin table lists ${pins.length}.`, step: 3 });
    if (pre && !packagesFor(t.kind, r.type ?? st.device, templates.value).some(p => p.name === pre.name)) out.push({ level: 'warn', text: `${pre.name} is not a usual package for ${/^[aeiou]/i.test(t.label) ? 'an' : 'a'} ${t.label.split('·').pop()!.trim()}: check the datasheet.`, step: 3 });
  } else out.push({ level: 'warn', text: 'No package pins yet: add them on step 4 (or pick a package).', step: 3 });
  // symbol
  if (st.symbol) {
    const a = auditSymbol(st.symbol, pins.map(p => p.number.trim()).filter(Boolean));
    for (const e of a.errors.slice(0, 3)) out.push({ level: 'error', text: `Symbol: ${e}`, step: 3 });
    const s = symbolSync(st.symbol, pins, devPins);
    if (s.missingOnSymbol.length) out.push({ level: 'warn', text: `Pin ${s.missingOnSymbol.join(', ')} is in the pin table but not on the symbol: press "Sync symbol".`, step: 3 });
    if (s.renamed.length) out.push({ level: 'warn', text: `Symbol pin ${s.renamed.join(', ')} has another name than the pin table: press "Sync symbol".`, step: 3 });
  }
  // SPICE model
  if (st.spice.file.trim()) {
    if (!st.spice.subckt.trim()) out.push({ level: 'warn', text: 'SPICE model: give the .SUBCKT name (or attach the file so the wizard reads it).', step: STEP.model });
    const nodes = st.spice.nodes.length || st.spice.pins.length;
    const mapped = st.spice.pins.filter(x => x.trim());
    if (st.spice.nodes.length && mapped.length !== st.spice.nodes.length) out.push({ level: 'error', text: `SPICE model: ${st.spice.nodes.length - mapped.length} of ${st.spice.nodes.length} subcircuit nodes have no package pin.`, step: STEP.model });
    const bad = mapped.filter(x => !pins.some(p => p.number.trim() === x));
    if (bad.length) out.push({ level: 'error', text: `SPICE model: node mapped to package pin ${bad.join(', ')}, which the pin table does not have.`, step: STEP.model });
    else if (nodes && mapped.length) out.push({ level: 'ok', text: `SPICE model nodes mapped to package pins (${mapped.join(', ')})` });
  }
  // the same load the library does: a part that passes here loads back
  if (st.identity.mpn.trim() && !(isGeneric(t) && !st.device)) {
    try { bspartToDraft(buildBspart(st, t)); out.push({ level: 'ok', text: 'Loads back into the library as it will be saved' }); }
    catch (e) { out.push({ level: 'error', text: `The saved file would not load: ${e instanceof Error ? e.message : e}`, step: st.symbol ? STEP.pins : STEP.save }); }
  }
  return out;
}

/** Steps with an error (for the step tabs). */
export function stepErrors(checks: Check[]): Set<number> { return new Set(checks.filter(c => c.level === 'error' && c.step !== undefined).map(c => c.step!)); }

/** Pretty JSON for the preview. */
export function toJson(o: unknown) { return JSON.stringify(o, null, 2); }

/* ------------------------------------------------------------ which fields the model reads */
const useCache = new Map<string, Set<string> | null>();
const SAMPLE_UNIT: Record<string, number> = { V: 5, A: 0.01, Hz: 1000, C: 25, Ohm: 1000, F: 1e-9, s: 1e-6, W: 1, H: 1e-3 };
/** Fields of a template whose value changes the live model (the same loader as a placed part: editor/bspart.ts). Found
 *  by changing each field and each test condition in turn on a sample part and comparing the model parameters. The rest
 *  are stored in the file and shown in the part's data, but nothing in the simulation reads them. null = not known. */
export function modelUse(t: Template): Set<string> | null {
  if (useCache.has(t.kind)) return useCache.get(t.kind)!;
  let out: Set<string> | null = null;
  try {
    const val = (f: TField) => {
      const [lo, hi] = f.range ?? [0, 1];
      return lo > 0 && hi / lo > 100 ? Math.sqrt(lo * hi) : (lo + hi) / 2 || 1;
    };
    const condV = (k: string) => SAMPLE_UNIT[condUnit(k)] ?? 1;
    const make = (over: { key: string; cond?: string } | null) => {
      const sec: Record<string, Record<string, unknown>> = { electrical: {}, noise: {}, thermal: {}, package: {} };
      for (const f of t.fields) {
        const bump = over && over.key === f.key && !over.cond ? 1.37 : 1;
        const q: Record<string, unknown> = { typ: Math.min(f.range?.[1] ?? Infinity, val(f) * bump), unit: f.unit };
        if (bump !== 1 && (q.typ as number) === (f.range?.[1] ?? Infinity)) q.typ = val(f) / 1.37;
        if (f.conditions?.length) q.conditions = Object.fromEntries(f.conditions.map(c => [c, condV(c) * (over && over.key === f.key && over.cond === c ? 1.37 : 1)]));
        sec[sectionOf(f.group)][f.key] = q;
      }
      const pins = (t.pins ?? []).map((fn, i) => ({ number: String(i + 1), name: fn, function: fn }));
      return { bspart: '1.0', kind: t.kind, identity: { mpn: 'probe', ...(t.kind === 'logic.gate' ? { function: 'nand' } : {}) }, package: { pins, fields: sec.package }, electrical: sec.electrical, noise: sec.noise, thermal: sec.thermal };
    };
    const base = JSON.stringify(liveMapping(make(null)).p);
    const used = new Set<string>();
    for (const f of t.fields) {
      const tryOne = (o: { key: string; cond?: string }) => { try { return JSON.stringify(liveMapping(make(o)).p) !== base; } catch { return true; } };
      if (tryOne({ key: f.key }) || (f.conditions ?? []).some(c => tryOne({ key: f.key, cond: c }))) used.add(f.key);
    }
    out = used;
  } catch { out = null; }
  useCache.set(t.kind, out);
  return out;
}
/** Thermal keys the live view reads for the junction temperature (docs/BSPART.md section 7). */
export const THERMAL_USED = new Set(['theta_ja', 'tj_max']);

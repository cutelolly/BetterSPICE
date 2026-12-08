// Pin layouts: the single source of truth for where every pin of every type sits (local grid units, rotation 0,
// pin order per docs/DEVICES.md). docs/SYMBOLS.md is generated from this table (dev.html?symdoc=1).
import type { Pt } from '../../engine/types';
import { icLayout, type IcPin, type IcSpec, type Side } from './iclayout';
import * as extMod from './ext-pins';

export type PinDef =
  /** two-pin stretchable part: pins anywhere on one grid axis, >= 2 units apart; body centred between them */
  | { kind: 'two'; names: [string, string]; vertical: boolean }
  /** fixed layout per variant ('*' = any variant without its own entry) */
  | { kind: 'fixed'; variants: Record<string, [string, number, number][]> }
  /** generic IC box built from a pin table (see iclayout.ts) */
  | { kind: 'ic'; spec: (variant?: string, params?: Record<string, any>) => IcSpec; note?: string }
  /** pins generated from the part's parameters: [name, x, y] per pin (xfmr_wdg: windings and taps) */
  | { kind: 'gen'; table: (params?: Record<string, any>) => [string, number, number][]; note?: string };

const two = (a: string, b: string, vertical = false): PinDef => ({ kind: 'two', names: [a, b], vertical });
const fixed = (variants: Record<string, [string, number, number][]>): PinDef => ({ kind: 'fixed', variants });
const ic = (spec: (variant?: string, params?: Record<string, any>) => IcSpec, note?: string): PinDef => ({ kind: 'ic', spec, note });
/** "VIN:l GND:b FB:l" -> pin table */
// a token without a known side ("IN OUT GND", "a:x") goes on the left: it threw "Cannot read properties of undefined
// (reading 'push')" in the layout, so an agent's or a hand-written pinout was refused with that message
export function pt(s: string): IcPin[] { return s.trim().split(/\s+/).filter(Boolean).map(t => { const i = t.lastIndexOf(':'); const side = i >= 0 ? t.slice(i + 1).toLowerCase() : ''; return /^[lrtb]$/.test(side) ? { name: t.slice(0, i), side: side as Side } : { name: t, side: 'l' as Side }; }); }
export const intP = (p: Record<string, any> | undefined, k: string, d: number) => Math.max(0, Math.min(16, Math.round(Number(p?.[k] ?? d)) || 0));
const nPins = (n: number, name: string, side: Side): IcPin[] => Array.from({ length: n }, (_, k) => ({ name: name + k, side }));

const OP3: [string, number, number][] = [['in+', -3, 1], ['in−', -3, -1], ['out', 3, 0]];
const OP5: [string, number, number][] = [...OP3, ['v+', 0, -2], ['v−', 0, 2]];
const CBE = (c: string, b: string, e: string): [string, number, number][] => [[c, 1, -2], [b, -2, 0], [e, 1, 2]];
const GATE2 = fixed({ '*': [['in1', -3, -1], ['in2', -3, 1], ['out', 3, 0]] });

/** xfmr_wdg pins (editor/xfmr.ts has the definition): one pin per terminal of every winding, in winding order. The left
 *  windings are stacked down the left edge (x = -3), the others down the right (x = 3), terminals two grid units apart,
 *  both sides hanging from the same top row (so a tap added lower down moves nothing above it). Kept here, import-free, so the example tools load this file on its own. */
export interface XfmrTerm { name: string; w: number; k: number; side: 'l' | 'r'; x: number; y: number }
export function xfmrLayout(ws: { pins: string[]; side?: string }[]): XfmrTerm[] {
  const sideOf = (w: { side?: string }, j: number): 'l' | 'r' => (w.side === 'l' || w.side === 'r' ? w.side : j === 0 ? 'l' : 'r');
  const slots: Record<'l' | 'r', XfmrTerm[]> = { l: [], r: [] };
  const all: XfmrTerm[] = [];
  ws.forEach((w, j) => w.pins.forEach((name, k) => { const side = sideOf(w, j); const t: XfmrTerm = { name, w: j, k, side, x: side === 'l' ? -3 : 3, y: 0 }; slots[side].push(t); all.push(t); }));
  for (const s of ['l', 'r'] as const) slots[s].forEach((t, i) => { t.y = 2 * i; });
  return all;
}
function xfmrTable(p?: Record<string, any>): [string, number, number][] {
  const raw = Array.isArray(p?.windings) && p.windings.length ? p.windings : [{ pins: ['P1', 'P2'], turns: [20], side: 'l' }, { pins: ['S1', 'S2'], turns: [20], side: 'r' }];
  const ws: { pins: string[]; side?: string }[] = [];
  raw.forEach((w: any, j: number) => {
    if (!w || typeof w !== 'object') return;
    const n = Array.isArray(w.turns) ? w.turns.length : 1;
    const pins: string[] = Array.isArray(w.pins) ? w.pins.map((x: unknown) => String(x)) : [];
    while (pins.length < n + 1) pins.push(`W${j + 1}_${pins.length + 1}`);
    pins.length = n + 1;
    ws.push({ pins, side: w.side });
  });
  return xfmrLayout(ws).map(t => [t.name, t.x, t.y]);
}

export const REG_TITLE: Record<string, string> = { ldo: 'LDO', buck: 'BUCK', boost: 'BOOST', buckboost: 'BUCK-BOOST', chargepump: 'Q-PUMP', iso: 'ISO', ref: 'REF' };

/** The layout a placed part is drawn with. Parts that gained pins keep their older form when a file holds it: a 3-pin
 *  isolated DC/DC (`reg` kind iso: one ground for both sides) draws as `iso_1g`, a 4-pin isolated gate driver as
 *  `isolated_1g` (the `low` pins). New parts get the form with two grounds (DEVICES.md, docs/SYMBOLS.md). */
export function layoutVariant(type: string, variant: string | undefined, p: Record<string, any> | undefined, nPins: number): string | undefined {
  if (type === 'reg' && nPins === 3 && (variant || p?.kind) === 'iso') return 'iso_1g';
  if (type === 'gatedrv' && nPins === 4 && variant === 'isolated') return 'isolated_1g';
  return variant;
}
/** layoutVariant of a part. */
export const partLayoutVariant = (part: { type: string; variant?: string; p?: Record<string, any>; pins?: unknown[] }) =>
  layoutVariant(part.type, part.variant, part.p, Array.isArray(part.pins) ? part.pins.length : 0);

/** Base info (name, prefix, family, params, variants) for extension types, if the extension provides it. */
export const EXT_BASE: Record<string, any> = extMod.EXT_BASE || {};

const POLYV = (ctl: string): Record<string, [string, number, number][]> => {
  const v: Record<string, [string, number, number][]> = {};
  for (const n of [2, 3, 4]) {
    const ys = [...Array.from({ length: n }, (_, k) => k - n), ...Array.from({ length: n }, (_, k) => k + 1)];
    v[`poly${n}`] = [['+', 0, -(n + 1)], ['−', 0, n + 1], ...ys.flatMap((y, k): [string, number, number][] => [[`${ctl}${(k >> 1) + 1}${k % 2 ? '−' : '+'}`, -2, y]])];
  }
  return v;
};
export const PINS: Record<string, PinDef> = {
  res: two('a', 'b'), cap: two('a', 'b'), ind: two('a', 'b'), wireseg: two('a', 'b'), switch: two('a', 'b'), fuse: two('a', 'b'),
  pot: fixed({ '*': [['a', -2, 0], ['b', 2, 0], ['wiper', 0, -2]] }),
  xfmr: fixed({ '*': [['p1', -2, -2], ['p2', -2, 2], ['s1', 2, -2], ['s2', 2, 2]] }),
  xfmr_wdg: { kind: 'gen', table: xfmrTable, note: 'one pin per terminal of every winding (p.windings), the left windings down the left edge, the others down the right' },
  vswitch: fixed({ '*': [['a', -2, 0], ['b', 2, 0], ['c+', -1, 2], ['c−', 1, 2]] }),
  vdc: two('+', '−', true), vsin: two('+', '−', true), vpulse: two('+', '−', true), vpwl: two('+', '−', true),
  idc: two('+', '−', true), isin: two('+', '−', true), battery: two('+', '−', true),
  vfunc: two('+', '−', true), ifunc: two('+', '−', true), vsquare: two('+', '−', true),
  vcvs: fixed({ '*': [['+', 0, -2], ['−', 0, 2], ['c+', -2, -1], ['c−', -2, 1]], ...POLYV('c') }),
  vccs: fixed({ '*': [['+', 0, -2], ['−', 0, 2], ['c+', -2, -1], ['c−', -2, 1]], ...POLYV('c') }),
  ccvs: fixed({ '*': [['+', 0, -2], ['−', 0, 2], ['s+', -2, -1], ['s−', -2, 1]], ...POLYV('s') }),
  cccs: fixed({ '*': [['+', 0, -2], ['−', 0, 2], ['s+', -2, -1], ['s−', -2, 1]], ...POLYV('s') }),
  gnd: fixed({ '*': [['a', 0, 0]] }),
  diode: two('anode', 'cathode'), led: two('anode', 'cathode'),
  npn: fixed({ '*': CBE('c', 'b', 'e') }), pnp: fixed({ '*': CBE('c', 'b', 'e') }),
  nmos: fixed({ '*': CBE('d', 'g', 's'), '4pin': [...CBE('d', 'g', 's'), ['b', 2, 0]] }),
  pmos: fixed({ '*': CBE('d', 'g', 's'), '4pin': [...CBE('d', 'g', 's'), ['b', 2, 0]] }),
  njf: fixed({ '*': CBE('d', 'g', 's') }), pjf: fixed({ '*': CBE('d', 'g', 's') }),
  igbt: fixed({ '*': CBE('c', 'g', 'e') }),
  opamp: fixed({ '*': OP3, '3pin': OP3, '5pin': OP5, '8pin': [...OP5, ['null1', -1, 3], ['null2', 1, 2]], sd: [...OP5, ['en', 1, 2]] }),
  comparator: fixed({ '*': OP5 }),
  vref: fixed({ '*': [['out', 0, -2], ['gnd', 0, 2]], shunt: [['cathode', 0, -2], ['anode', 0, 2], ['ref', -2, 0]] }),
  timer555: ic(() => ({ title: '555', pins: pt('GND:b TRIG:l OUT:r RESET:t CTRL:b THR:l DIS:l VCC:t') })),
  // the isolated DC/DC (kind iso) has two grounds: input side IN, GND1 on the left, output side OUT, GND2 on the right
  // (GND2 is tied to GND1 only through r_iso in parallel with c_iso); iso_1g is the older 3-pin form (layoutVariant)
  reg: ic((v, p) => ((v || p?.kind) === 'iso'
    ? { title: 'ISO', pins: pt('IN:l OUT:r GND1:l GND2:r'), minW: 6 }
    : { title: v === 'iso_1g' ? 'ISO' : REG_TITLE[v || 'ldo'] || 'REG', pins: pt('IN:l OUT:r GND:b'), minW: 6 }),
  'title = variant (LDO, BUCK, BOOST, BUCK-BOOST, Q-PUMP, ISO, REF); BUCK-BOOST widens the box to 8, iso has IN, GND1 on the left and OUT, GND2 on the right (a 3-pin iso in a file keeps IN OUT GND)'),
  pwmgen: ic(() => ({ title: 'PWM', pins: pt('ctrl:l out:r gnd:b') })),
  ctrl: ic((_v, p) => ({ title: 'CTRL', glyph: 'code', pins: [...nPins(intP(p, 'inputs', 2), 'ain', 'l'), ...nPins(intP(p, 'outputs', 2), 'out', 'r'), { name: 'gnd', side: 'b' }] }), 'N = p.inputs, M = p.outputs'),
  pwmctl: ic((v, p) => ({ title: (v || 'vmode').toUpperCase().replace('_', ' '), pins: pt('VIN:l GND:b FB:l COMP:l CS:r GATE:r SS:l EN:l RT:l' + (p?.sync ? ' SW:r BOOT:r HO:r LO:r' : '')) }), 'p.sync = 1 appends SW, BOOT, HO, LO on the right'),
  // isolated: input side IN, VDD1, GND1, output side OUT between VDD2 and GND2 (GND2 tied to GND1 only through r_iso
  // in parallel with c_iso); isolated_1g is the older 4-pin form with one ground (layoutVariant)
  gatedrv: ic(v => (v === 'isolated'
    ? { title: 'ISO DRV', pins: pt('IN:l VDD1:t GND1:b OUT:r GND2:b VDD2:t') }
    : { title: 'DRV', pins: pt(v === 'half_bridge' ? 'HIN:l LIN:l VDD:t GND:b HO:r HS:r LO:r VB:t' : v === 'high_boot' ? 'IN:l VDD:t GND:b HO:r HS:r VB:t' : 'IN:l VDD:t GND:b OUT:r') }),
  'pins depend on the variant: low, high_boot, half_bridge, isolated (two grounds, a 4-pin isolated in a file keeps the low layout)'),
  ledctl: ic(() => ({ title: 'LED', pins: pt('VIN:l GND:b CS:r GATE:r DIM:l') })),
  chgctl: ic(() => ({ title: 'CHG', pins: pt('VIN:l BAT:r GND:b CS:r GATE:r') })),
  hbridge: ic(() => ({ title: 'H-BRIDGE', pins: pt('VM:t GND:b IN1:l IN2:l OUT1:r OUT2:r') })),
  supervisor: ic(() => ({ title: 'SUP', pins: pt('VIN:l GND:b OUT:r') })),
  adc: ic((_v, p) => ({ title: 'ADC', pins: [...pt('ain:l clk:l'), ...nPins(intP(p, 'bits', 8), 'd', 'r'), { name: 'gnd', side: 'b' }] }), 'n = p.bits data pins d0..d(n-1)'),
  dac: ic((_v, p) => ({ title: 'DAC', pins: [...nPins(intP(p, 'bits', 8), 'd', 'l'), ...pt('out:r gnd:b')] }), 'n = p.bits data pins d0..d(n-1)'),
  sh: ic(() => ({ title: 'S/H', pins: pt('in:l ctrl:l out:r gnd:b') })),
  vco: ic(() => ({ title: 'VCO', pins: pt('ctrl:l out:r gnd:b') })),
  pfd: ic(() => ({ title: 'PFD', pins: pt('ref:l fb:l up:r dn:r gnd:b') })),
  divider: ic(() => ({ title: '÷N', pins: pt('in:l out:r gnd:b') })),
  pid: ic(() => ({ title: 'PID', pins: pt('in:l sp:l out:r gnd:b') })),
  filter: ic(() => ({ title: 'FILTER', pins: pt('in:l out:r gnd:b') })),
  fsm: ic((_v, p) => ({ title: 'FSM', pins: [...nPins(intP(p, 'inputs', 2), 'in', 'l'), ...nPins(intP(p, 'outputs', 2), 'out', 'r'), { name: 'gnd', side: 'b' }] }), 'N = p.inputs, M = p.outputs'),
  lut: ic(() => ({ title: 'LUT', pins: pt('in:l out:r gnd:b') })),
  deadtime: ic(() => ({ title: 'DT', pins: pt('in:l outA:r outB:r gnd:b') })),
  softstart: ic(() => ({ title: 'SS', pins: pt('en:l out:r gnd:b') })),
  uvlo: ic(() => ({ title: 'UVLO', pins: pt('in:l out:r gnd:b') })),
  ocp: ic(() => ({ title: 'OCP', pins: pt('cs:l out:r gnd:b') })),
  not: fixed({ '*': [['in', -3, 0], ['out', 3, 0]] }),
  and: GATE2, or: GATE2, nand: GATE2, nor: GATE2, xor: GATE2,
  dff: ic(() => ({ title: 'D FF', pins: pt('D:l CLK:l Q:r QN:r') })),
  counter4: ic(() => ({ title: 'CTR4', pins: pt('CLK:l Q0:r Q1:r Q2:r Q3:r') })),
  // sequential parts (DEVICES.md): S and R are the asynchronous set and reset (active high, open = inactive)
  jkff: ic(() => ({ title: 'JK FF', pins: pt('J:l CLK:l K:l S:t R:b Q:r QN:r') })),
  tff: ic(() => ({ title: 'T FF', pins: pt('T:l CLK:l S:t R:b Q:r QN:r') })),
  dlatch: ic(() => ({ title: 'D LATCH', pins: pt('D:l EN:l Q:r QN:r') })),
  srlatch: ic(() => ({ title: 'SR LATCH', pins: pt('S:l R:l Q:r QN:r') })),
  // X: generic subcircuit / IC (pins from p.pinout "name:side ...", physics from the assigned model)
  subckt: ic((_v, p) => ({ title: String(p?.title || p?.model || 'X').slice(0, 12), pins: pt(String(p?.pinout || '1:l 2:l 3:r 4:r')) }), 'pins from p.pinout ("name:side ..."), title = p.title or p.model'),
  ...(extMod.EXT_PINS || {}),
};

const H2: Pt[] = [[-2, 0], [2, 0]];
const V2: Pt[] = [[0, -2], [0, 2]];

/** Local pin offsets (grid, rotation 0) for a type / variant / params. */
export function pinOffsets(type: string, variant?: string, params?: Record<string, any>): Pt[] {
  const d = PINS[type];
  if (!d) return H2;
  if (d.kind === 'two') return d.vertical ? V2 : H2;
  if (d.kind === 'fixed') return (d.variants[variant || '*'] || d.variants['*']).map(([, x, y]) => [x, y] as Pt);
  if (d.kind === 'gen') return d.table(params).map(([, x, y]) => [x, y] as Pt);
  return icLayout(d.spec(variant, params)).pins;
}
export function pinNames(type: string, variant?: string, params?: Record<string, any>): string[] {
  const d = PINS[type];
  if (!d) return ['a', 'b'];
  if (d.kind === 'two') return d.names.slice();
  if (d.kind === 'fixed') return (d.variants[variant || '*'] || d.variants['*']).map(([n]) => n);
  if (d.kind === 'gen') return d.table(params).map(([n]) => n);
  return d.spec(variant, params).pins.map(p => p.name);
}

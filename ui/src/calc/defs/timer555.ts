// 555 timer: astable (f, duty, times, the diode trick for duty under 50 %) and monostable (pulse width).
// Equations of the NE555 datasheet (TI SLFS022, Astable and Monostable operation):
//   astable   f = 1.44 / ((RA + 2 RB) C), t_high = 0.693 (RA + RB) C, t_low = 0.693 RB C
//   monostable t = 1.1 R C
// With a diode across RB the capacitor charges through RA alone: t_high = 0.693 RA C, t_low = 0.693 RB C.
import { register, type CalcDef, type CalcOpen, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import { placePins, defaultVariant } from '../../editor/symbols/catalog';
import type { Op } from '../../editor/docops';
import { defaults555 } from '../adv/timer555/data';
import { trf } from '@/i18n/tr';

type Pt = [number, number];
const LN2 = Math.LN2;
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function fmt(v: number, unit = ''): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + unit;
  const a = Math.abs(v);
  const [m, p] = PREFIX.find(([k]) => a >= k * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(v / m).toPrecision(3)} ${p}${unit}`;
}

/** The timing of the astable: charge time through RA + RB (or RA alone with the diode), discharge through RB. */
export function astable(ra: number, rb: number, c: number, diode: boolean, vcc = 5, vd = 0) {
  // the diode drop shortens the charging swing: the capacitor heads for Vcc - Vd, not Vcc (vd 0: the datasheet 0.693)
  const lnC = diode && vd > 0 ? Math.log((vcc * 2 / 3 - vd) / (vcc / 3 - vd)) : LN2;
  const th = (diode ? lnC * ra : LN2 * (ra + rb)) * c, tl = LN2 * rb * c, T = th + tl;
  return { th, tl, T, f: 1 / T, duty: th / T };
}
/** RA and RB for a frequency, a duty (fraction) and a capacitor. Without the diode the duty cannot go under 50 %. */
export function astableSolve(f: number, duty: number, c: number, diode: boolean, vcc = 5, vd = 0) {
  const T = 1 / f, th = duty * T, tl = T - th;
  const rb = tl / (LN2 * c);
  const lnC = diode && vd > 0 ? Math.log((vcc * 2 / 3 - vd) / (vcc / 3 - vd)) : LN2;
  const ra = diode ? th / (lnC * c) : th / (LN2 * c) - rb;
  return { ra, rb };
}
export const monostableWidth = (r: number, c: number) => 1.1 * r * c;

function solve(s: CalcState): Solved {
  const mono = s.c.tab === 'monostable';
  const diode = s.c.diode === 'diode', vd = diode ? s.v.vd : 0;
  const vcc = s.v.vcc, c = s.v.c;
  const v: Record<string, number> = { ...s.v };
  const warnings: string[] = [];
  if (mono) {
    if (s.solve === 'rm') v.rm = Math.max(s.v.width / (1.1 * c), 0);
    const r = v.rm, t = monostableWidth(r, c);
    v.width = t;
    if (r < 1e3) warnings.push('R below 1 kΩ draws too much from the supply while the capacitor charges. The datasheet range for R is 1 kΩ to 10 MΩ.');
    if (r > 10e6) warnings.push('R above 10 MΩ is limited by the threshold input current, so the pulse gets longer than 1.1 R C.');
    if (c < 100e-12) warnings.push('A timing capacitor under 100 pF is dominated by stray capacitance, so the pulse is not 1.1 R C.');
    return { v, outputs: [{ label: 'Pulse width', value: t, unit: 's', accent: true }, { label: 'Resistor', value: r, unit: 'Ω' }, { label: 'Capacitor', value: c, unit: 'F' }, { label: 'Trigger must stay low for less than', value: t, unit: 's' }], warnings, extra: { mono, t, r, c, vcc } };
  }
  if (s.solve === 'ra') {
    const duty = Math.min(Math.max(s.v.duty, 1), 99) / 100;
    const q = astableSolve(s.v.f, duty, c, diode, vcc, vd);
    v.ra = q.ra; v.rb = q.rb;
    if (!diode && duty <= 0.5) warnings.push('Without the diode the duty is always above 50 %. Add the diode across RB, or invert the output.');
    if (!diode && v.ra <= 0) { v.ra = 1e3; }
  }
  const q = astable(v.ra, v.rb, c, diode, vcc, vd);
  v.f = q.f; if (s.solve !== 'ra') v.duty = q.duty * 100; else v.duty = Math.min(Math.max(s.v.duty, 1), 99);
  if (v.ra < 1e3) warnings.push(trf('RA below 1 kΩ lets the discharge pin pass {i} while it shorts RA. Keep RA at 1 kΩ or more.', { i: fmt(vcc / Math.max(v.ra, 1e-3), 'A') }));
  if (v.rb < 1e3) warnings.push('RB below 1 kΩ is outside the datasheet range of 1 kΩ to 10 MΩ.');
  if (v.ra + v.rb > 10e6) warnings.push('RA + RB above 10 MΩ is limited by the threshold input current.');
  if (!diode && q.duty <= 0.5 + 1e-9) warnings.push('The duty cannot go under 50 % without the diode across RB.');
  if (!diode && q.duty < 0.55) warnings.push('The duty is close to 50 %. Make RB much larger than RA for a square wave, or add the diode across RB for 50 % with RA = RB.');
  if (q.f > 500e3) warnings.push('Above about 500 kHz a bipolar 555 drifts from these equations. Use a CMOS 555 and a smaller capacitor.');
  if (q.th < 10e-6 || q.tl < 10e-6) warnings.push('A phase shorter than a few microseconds is limited by the 555 propagation delays, so the real frequency is lower.');
  const outputs = [
    { label: 'Frequency', value: q.f, unit: 'Hz', accent: true },
    { label: 'Duty cycle', value: q.duty * 100, unit: '%' },
    { label: 'Period', value: q.T, unit: 's' },
    { label: 'Output high time', value: q.th, unit: 's' },
    { label: 'Output low time', value: q.tl, unit: 's' },
  ];
  if (s.solve === 'ra') outputs.splice(1, 0, { label: 'RA', value: v.ra, unit: 'Ω' }, { label: 'RB', value: v.rb, unit: 'Ω' });
  return { v, outputs, warnings, extra: { mono, diode, ...q, ra: v.ra, rb: v.rb, c, vcc } };
}

function visuals(s: CalcState, r: Solved): Visual[] {
  const e = r.extra, vcc = s.v.vcc;
  const pick = (_T: number): [number, string] => [1, 's'];
  const sq: [number, number][] = [], cap: [number, number][] = [];
  if (e.mono) {
    const t = e.t, span = t * 2.2, [k, u] = pick(span), trig: [number, number][] = [];
    const t0 = t * 0.15, tt = t * 0.08;
    const N = 220, tau = e.r * e.c;
    for (let i = 0; i <= N; i++) {
      const x = span * i / N;
      let vc = 0;
      if (x >= t0 && x <= t0 + t) vc = vcc * (1 - Math.exp(-(x - t0) / tau));
      sq.push([x * k, x >= t0 && x < t0 + t ? vcc : 0]); cap.push([x * k, vc]);
      trig.push([x * k, x >= t0 - tt && x < t0 ? 0 : vcc]);
    }
    return [{ kind: 'xy', title: 'Monostable: trigger, capacitor and output', xLabel: `time (${u})`, yLabel: 'Voltage (V)', series: [{ name: 'Output', pts: sq, color: '#FF6B00' }, { name: 'Capacitor', pts: cap, color: '#3B82F6' }, { name: 'Trigger', pts: trig, color: '#6E6E6E' }], markers: [{ x: (t0 + t) * k, y: vcc * 2 / 3, label: `${fmt(t, 's')} (2/3 Vcc)` }] }];
  }
  const { th, tl, T } = e, [k, u] = pick(T * 2.5);
  const tauC = (e.diode ? e.ra : e.ra + e.rb) * e.c, tauD = e.rb * e.c;
  const lo = vcc / 3, hi = vcc * 2 / 3, N = 400;
  const span = T * 2.2;
  // start at the low threshold, as the running oscillator does
  for (let i = 0; i <= N; i++) {
    const x = span * i / N, ph = x % T;
    const high = ph < th;
    sq.push([x * k, high ? vcc : 0]);
    cap.push([x * k, high ? vcc - (vcc - lo) * Math.exp(-ph / tauC) : hi * Math.exp(-(ph - th) / tauD)]);
  }
  return [{
    kind: 'xy', title: 'Output and capacitor, two periods', xLabel: `time (${u})`, yLabel: 'Voltage (V)', series: [{ name: 'Output', pts: sq, color: '#FF6B00' }, { name: 'Capacitor', pts: cap, color: '#3B82F6' }],
    markers: [{ x: 0, y: lo, label: '1/3 Vcc' }, { x: th * k, y: hi, label: '2/3 Vcc' }],
  }];
}

/* ---------- placing the circuit ---------- */
const pins = (type: string, at: Pt, rot = 0, p?: Record<string, any>, variant?: string) => placePins(type, variant ?? defaultVariant(type), at, { r: rot, m: false }, p) as Pt[];
const sh = (c: Pt, dx: number, dy: number): Pt => [c[0] + dx, c[1] + dy];

export function placeOps(s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const e = r.extra, mono = !!e.mono, diode = !!e.diode;
  const c: Pt = [ctx.placeAt[0] + 22, ctx.placeAt[1] + 16];
  const ops: Op[] = [];
  let g = 0;
  const add = (id: string, type: string, at: Pt, rot = 0, p?: Record<string, any>, variant?: string) => ops.push({ op: 'add', part: { id, type, at, rot, p, ...(variant ? { variant } : {}) } });
  const gnd = (at: Pt) => add(`GND_555_${++g}`, 'gnd', at);
  const w = (a: Pt, b: Pt) => ops.push({ op: 'wire', a, b });
  const chain = (...pts: Pt[]) => { for (let i = 0; i + 1 < pts.length; i++) w(pts[i], pts[i + 1]); };
  const u = (dx: number, dy: number) => sh(c, dx, dy);

  add('U_555', 'timer555', c);
  const [pGnd, pTrig, pOut, pReset, pCtrl, pThr, pDis, pVcc] = pins('timer555', c);
  // supply: source at the left, rail on top
  add('V_555', 'vdc', u(-20, -12), 0, { v: s.v.vcc });
  gnd(u(-20, -10));
  const rail = mono ? u(-14, -14) : u(-16, -14);
  chain(u(-20, -14), rail, u(-1, -14));
  w(u(-1, -14), u(1, -14));
  w(pReset, u(-1, -14)); w(pVcc, u(1, -14));
  // ground and control pin
  w(pGnd, u(-1, 8)); gnd(u(-1, 8));
  w(pCtrl, u(1, 8)); w(u(1, 8), u(4, 8));
  add('C_CTRL_555', 'cap', u(4, 10), 1, { c: 10e-9 }); gnd(u(4, 12));
  // output with a load
  w(pOut, u(6, 0)); w(u(6, 0), u(8, 0));
  ops.push({ op: 'label', name: 'OUT', at: u(6, 0) });
  w(u(8, 0), u(8, 1)); add('R_LOAD_555', 'res', u(8, 3), 1, { r: 10e3 }); gnd(u(8, 5));
  const probes: Op[] = [{ op: 'probe', probe: { label: 'V out', kind: 'v', at: u(6, 0) } }];

  if (!mono) {
    // RA from the rail down to the discharge node, RB across to the timing capacitor node CT, C to ground
    add('RA_555', 'res', u(-16, -10), 1, { r: e.ra });
    add('RB_555', 'res', u(-11, -1), 0, { r: e.rb });
    add('CT_555', 'cap', u(-9, -10), 0, { c: e.c });
    gnd(u(-11, -10));
    w(u(-16, -14), u(-16, -12));
    if (diode) {
      add('D_555', 'diode', u(-11, -4), 0, {}, 'switching');
      chain(u(-16, -8), u(-16, -4), u(-16, -1), u(-16, 2));
      w(u(-16, -4), u(-13, -4));
      w(u(-9, -4), u(-8, -4)); w(u(-8, -4), u(-8, -1));
      w(u(-16, -1), u(-13, -1)); w(u(-9, -1), u(-8, -1)); w(u(-8, -1), u(-6, -1));
    } else {
      chain(u(-16, -8), u(-16, -1), u(-16, 2));
      w(u(-16, -1), u(-13, -1)); w(u(-9, -1), u(-6, -1));
    }
    w(pDis, u(-16, 2));
    w(pTrig, u(-6, -2)); w(pThr, u(-6, 0)); w(u(-6, 0), u(-6, -1)); w(u(-6, -1), u(-6, -2));
    chain(u(-6, -2), u(-6, -10)); w(u(-6, -10), u(-7, -10));
    probes.push({ op: 'probe', probe: { label: 'V C', kind: 'v', at: u(-6, -6) } });
  } else {
    add('R_555', 'res', u(-14, -8), 1, { r: e.r });
    add('CT_555', 'cap', u(-6, 11), 1, { c: e.c });
    gnd(u(-6, 13));
    w(u(-14, -14), u(-14, -10));
    w(u(-14, -6), u(-14, 8)); w(u(-14, 8), u(-6, 8)); w(u(-6, 8), u(-6, 9));
    w(pThr, u(-6, 0)); w(pDis, u(-6, 2)); w(u(-6, 0), u(-6, 2)); w(u(-6, 2), u(-6, 8));
    // trigger: a low pulse of a tenth of the width, every five widths
    const t = e.t;
    add('V_TRIG_555', 'vpulse', u(-10, 0), 0, { v1: s.v.vcc, v2: 0, delay: t * 0.2, rise: t * 0.002, fall: t * 0.002, width: t * 0.1, period: t * 5 });
    gnd(u(-10, 2));
    w(pTrig, u(-10, -2));
    probes.push({ op: 'probe', probe: { label: 'V C', kind: 'v', at: u(-6, 5) } }, { op: 'probe', probe: { label: 'V trig', kind: 'v', at: u(-8, -2) } });
  }
  return [...ops, ...probes];
}

const openFor = (_s: CalcState, r: Solved): CalcOpen => {
  const e = r.extra;
  if (e.mono) {
    const T = e.t * 5;
    return { view: 'split' as const, analysis: { kind: 'tran' as const, args: { stop: T * 4.5, maxStep: e.t / 400 } }, measurements: [
      { name: 'Output frequency', kind: 'freq', signal: 'V(OUT)', min: 0.95 / T, max: 1.05 / T, args: { from: T * 0.5 } },
      { name: 'Output duty', kind: 'duty', signal: 'V(OUT)', min: 18, max: 22, args: { from: T * 0.5 } },
    ], note: trf('Placed the monostable and ran a transient. The output pulse should last {t}, one every {period}.', { t: fmt(e.t, 's'), period: fmt(T, 's') }) };
  }
  return { view: 'split' as const, analysis: { kind: 'tran' as const, args: { stop: e.T * 12, maxStep: e.T / 300 } }, measurements: [
    { name: 'Output frequency', kind: 'freq', signal: 'V(OUT)', min: e.f * 0.95, max: e.f * 1.05, args: { from: e.T * 3 } },
    { name: 'Output duty', kind: 'duty', signal: 'V(OUT)', min: e.duty * 100 - 3, max: e.duty * 100 + 3, args: { from: e.T * 3 } },
  ], note: trf('Placed the astable and ran a transient. Frequency should read {f} and duty {d} %. The 555 output loaded by 10 kΩ sits a little under the supply, so the duty reads a few tenths of a percent off.', { f: fmt(e.f, 'Hz'), d: Math.round(e.duty * 1000) / 10 }) };
};

const def: CalcDef = {
  id: 'timer555', title: '555 timer', group: 'Parts',
  icon: '<rect x="6" y="5" width="18" height="20"/><path d="M10 15h3v-4h4v8h3"/>',
  blurb: 'Astable frequency and duty from RA, RB and C (and back), the diode trick for duty under 50 %, and the monostable pulse width.',
  keywords: ['555', 'ne555', 'timer', 'astable', 'monostable', 'oscillator', 'pulse', 'duty', 'frequency', 'one shot', 'multivibrator'],
  choices: [
    { key: 'tab', label: 'Mode', value: 'astable', options: [{ value: 'astable', label: 'Astable' }, { value: 'monostable', label: 'Monostable' }] },
    { key: 'diode', label: 'Duty', value: 'plain', options: [{ value: 'plain', label: 'RA + RB (over 50 %)' }, { value: 'diode', label: 'Diode across RB' }], when: s => s.c.tab !== 'monostable' },
  ],
  fields: [
    { key: 'vcc', label: 'Supply', unit: 'V', value: 5, min: 4.5, max: 18, note: 'Only sets the plotted levels and the placed source. The timing does not depend on it.' },
    { key: 'ra', label: 'RA', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 1e3, solvable: true, min: 1, when: s => s.c.tab !== 'monostable', note: 'Between the supply and the discharge pin.' },
    { key: 'vd', label: 'Diode forward voltage', unit: 'V', value: 0.7, min: 0, max: 1, when: s => s.c.tab !== 'monostable' && s.c.diode === 'diode', note: 'The drop of the diode across RB at the charging current, about 0.7 V for a small silicon diode. 0 gives the datasheet 0.693 R C.' },
    { key: 'rb', label: 'RB', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, min: 1, when: s => s.c.tab !== 'monostable' && s.solve !== 'ra', note: 'Between the discharge pin and the timing capacitor.' },
    { key: 'f', label: 'Frequency', unit: 'Hz', units: [['Hz', 1], ['kHz', 1e3]], value: 1000, min: 0.001, when: s => s.c.tab !== 'monostable' && s.solve === 'ra', note: 'The frequency to design RA and RB for.' },
    { key: 'duty', label: 'Duty cycle', unit: '%', value: 60, min: 1, max: 99, when: s => s.c.tab !== 'monostable' && s.solve === 'ra', note: 'High time over the period.' },
    { key: 'rm', label: 'R', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, solvable: true, min: 1, when: s => s.c.tab === 'monostable' },
    { key: 'width', label: 'Pulse width', unit: 's', units: [['us', 1e-6], ['ms', 1e-3], ['s', 1]], value: 1.1e-3, min: 1e-9, when: s => s.c.tab === 'monostable' && s.solve === 'rm' },
    { key: 'c', label: 'Timing capacitor C', unit: 'F', units: [['pF', 1e-12], ['nF', 1e-9], ['uF', 1e-6]], value: 100e-9, min: 1e-12, from: 'part:c' },
  ],
  solve,
  formulas: s => s.c.tab === 'monostable'
    ? { title: 'Formulas', items: [{ lhs: 't', num: '1.1 · R · C' }, { lhs: 'R', num: 't', den: '1.1 · C' }, { text: 'The output goes high at the trigger and low again when the capacitor reaches 2/3 of the supply.' }] }
    : { title: 'Formulas', items: [
      { lhs: 'f', num: '1.44', den: '(RA + 2 · RB) · C' },
      { lhs: 't high', num: '0.693 · (RA + RB) · C' },
      { lhs: 't low', num: '0.693 · RB · C' },
      { lhs: 'duty', num: 'RA + RB', den: 'RA + 2 · RB' },
      ...(s.c.diode === 'diode' ? [{ lhs: 't high (diode)', num: 'ln((2/3 Vcc − V<sub>D</sub>) / (1/3 Vcc − V<sub>D</sub>)) · RA · C' }, { lhs: 'duty (diode)', num: 'RA', den: 'RA + RB' }] : []),
    ] },
  visuals,
  actions: [
    {
      id: 'place', label: 'Place and run a transient', primary: true,
      ops: placeOps,
      open: openFor,
    },
    {
      id: 'apply', label: 'Apply to the selected timing parts',
      when: (s, c) => c.selection.some(p => p.type === 'res' || p.type === 'cap'),
      ops: (s, r, c) => {
        const mono = !!r.extra.mono;
        const res = c.selection.filter(p => p.type === 'res').sort((a, b) => a.id.localeCompare(b.id));
        const cap = c.selection.filter(p => p.type === 'cap').sort((a, b) => a.id.localeCompare(b.id));
        const out: Op[] = [];
        if (mono) { if (res[0]) out.push({ op: 'set', id: res[0].id, key: 'r', value: r.extra.r }); }
        else { if (res[0]) out.push({ op: 'set', id: res[0].id, key: 'r', value: r.extra.ra }); if (res[1]) out.push({ op: 'set', id: res[1].id, key: 'r', value: r.extra.rb }); }
        if (cap[0]) out.push({ op: 'set', id: cap[0].id, key: 'c', value: r.extra.c });
        return out;
      },
    },
  ],
  advanced: {
    load: () => import('../adv/timer555/view'),
    defaults: defaults555,
    links: [
      { simple: 'vcc', adv: 'sup.vnom' }, { simple: 'ra', adv: 'p.ra' }, { simple: 'rb', adv: 'p.rb' }, { simple: 'rm', adv: 'p.r' },
      { simple: 'c', adv: 'p.c', toAdv: (x, _s, a) => x }, { simple: 'f', adv: 't.f' }, { simple: 'duty', adv: 't.duty' }, { simple: 'width', adv: 't.width' }, { simple: 'vd', adv: 'p.vd' },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'head.mode', map: { astable: 'astable', monostable: 'mono' } }, { simple: 'diode', adv: 'head.net', map: { plain: 'plain', diode: 'diode' } }],
  },
  related: ['led', 'opamp', 'buck'],
  source: 'NE555 datasheet (TI SLFS022): astable f = 1.44 / ((RA + 2 RB) C), monostable t = 1.1 R C. The diode across RB is the usual way to a duty under 50 %.',
};
register(def);

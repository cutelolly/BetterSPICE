// Heatsink and junction temperature: the steady-state thermal ladder of a part on a heatsink.
//   Tj = Ta + P (theta_JC + theta_CS + theta_SA),  Tc = Ta + P (theta_CS + theta_SA),  Ts = Ta + P theta_SA
//   theta_SA needed for a junction limit: (Tj,max - Ta) / P - theta_JC - theta_CS
// The thermal resistances add like resistors in series, and heat flow plays the part of current (JEDEC JESD51-1 and the
// semiconductor makers' thermal application notes, for example TI SPRA953).
import { register, type CalcDef, type CalcState, type Solved, type Visual } from '../types';
import type { Op } from '../../editor/docops';
import { thDefaults } from '../adv/thermal/model';
import { tr, trf } from '@/i18n/tr';

const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u']];
function fmt(v: number, unit = ''): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + unit;
  const a = Math.abs(v);
  const [m, p] = PREFIX.find(([k]) => a >= k * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(v / m).toPrecision(3)} ${p}${unit}`;
}

/** The temperatures of the ladder for a power and the three thermal resistances. */
export function ladder(p: number, ta: number, rjc: number, rcs: number, rsa: number) {
  return { ts: ta + p * rsa, tc: ta + p * (rcs + rsa), tj: ta + p * (rjc + rcs + rsa) };
}
/** The heatsink thermal resistance that keeps the junction at tjmax. */
export const rsaFor = (p: number, ta: number, tjmax: number, rjc: number, rcs: number) => (tjmax - ta) / p - rjc - rcs;
/** The power a given ladder can dissipate before the junction reaches tjmax. */
export const powerFor = (ta: number, tjmax: number, rjc: number, rcs: number, rsa: number) => (tjmax - ta) / (rjc + rcs + rsa);

function solve(s: CalcState): Solved {
  const v: Record<string, number> = { ...s.v };
  const warnings: string[] = [];
  const { p, ta, rjc, rcs, tjmax } = s.v;
  if (s.solve === 'rsa') v.rsa = rsaFor(p, ta, tjmax, rjc, rcs);
  const rsa = v.rsa;
  if (s.solve === 'rsa' && rsa <= 0) warnings.push(trf('θJC and θCS alone give Tj {tj} at {p}. No heatsink holds {limit} °C. Lower the power, the ambient or the resistances.', { tj: fmt(ta + p * (rjc + rcs), '°C'), p: fmt(p, 'W'), limit: tjmax }));
  const t = ladder(p, ta, rjc, rcs, Math.max(rsa, 0));
  const pMax = powerFor(ta, tjmax, rjc, rcs, Math.max(rsa, 0));
  if (s.solve !== 'rsa' && t.tj > tjmax) warnings.push(trf('Tj {tj} °C is above the {limit} °C limit. Use θSA ≤ {rsa} °C/W or lower the power.', { tj: +t.tj.toFixed(1), limit: tjmax, rsa: +rsaFor(p, ta, tjmax, rjc, rcs).toFixed(2) }));
  else if (s.solve !== 'rsa' && t.tj > tjmax - 15) warnings.push('Tj is within 15 °C of the limit. Keep margin for hot days and for θ rising with age.');
  if (t.ts > 90) warnings.push('Heatsink above 90 °C, hot enough to burn skin and to heat nearby parts.');
  if (rcs > 2) warnings.push('θCS above 2 °C/W points to a poor interface. Check the pad or paste and the mounting torque.');
  const outputs: Solved['outputs'] = [
    s.solve === 'rsa' ? { label: 'Heatsink needed', value: rsa, unit: '°C/W', accent: true } : { label: 'Junction Tj', value: t.tj, unit: '°C', accent: true },
    ...(s.solve === 'rsa' ? [{ label: 'Junction Tj', value: t.tj, unit: '°C' }] : []),
    { label: 'Case Tc', value: t.tc, unit: '°C' },
    { label: 'Heatsink Ts', value: t.ts, unit: '°C' },
    { label: 'Total θ', value: rjc + rcs + Math.max(rsa, 0), unit: '°C/W' },
    { label: 'Power limit', value: pMax, unit: 'W' },
  ];
  return { v, outputs, warnings, extra: { ...t, rsa, p, ta, rjc, rcs, tjmax, pMax } };
}

function ladderSvg(e: any): string {
  const t = (x: number, y: number, txt: string, col = '#D0D0D0', a = 'middle', sz = 12) => `<text x="${x}" y="${y}" fill="${col}" font-size="${sz}" font-family="monospace" text-anchor="${a}">${txt}</text>`;
  const nodes = [{ x: 40, n: 'Tj', v: e.tj, c: '#FF6B00' }, { x: 130, n: 'Tc', v: e.tc, c: '#FFE14D' }, { x: 220, n: 'Ts', v: e.ts, c: '#FFE14D' }, { x: 310, n: 'Ta', v: e.ta, c: '#3B82F6' }];
  const rs = [{ a: 40, b: 130, n: 'θJC', v: e.rjc }, { a: 130, b: 220, n: 'θCS', v: e.rcs }, { a: 220, b: 310, n: 'θSA', v: e.rsa }];
  let s = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square">`;
  for (const r of rs) s += `<path d="M${r.a} 60H${r.a + 22}M${r.b - 22} 60H${r.b}"/><rect x="${r.a + 22}" y="52" width="46" height="16" stroke="#888"/>`;
  s += `<path d="M40 60V30M32 36l8-8 8 8" stroke="#FF6B00"/>`;
  s += '</g>';
  for (const n of nodes) s += `<circle cx="${n.x}" cy="60" r="5" fill="${n.c}"/>` + t(n.x, 92, `${n.n} ${+n.v.toFixed(1)} °C`, n.c);
  for (const r of rs) s += t((r.a + r.b) / 2, 44, r.n, '#888') + t((r.a + r.b) / 2, 77, `${+r.v.toPrecision(3)}`, '#D0D0D0', 'middle', 10);
  s += t(52, 22, `${fmt(e.p, 'W')}`, '#FF6B00', 'start');
  s += t(175, 116, tr('Heat flows left to right: each resistance drops P × θ degrees'), '#6E6E6E', 'middle', 10);
  return s;
}

function visuals(_s: CalcState, r: Solved): Visual[] {
  return [{ kind: 'svg', title: 'Thermal ladder', svg: ladderSvg(r.extra), w: 350, h: 125 }];
}

const def: CalcDef = {
  id: 'thermal', title: 'Heatsink and junction', group: 'Parts',
  icon: '<path d="M13 4h4v14a5 5 0 1 1-4 0z"/><path d="M21 8h4M21 12h3"/>',
  blurb: 'Junction, case and heatsink temperatures from the power, the thermal resistances and the ambient, or the heatsink needed for a junction limit.',
  keywords: ['thermal', 'heatsink', 'junction', 'temperature', 'theta', 'rth', 'dissipation', 'derating', 'tj', 'power'],
  fields: [
    { key: 'p', label: 'Power dissipated', unit: 'W', value: 5, min: 1e-6, from: 'part:P', note: 'Or take it from the selected part while the live view runs.' },
    { key: 'rjc', label: 'Junction to case θJC', unit: '°C/W', value: 1.5, min: 0, note: 'From the part datasheet.' },
    { key: 'rcs', label: 'Case to heatsink θCS', unit: '°C/W', value: 0.5, min: 0, note: 'Paste or pad. Typical 0.2 to 1.' },
    { key: 'rsa', label: 'Heatsink to ambient θSA', unit: '°C/W', value: 8, min: 0, solvable: true },
    { key: 'ta', label: 'Ambient temperature', unit: '°C', value: 25, min: -55, max: 200 },
    { key: 'tjmax', label: 'Junction limit', unit: '°C', value: 125, min: 40, max: 250, note: 'The datasheet maximum, or a lower design limit.' },
  ],
  solveDefault: undefined,
  solve,
  formulas: () => ({
    title: 'Formulas', items: [
      { lhs: 'T<sub>j</sub>', num: 'T<sub>a</sub> + P · (θ<sub>JC</sub> + θ<sub>CS</sub> + θ<sub>SA</sub>)' },
      { lhs: 'T<sub>c</sub>', num: 'T<sub>a</sub> + P · (θ<sub>CS</sub> + θ<sub>SA</sub>)' },
      { lhs: 'T<sub>s</sub>', num: 'T<sub>a</sub> + P · θ<sub>SA</sub>' },
      { lhs: 'θ<sub>SA</sub>', num: 'T<sub>j,max</sub> − T<sub>a</sub>', den: 'P' },
      { text: tr('minus θJC and θCS for the heatsink needed at the limit.') },
    ],
  }),
  visuals,
  actions: [{
    id: 'note', label: 'Add the result as a note', primary: true,
    ops: (s, r, c) => {
      const e = r.extra;
      const text = trf('Thermal: {p} at {ta} °C ambient\nTj {tj} °C, Tc {tc} °C, Ts {ts} °C\nθJC {rjc} + θCS {rcs} + θSA {rsa} °C/W', { p: fmt(e.p, 'W'), ta: e.ta, tj: +e.tj.toFixed(1), tc: +e.tc.toFixed(1), ts: +e.ts.toFixed(1), rjc: e.rjc, rcs: e.rcs, rsa: +e.rsa.toFixed(2) });
      void s;
      return [{ op: 'graphic', g: { kind: 'text', at: c.placeAt, text } } as Op];
    },
  }],
  advanced: {
    load: () => import('../adv/thermal/view'),
    defaults: thDefaults,
    links: [{ simple: 'p', adv: 'p' }, { simple: 'ta', adv: 'ta' }, { simple: 'tjmax', adv: 'tjDes' }, { simple: 'rsa', adv: 'r75' }, { simple: 'rjc', adv: 'rjc' }, { simple: 'rcs', adv: 'rcsT' }],
  },
  related: ['led', 'buck', 'opamp'],
  source: 'Series thermal resistance model (JEDEC JESD51-1 and semiconductor thermal application notes such as TI SPRA953): the resistances add, temperature rise is power times resistance.',
};
register(def);

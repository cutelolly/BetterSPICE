// dB and unit converter: dBm, dBW, dBV, dBu, dBµV, volts (rms, peak, peak to peak), watts into an impedance, ratios, SI prefixes.
import { register } from '../types';
import { dbDefaults } from '../adv/db/model';
import type { CalcDef, CalcState, Solved, Output, Visual } from '../types';
import { tr, trf } from '@/i18n/tr';

const PFX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
function eng(v: number, u: string, d = 4): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + u;
  const a = Math.abs(v);
  const [m, p] = PFX.find(([m]) => a >= m * 0.9995) || PFX[PFX.length - 1];
  return `${+(v / m).toPrecision(d)} ${p}${u}`;
}
const num = (v: number, d = 4) => String(+v.toPrecision(d));

/** 0 dBu is the voltage that puts 1 mW into 600 Ω: √(0.6) V. */
export const DBU_REF = Math.sqrt(0.6);
export type Unit = 'dBm' | 'dBW' | 'dBV' | 'dBu' | 'dBuV' | 'Vrms' | 'Vpk' | 'Vpp' | 'W';

/** a level in `unit` into impedance z -> rms volts */
export function toVrms(unit: Unit, x: number, z: number): number {
  switch (unit) {
    case 'dBm': return Math.sqrt(1e-3 * Math.pow(10, x / 10) * z);
    case 'dBW': return Math.sqrt(Math.pow(10, x / 10) * z);
    case 'dBV': return Math.pow(10, x / 20);
    case 'dBu': return DBU_REF * Math.pow(10, x / 20);
    case 'dBuV': return 1e-6 * Math.pow(10, x / 20);
    case 'Vrms': return x;
    case 'Vpk': return x / Math.SQRT2;
    case 'Vpp': return x / (2 * Math.SQRT2);
    case 'W': return Math.sqrt(x * z);
  }
}
export const dbOfRatio = (r: number, power: boolean) => (power ? 10 : 20) * Math.log10(r);
export const ratioOfDb = (d: number, power: boolean) => Math.pow(10, d / (power ? 10 : 20));

const LAB: Record<Unit, string> = { dBm: 'dBm', dBW: 'dBW', dBV: 'dBV', dBu: 'dBu', dBuV: 'dBµV', Vrms: 'V rms', Vpk: 'V peak', Vpp: 'V peak to peak', W: 'W' };

function levels(unit: Unit, x: number, z: number) {
  const V = toVrms(unit, x, z), P = V * V / z;
  // a level that is 0 dB in exact arithmetic (30 dBm is 0 dBW) comes out as 1e-16 after the square root and the square: show it as 0
  const z0 = (x: number) => (Math.abs(x) < 1e-9 ? 0 : x);
  return { V, P, dBm: z0(10 * Math.log10(P / 1e-3)), dBW: z0(10 * Math.log10(P)), dBV: z0(20 * Math.log10(V)), dBu: z0(20 * Math.log10(V / DBU_REF)), dBuV: z0(20 * Math.log10(V / 1e-6)), Vrms: V, Vpk: V * Math.SQRT2, Vpp: V * 2 * Math.SQRT2, W: P } as Record<string, number>;
}

const PFXS: [string, number][] = [['T', 1e12], ['G', 1e9], ['M', 1e6], ['k', 1e3], ['(none)', 1], ['m', 1e-3], ['µ', 1e-6], ['n', 1e-9], ['p', 1e-12], ['f', 1e-15]];

const tab = (s: CalcState) => s.c.tab || 'level';

function solve(s: CalcState): Solved {
  const v = { ...s.v };
  const t = tab(s);
  if (t === 'ratio') {
    const power = s.c.rkind === 'power';
    if (s.solve === 'ratio') v.ratio = ratioOfDb(v.db, power); else v.db = dbOfRatio(v.ratio, power);
    const other = dbOfRatio(v.ratio, !power);
    const outputs: Output[] = [
      { label: power ? 'Power ratio in dB' : 'Voltage ratio in dB', value: v.db, unit: 'dB', accent: s.solve !== 'ratio', digits: 4, text: `${num(v.db)} dB` },
      { label: 'Ratio', value: v.ratio, unit: '', accent: s.solve === 'ratio', digits: 4, text: num(v.ratio) },
      { label: power ? 'Same ratio taken as voltage' : 'Same ratio taken as power', value: other, unit: 'dB', digits: 4, text: `${num(other)} dB` },
      { label: power ? 'Voltage ratio' : 'Power ratio', value: power ? Math.sqrt(v.ratio) : v.ratio * v.ratio, unit: '', digits: 4, text: num(power ? Math.sqrt(v.ratio) : v.ratio * v.ratio) },
    ];
    const warnings = v.ratio <= 0 && s.solve !== 'ratio' ? ['A ratio has to be above zero.'] : [];
    return { v, outputs, warnings, extra: { tab: t, power } };
  }
  if (t === 'prefix') {
    const rows = PFXS.map(([p, m]) => ({ p, m, x: v.pv / m }));
    const best = rows.filter(r => Math.abs(r.x) >= 1 && Math.abs(r.x) < 1000).pop() || rows[4];
    const outputs: Output[] = [
      { label: 'Engineering form', value: v.pv, unit: '', accent: true, digits: 4, text: `${num(best.x)} ${best.p === '(none)' ? '' : best.p}`.trim() },
    ];
    return { v, outputs, extra: { tab: t, rows } };
  }
  const unit = (s.c.unit || 'dBm') as Unit;
  const l = levels(unit, v.x, v.z);
  const warnings: string[] = [];
  if (v.z <= 0) warnings.push('Impedance must be above zero. Enter a value above 0 Ω.');
  if (unit === 'W' && v.x <= 0) warnings.push('A power of zero or less has no level in dB. Enter a power above 0 W.');
  if ((unit === 'Vrms' || unit === 'Vpk' || unit === 'Vpp') && v.x <= 0) warnings.push('A voltage of zero or less has no level in dB. Enter a voltage above 0 V.');
  if (unit === 'dBu' || unit === 'dBV' || unit === 'dBuV') warnings.push('Voltage levels do not depend on the impedance. Watts and dBm do, so check the impedance.');
  const order: Unit[] = ['dBm', 'dBW', 'dBV', 'dBu', 'dBuV', 'Vrms', 'Vpk', 'Vpp', 'W'];
  const outputs: Output[] = order.filter(u => u !== unit).map(u => {
    const isDb = u.startsWith('dB');
    const val = l[u];
    return { label: LAB[u], value: val, unit: isDb ? 'dB' : u === 'W' ? 'W' : 'V', digits: 4, accent: u === (unit === 'Vrms' ? 'dBm' : 'Vrms') || undefined, text: isDb ? `${num(val)} ${LAB[u]}` : eng(val, u === 'W' ? 'W' : 'V') + (u === 'Vrms' ? tr(' rms') : u === 'Vpk' ? tr(' peak') : u === 'Vpp' ? tr(' p-p') : '') };
  });
  return { v, outputs, warnings, extra: { tab: t, unit, l } };
}

const def: CalcDef = {
  id: 'db',
  title: 'dB and unit converter',
  group: 'Units',
  icon: '<path d="M4 22l6-12 5 8 4-6 7 10"/>',
  blurb: 'Convert between dBm, dBW, dBV, dBu, volts (rms, peak, peak to peak) and watts into an impedance, ratios and decibels both ways, and SI prefixes.',
  keywords: ['db', 'decibel', 'dbm', 'dbv', 'dbu', 'dbw', 'rms', 'peak', 'volts', 'watts', 'power', 'ratio', 'gain', 'prefix', 'si', 'convert', 'units'],
  choices: [
    { key: 'tab', label: 'Convert', value: 'level', options: [{ value: 'level', label: 'Levels' }, { value: 'ratio', label: 'Ratio and dB' }, { value: 'prefix', label: 'SI prefixes' }] },
    { key: 'unit', label: 'Unit', value: 'dBm', when: s => tab(s) === 'level', options: (Object.keys(LAB) as Unit[]).map(u => ({ value: u, label: LAB[u] })) },
    { key: 'rkind', label: 'Ratio of', value: 'voltage', when: s => tab(s) === 'ratio', options: [{ value: 'voltage', label: 'Voltage (20 log)' }, { value: 'power', label: 'Power (10 log)' }] },
  ],
  fields: [
    { key: 'x', label: 'Value', unit: '', value: 0, when: s => tab(s) === 'level', from: 'part:V', note: 'From a selected part it is its rms voltage: pick V rms' },
    { key: 'z', label: 'Impedance', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3]], value: 50, min: 1e-3, max: 1e9, when: s => tab(s) === 'level' },
    { key: 'ratio', label: 'Ratio', unit: '', value: 2, solvable: true, min: 1e-12, max: 1e12, when: s => tab(s) === 'ratio' },
    { key: 'db', label: 'Decibels', unit: 'dB', value: 6.0206, solvable: true, when: s => tab(s) === 'ratio' },
    { key: 'pv', label: 'Value', unit: '', units: PFXS.map(([p, m]) => [p === '(none)' ? '1' : p, m] as [string, number]), value: 4700, when: s => tab(s) === 'prefix' },
  ],
  solve,
  formulas: s => tab(s) === 'ratio'
    ? { title: 'Decibels', items: [{ lhs: 'dB', num: '20 · log10(V2 / V1) = 10 · log10(P2 / P1)' }, { lhs: 'ratio', num: '10^(dB / 20) for voltage, 10^(dB / 10) for power' }] }
    : { title: 'Levels', items: [
      { lhs: 'P', num: 'V² / Z' },
      { lhs: 'dBm', num: '10 · log10(P / 1 mW)' },
      { lhs: 'dBV', num: '20 · log10(V / 1 V)' },
      { lhs: 'dBu', num: '20 · log10(V / 0.7746 V)' },
      { lhs: 'V peak', num: '√2 · V rms, V p-p = 2 √2 · V rms (sine)' },
    ] },
  visuals: (s, r): Visual[] => {
    const t = r.extra.tab;
    if (t === 'ratio') {
      const power = r.extra.power;
      const refs = [-60, -40, -20, -10, -6, -3, 0, 3, 6, 10, 20, 40, 60];
      return [{ kind: 'table', title: 'Common values', head: ['dB', power ? 'Power ratio' : 'Voltage ratio'], rows: refs.map(d => [`${d} dB`, num(ratioOfDb(d, power), 4)]), highlight: refs.indexOf(Math.round(r.v.db)) }];
    }
    if (t === 'prefix') {
      return [{ kind: 'table', title: 'The value in each prefix', head: ['Prefix', 'Value'], rows: r.extra.rows.map((q: any) => [q.p, num(q.x, 6)]) }];
    }
    const order: Unit[] = ['dBm', 'dBW', 'dBV', 'dBu', 'dBuV', 'Vrms', 'Vpk', 'Vpp', 'W'];
    const l = r.extra.l;
    return [{ kind: 'table', title: trf('All levels into {z} Ω', { z: num(r.v.z, 4) }), head: ['Unit', 'Value'], rows: order.map(u => [LAB[u], u.startsWith('dB') ? `${num(l[u])} dB` : eng(l[u], u === 'W' ? 'W' : 'V')]), highlight: order.indexOf(r.extra.unit) }];
  },
  solveDefault: 'db',
  advanced: {
    load: () => import('../adv/db/view'),
    defaults: dbDefaults,
    links: [{ simple: 'x', adv: 'lv.x' }, { simple: 'z', adv: 'lv.z' }, { simple: 'db', adv: 'rt.db' }, { simple: 'pv', adv: 'rt.pv' }],
    choiceLinks: [{ simple: 'unit', adv: 'lv.unit' }, { simple: 'rkind', adv: 'rt.kind', map: { voltage: 'v', power: 'p' } }],
  },
  related: ['wire', 'trace', 'impedance'],
  source: 'Standard definitions: dBm is 10 log10 of the power over 1 mW, dBW over 1 W, dBV 20 log10 of the voltage over 1 V rms, dBu over 0.7746 V rms (the voltage across 600 Ω at 1 mW). Peak and peak to peak values are for a sine wave.',
};
register(def);
export default def;

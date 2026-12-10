// dB and unit converter: dBm, dBW, dBV, dBu, dBµV, volts (rms, peak, peak to peak), watts into an impedance, ratios, SI prefixes.
import { register } from '../types';
import { dbDefaults } from '../adv/db/model';
import type { CalcDef, CalcState, Solved, Output, Visual } from '../types';
import { tr, trf } from '@/i18n/tr';

const PREFIXES: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
function formatEngineering(value: number, unit: string, digits = 4): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIXES.find(([scale]) => absoluteValue >= scale * 0.9995) || PREFIXES[PREFIXES.length - 1];
  return `${+(value / scale).toPrecision(digits)} ${prefix}${unit}`;
}
const formatNumber = (value: number, digits = 4) => String(+value.toPrecision(digits));

/** 0 dBu is the voltage that puts 1 mW into 600 Ω: √(0.6) V. */
export const DBU_REF = Math.sqrt(0.6);
export type Unit = 'dBm' | 'dBW' | 'dBV' | 'dBu' | 'dBuV' | 'Vrms' | 'Vpk' | 'Vpp' | 'W';

/** a level in `unit` into an impedance -> rms volts */
export function rmsVoltageFromLevel(unit: Unit, level: number, impedance: number): number {
  switch (unit) {
    case 'dBm': return Math.sqrt(1e-3 * Math.pow(10, level / 10) * impedance);
    case 'dBW': return Math.sqrt(Math.pow(10, level / 10) * impedance);
    case 'dBV': return Math.pow(10, level / 20);
    case 'dBu': return DBU_REF * Math.pow(10, level / 20);
    case 'dBuV': return 1e-6 * Math.pow(10, level / 20);
    case 'Vrms': return level;
    case 'Vpk': return level / Math.SQRT2;
    case 'Vpp': return level / (2 * Math.SQRT2);
    case 'W': return Math.sqrt(level * impedance);
  }
}
/** @deprecated Use rmsVoltageFromLevel. */
export const toVrms = rmsVoltageFromLevel;
export const dbOfRatio = (ratio: number, power: boolean) => (power ? 10 : 20) * Math.log10(ratio);
export const ratioOfDb = (decibels: number, power: boolean) => Math.pow(10, decibels / (power ? 10 : 20));

const LAB: Record<Unit, string> = { dBm: 'dBm', dBW: 'dBW', dBV: 'dBV', dBu: 'dBu', dBuV: 'dBµV', Vrms: 'V rms', Vpk: 'V peak', Vpp: 'V peak to peak', W: 'W' };

function levels(unit: Unit, level: number, impedance: number) {
  const rmsVoltage = rmsVoltageFromLevel(unit, level, impedance), power = rmsVoltage * rmsVoltage / impedance;
  // a level that is 0 dB in exact arithmetic (30 dBm is 0 dBW) comes out as 1e-16 after the square root and the square: show it as 0
  const zeroNearZero = (value: number) => (Math.abs(value) < 1e-9 ? 0 : value);
  return { V: rmsVoltage, P: power, dBm: zeroNearZero(10 * Math.log10(power / 1e-3)), dBW: zeroNearZero(10 * Math.log10(power)), dBV: zeroNearZero(20 * Math.log10(rmsVoltage)), dBu: zeroNearZero(20 * Math.log10(rmsVoltage / DBU_REF)), dBuV: zeroNearZero(20 * Math.log10(rmsVoltage / 1e-6)), Vrms: rmsVoltage, Vpk: rmsVoltage * Math.SQRT2, Vpp: rmsVoltage * 2 * Math.SQRT2, W: power } as Record<string, number>;
}

const PREFIX_ROWS: [string, number][] = [['T', 1e12], ['G', 1e9], ['M', 1e6], ['k', 1e3], ['(none)', 1], ['m', 1e-3], ['µ', 1e-6], ['n', 1e-9], ['p', 1e-12], ['f', 1e-15]];

const activeTab = (state: CalcState) => state.c.tab || 'level';

function solve(state: CalcState): Solved {
  const values = { ...state.v };
  const activeTabName = activeTab(state);
  if (activeTabName === 'ratio') {
    const power = state.c.rkind === 'power';
    if (state.solve === 'ratio') values.ratio = ratioOfDb(values.db, power); else values.db = dbOfRatio(values.ratio, power);
    const other = dbOfRatio(values.ratio, !power);
    const outputs: Output[] = [
      { label: power ? 'Power ratio in dB' : 'Voltage ratio in dB', value: values.db, unit: 'dB', accent: state.solve !== 'ratio', digits: 4, text: `${formatNumber(values.db)} dB` },
      { label: 'Ratio', value: values.ratio, unit: '', accent: state.solve === 'ratio', digits: 4, text: formatNumber(values.ratio) },
      { label: power ? 'Same ratio taken as voltage' : 'Same ratio taken as power', value: other, unit: 'dB', digits: 4, text: `${formatNumber(other)} dB` },
      { label: power ? 'Voltage ratio' : 'Power ratio', value: power ? Math.sqrt(values.ratio) : values.ratio * values.ratio, unit: '', digits: 4, text: formatNumber(power ? Math.sqrt(values.ratio) : values.ratio * values.ratio) },
    ];
    const warnings = values.ratio <= 0 && state.solve !== 'ratio' ? ['A ratio has to be above zero.'] : [];
    return { v: values, outputs, warnings, extra: { tab: activeTabName, power } };
  }
  if (activeTabName === 'prefix') {
    const rows = PREFIX_ROWS.map(([prefix, multiplier]) => ({ p: prefix, m: multiplier, x: values.pv / multiplier }));
    const best = rows.filter(row => Math.abs(row.x) >= 1 && Math.abs(row.x) < 1000).pop() || rows[4];
    const outputs: Output[] = [
      { label: 'Engineering form', value: values.pv, unit: '', accent: true, digits: 4, text: `${formatNumber(best.x)} ${best.p === '(none)' ? '' : best.p}`.trim() },
    ];
    return { v: values, outputs, extra: { tab: activeTabName, rows } };
  }
  const unit = (state.c.unit || 'dBm') as Unit;
  const levelValues = levels(unit, values.x, values.z);
  const warnings: string[] = [];
  if (values.z <= 0) warnings.push('Impedance must be above zero. Enter a value above 0 Ω.');
  if (unit === 'W' && values.x <= 0) warnings.push('A power of zero or less has no level in dB. Enter a power above 0 W.');
  if ((unit === 'Vrms' || unit === 'Vpk' || unit === 'Vpp') && values.x <= 0) warnings.push('A voltage of zero or less has no level in dB. Enter a voltage above 0 V.');
  if (unit === 'dBu' || unit === 'dBV' || unit === 'dBuV') warnings.push('Voltage levels do not depend on the impedance. Watts and dBm do, so check the impedance.');
  const order: Unit[] = ['dBm', 'dBW', 'dBV', 'dBu', 'dBuV', 'Vrms', 'Vpk', 'Vpp', 'W'];
  const outputs: Output[] = order.filter(outputUnit => outputUnit !== unit).map(outputUnit => {
    const isDb = outputUnit.startsWith('dB');
    const value = levelValues[outputUnit];
    return { label: LAB[outputUnit], value, unit: isDb ? 'dB' : outputUnit === 'W' ? 'W' : 'V', digits: 4, accent: outputUnit === (unit === 'Vrms' ? 'dBm' : 'Vrms') || undefined, text: isDb ? `${formatNumber(value)} ${LAB[outputUnit]}` : formatEngineering(value, outputUnit === 'W' ? 'W' : 'V') + (outputUnit === 'Vrms' ? tr(' rms') : outputUnit === 'Vpk' ? tr(' peak') : outputUnit === 'Vpp' ? tr(' p-p') : '') };
  });
  return { v: values, outputs, warnings, extra: { tab: activeTabName, unit, l: levelValues } };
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
    { key: 'unit', label: 'Unit', value: 'dBm', when: state => activeTab(state) === 'level', options: (Object.keys(LAB) as Unit[]).map(unit => ({ value: unit, label: LAB[unit] })) },
    { key: 'rkind', label: 'Ratio of', value: 'voltage', when: state => activeTab(state) === 'ratio', options: [{ value: 'voltage', label: 'Voltage (20 log)' }, { value: 'power', label: 'Power (10 log)' }] },
  ],
  fields: [
    { key: 'x', label: 'Value', unit: '', value: 0, when: state => activeTab(state) === 'level', from: 'part:V', note: 'From a selected part it is its rms voltage: pick V rms' },
    { key: 'z', label: 'Impedance', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3]], value: 50, min: 1e-3, max: 1e9, when: state => activeTab(state) === 'level' },
    { key: 'ratio', label: 'Ratio', unit: '', value: 2, solvable: true, min: 1e-12, max: 1e12, when: state => activeTab(state) === 'ratio' },
    { key: 'db', label: 'Decibels', unit: 'dB', value: 6.0206, solvable: true, when: state => activeTab(state) === 'ratio' },
    { key: 'pv', label: 'Value', unit: '', units: PREFIX_ROWS.map(([prefix, multiplier]) => [prefix === '(none)' ? '1' : prefix, multiplier] as [string, number]), value: 4700, when: state => activeTab(state) === 'prefix' },
  ],
  solve,
  formulas: state => activeTab(state) === 'ratio'
    ? { title: 'Decibels', items: [{ lhs: 'dB', num: '20 · log10(V2 / V1) = 10 · log10(P2 / P1)' }, { lhs: 'ratio', num: '10^(dB / 20) for voltage, 10^(dB / 10) for power' }] }
    : { title: 'Levels', items: [
      { lhs: 'P', num: 'V² / Z' },
      { lhs: 'dBm', num: '10 · log10(P / 1 mW)' },
      { lhs: 'dBV', num: '20 · log10(V / 1 V)' },
      { lhs: 'dBu', num: '20 · log10(V / 0.7746 V)' },
      { lhs: 'V peak', num: '√2 · V rms, V p-p = 2 √2 · V rms (sine)' },
    ] },
  visuals: (_s, solved): Visual[] => {
    const tabName = solved.extra.tab;
    if (tabName === 'ratio') {
      const power = solved.extra.power;
      const refs = [-60, -40, -20, -10, -6, -3, 0, 3, 6, 10, 20, 40, 60];
      return [{ kind: 'table', title: 'Common values', head: ['dB', power ? 'Power ratio' : 'Voltage ratio'], rows: refs.map(decibels => [`${decibels} dB`, formatNumber(ratioOfDb(decibels, power), 4)]), highlight: refs.indexOf(Math.round(solved.v.db)) }];
    }
    if (tabName === 'prefix') {
      return [{ kind: 'table', title: 'The value in each prefix', head: ['Prefix', 'Value'], rows: solved.extra.rows.map((prefixRow: any) => [prefixRow.p, formatNumber(prefixRow.x, 6)]) }];
    }
    const order: Unit[] = ['dBm', 'dBW', 'dBV', 'dBu', 'dBuV', 'Vrms', 'Vpk', 'Vpp', 'W'];
    const levelValues = solved.extra.l;
    return [{ kind: 'table', title: trf('All levels into {z} Ω', { z: formatNumber(solved.v.z, 4) }), head: ['Unit', 'Value'], rows: order.map(unit => [LAB[unit], unit.startsWith('dB') ? `${formatNumber(levelValues[unit])} dB` : formatEngineering(levelValues[unit], unit === 'W' ? 'W' : 'V')]), highlight: order.indexOf(solved.extra.unit) }];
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

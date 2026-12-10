// Attenuator pads: resistive Pi and T pads matched to Z at both ends, for an attenuation in dB. With K = 10^(dB/20):
// Pi: shunt R1 = Z (K + 1) / (K - 1), series R2 = Z (K² - 1) / (2K); T: series R1 = Z (K - 1) / (K + 1),
// shunt R2 = 2 Z K / (K² - 1). Rounded to an E series the pad is worked out again: the attenuation it really gives
// between Z and Z, and the impedance it shows. The placed check: source with RS = Z, the pad, a load of Z, AC analysis.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext, type CalcAction } from '../types';
import type { Op } from '../../editor/docops';
import { eng } from '../../shell/format';
import { ladderH, ladderZin, nearest, cabs, signedFixed, type El } from '../lib/num';
import { ladderOps } from '../lib/ladder';
import { ladderSketch } from '../lib/sketch';
import { defaults as advDefaults } from '../adv/atten/defaults';
import { tr, trf } from '@/i18n/tr';

const isT = (state: CalcState) => state.c.tab === 'T';

/** the exact pad resistors for `db` between `z` and `z` */
export function padValues(topology: boolean, db: number, impedance: number): [number, number] {
  const attenuationFactor = 10 ** (db / 20);
  return topology ? [impedance * (attenuationFactor - 1) / (attenuationFactor + 1), 2 * impedance * attenuationFactor / (attenuationFactor * attenuationFactor - 1)] : [impedance * (attenuationFactor + 1) / (attenuationFactor - 1), impedance * (attenuationFactor * attenuationFactor - 1) / (2 * attenuationFactor)];
}
export function padEls(topology: boolean, resistanceR1: number, resistanceR2: number): El[] {
  return topology ? [{ at: 'series', t: 'R', v: resistanceR1, id: 'R1' }, { at: 'shunt', t: 'R', v: resistanceR2, id: 'R2' }, { at: 'series', t: 'R', v: resistanceR1, id: 'R3' }]
    : [{ at: 'shunt', t: 'R', v: resistanceR1, id: 'R1' }, { at: 'series', t: 'R', v: resistanceR2, id: 'R2' }, { at: 'shunt', t: 'R', v: resistanceR1, id: 'R3' }];
}
/** what a pad really does between z and z: attenuation (dB, against a matched through line) and input impedance */
export function padActual(topology: boolean, resistanceR1: number, resistanceR2: number, impedance: number) {
  const els = padEls(topology, resistanceR1, resistanceR2);
  const transferMagnitude = cabs(ladderH(els, impedance, impedance, 1e3));
  return { db: -20 * Math.log10(transferMagnitude / 0.5), zin: cabs(ladderZin(els, impedance, 1e3)), els, gainAbs: 20 * Math.log10(transferMagnitude) };
}

function solve(state: CalcState): Solved {
  const topology = isT(state), attenuationDb = state.v.db, impedance = state.v.z;
  const [exactR1, exactR2] = padValues(topology, attenuationDb, impedance);
  const standardSeries = state.c.e ?? 'exact';
  const resistanceR1 = nearest(exactR1, standardSeries), resistanceR2 = nearest(exactR2, standardSeries);
  const actual = padActual(topology, resistanceR1, resistanceR2, impedance);
  const warnings: string[] = [];
  if (!(attenuationDb > 0)) warnings.push('Enter an attenuation above 0 dB.');
  return {
    v: state.v,
    outputs: [
      { label: topology ? 'R1, R3 series' : 'R1, R3 shunt', value: resistanceR1, unit: 'Ω', accent: true },
      { label: topology ? 'R2 shunt' : 'R2 series', value: resistanceR2, unit: 'Ω', accent: true },
      { label: 'Attenuation', value: actual.db, unit: 'dB', text: `${actual.db.toFixed(2)} dB` },
      { label: 'Error', value: actual.db - attenuationDb, unit: 'dB', text: `${signedFixed(actual.db - attenuationDb, 2)} dB` },
      { label: 'Input impedance', value: actual.zin, unit: 'Ω', digits: 4 },
    ],
    warnings,
    extra: { t: topology, r1: resistanceR1, r2: resistanceR2, e1: exactR1, e2: exactR2, act: actual, z: impedance, db: attenuationDb },
  };
}

function visuals(state: CalcState, solved: Solved): Visual[] {
  const { t: topology, r1: resistanceR1, r2: resistanceR2, e1: exactR1, e2: exactR2, z: impedance, db } = solved.extra;
  if (!(db > 0) || !(impedance > 0)) return [];
  const rows = ['exact', 'E12', 'E24', 'E96'].map(name => {
    const nearestR1 = nearest(exactR1, name), nearestR2 = nearest(exactR2, name), actualPad = padActual(topology, nearestR1, nearestR2, impedance);
    return [name === 'exact' ? 'Exact' : name, eng(nearestR1, 'Ω'), eng(nearestR2, 'Ω'), `${actualPad.db.toFixed(3)} dB`, `${signedFixed(actualPad.db - db, 3)} dB`, eng(actualPad.zin, 'Ω')];
  });
  return [
    { kind: 'schematic', title: topology ? 'T pad' : 'Pi pad', ...ladderSketch(padEls(topology, resistanceR1, resistanceR2), { inName: `IN ${eng(impedance, 'Ω')}`, outName: `OUT ${eng(impedance, 'Ω')}` }) },
    { kind: 'table', title: 'By series', head: ['Values', topology ? 'R1, R3' : 'R1, R3', 'R2', 'Attenuation', 'Error', 'Input Z'], rows, highlight: ['exact', 'E12', 'E24', 'E96'].indexOf(state.c.e ?? 'exact') },
  ];
}

function placeOps(_s: CalcState, solved: Solved, ctx: CalcContext): Op[] {
  const { t: topology, r1: resistanceR1, r2: resistanceR2, z: impedance } = solved.extra;
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: 1000 } }, rs: impedance, els: padEls(topology, +resistanceR1.toPrecision(6), +resistanceR2.toPrecision(6)), rl: impedance }, ctx.placeAt);
}
const actions: CalcAction[] = [
  {
    id: 'ac', label: 'Place and run AC analysis', primary: true, ops: placeOps,
    open: (_s, solved) => {
      const { act: actual } = solved.extra, gainDb = actual.gainAbs as number;
      return {
        view: 'split',
        analysis: { kind: 'ac', args: { source: 'V1', fStart: 10, fStop: 1e6, ppd: 20 } },
        // a matched source halves the voltage: OUT is the pad's attenuation plus 6.02 dB below the source
        measurements: [{ name: 'Pad gain at 1 kHz', kind: 'gain', signal: 'V(OUT)', args: { at: 1000 }, min: +(gainDb - 0.02).toFixed(3), max: +(gainDb + 0.02).toFixed(3) }],
        note: trf("Placed the pad between a {z} source and load. OUT must be {db} dB below the source: the pad's {pad} dB plus 6.02 dB of the matched source.", { z: eng(solved.extra.z, 'Ω'), db: (-gainDb).toFixed(2), pad: actual.db.toFixed(2) }),
      };
    },
  },
  { id: 'place', label: 'Place as circuit', ops: placeOps, open: { view: 'schematic', note: 'Placed the pad with a matched source and load, and probes IN and OUT.' } },
  {
    id: 'apply', label: (_s, ctx) => { const selectedResistors = ctx.selection.filter(part => part.type === 'res'); return selectedResistors.length >= 3 ? trf('Apply to selected resistors ({ids})', { ids: selectedResistors.slice(0, 3).map(part => part.id).join(', ') }) : tr('Apply to selected resistors'); },
    when: (_s, ctx) => ctx.selection.filter(part => part.type === 'res').length >= 3,
    ops: (_s, solved, ctx) => { const selectedResistors = ctx.selection.filter(part => part.type === 'res'); return [solved.extra.r1, solved.extra.r2, solved.extra.r1].map((resistance, i: number) => ({ op: 'set', id: selectedResistors[i].id, key: 'r', value: +resistance.toPrecision(6) } as Op)); },
  },
];

const def: CalcDef = {
  id: 'atten', title: 'Attenuator pads', group: 'Circuit',
  icon: '<rect x="4" y="6" width="22" height="18"/><path d="M8 6v18M22 6v18M8 11h14"/>',
  blurb: 'Pi and T resistive pads for an attenuation and an impedance, with the nearest standard values and the attenuation and match they give.',
  keywords: ['attenuator', 'pad', 'pi pad', 't pad', 'db', 'attenuation', 'matched', '50 ohm', 'resistive', 'impedance'],
  choices: [
    { key: 'tab', label: 'Pad', value: 'PI', options: [{ value: 'PI', label: 'Pi pad' }, { value: 'T', label: 'T pad' }] },
    { key: 'e', label: 'Part values', value: 'E24', options: [{ value: 'exact', label: 'Exact' }, { value: 'E12', label: 'Nearest E12' }, { value: 'E24', label: 'Nearest E24' }, { value: 'E96', label: 'Nearest E96' }] },
  ],
  fields: [
    { key: 'db', label: 'Attenuation', unit: 'dB', value: 10, min: 0 },
    { key: 'z', label: 'Impedance', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3]], value: 50, min: 0 },
  ],
  solve, visuals, actions,
  formulas: state => ({
    title: isT(state) ? 'T pad, K = 10<sup>dB/20</sup>' : 'Pi pad, K = 10<sup>dB/20</sup>',
    items: isT(state) ? [{ lhs: 'R<sub>1</sub>', num: 'Z (K − 1)', den: 'K + 1' }, { lhs: 'R<sub>2</sub>', num: '2ZK', den: 'K<sup>2</sup> − 1' }] : [{ lhs: 'R<sub>1</sub>', num: 'Z (K + 1)', den: 'K − 1' }, { lhs: 'R<sub>2</sub>', num: 'Z (K<sup>2</sup> − 1)', den: '2K' }],
  }),
  related: ['divider', 'filter', 'reactance'],
  source: 'Symmetric matched pads (Reference Data for Radio Engineers, ITT). The attenuation is the insertion loss between Z and Z.',
  advanced: {
    load: () => import('../adv/atten/view'),
    defaults: () => advDefaults(),
    // Simple Z is port 1 and port 2 of the Advanced pad; an Advanced edit of port 2 alone leaves Simple Z alone
    links: [{ simple: 'db', adv: 'db' }, { simple: 'z', adv: 'z1' }, { simple: 'z', adv: 'z2', toSimple: () => NaN }],
    choiceLinks: [{ simple: 'tab', adv: 'topo', map: { PI: 'pi', T: 't' } }, { simple: 'e', adv: 'series' }],
  },
};
register(def);
export default def;

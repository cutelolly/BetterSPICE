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

const isT = (s: CalcState) => s.c.tab === 'T';

/** the exact pad resistors for `db` between `z` and `z` */
export function padValues(t: boolean, db: number, z: number): [number, number] {
  const k = 10 ** (db / 20);
  return t ? [z * (k - 1) / (k + 1), 2 * z * k / (k * k - 1)] : [z * (k + 1) / (k - 1), z * (k * k - 1) / (2 * k)];
}
export function padEls(t: boolean, r1: number, r2: number): El[] {
  return t ? [{ at: 'series', t: 'R', v: r1, id: 'R1' }, { at: 'shunt', t: 'R', v: r2, id: 'R2' }, { at: 'series', t: 'R', v: r1, id: 'R3' }]
    : [{ at: 'shunt', t: 'R', v: r1, id: 'R1' }, { at: 'series', t: 'R', v: r2, id: 'R2' }, { at: 'shunt', t: 'R', v: r1, id: 'R3' }];
}
/** what a pad really does between z and z: attenuation (dB, against a matched through line) and input impedance */
export function padActual(t: boolean, r1: number, r2: number, z: number) {
  const els = padEls(t, r1, r2);
  const h = cabs(ladderH(els, z, z, 1e3));
  return { db: -20 * Math.log10(h / 0.5), zin: cabs(ladderZin(els, z, 1e3)), els, gainAbs: 20 * Math.log10(h) };
}

function solve(s: CalcState): Solved {
  const t = isT(s), db = s.v.db, z = s.v.z;
  const [e1, e2] = padValues(t, db, z);
  const ser = s.c.e ?? 'exact';
  const r1 = nearest(e1, ser), r2 = nearest(e2, ser);
  const act = padActual(t, r1, r2, z);
  const warnings: string[] = [];
  if (!(db > 0)) warnings.push('Enter an attenuation above 0 dB.');
  return {
    v: s.v,
    outputs: [
      { label: t ? 'R1, R3 series' : 'R1, R3 shunt', value: r1, unit: 'Ω', accent: true },
      { label: t ? 'R2 shunt' : 'R2 series', value: r2, unit: 'Ω', accent: true },
      { label: 'Attenuation', value: act.db, unit: 'dB', text: `${act.db.toFixed(2)} dB` },
      { label: 'Error', value: act.db - db, unit: 'dB', text: `${signedFixed(act.db - db, 2)} dB` },
      { label: 'Input impedance', value: act.zin, unit: 'Ω', digits: 4 },
    ],
    warnings,
    extra: { t, r1, r2, e1, e2, act, z, db },
  };
}

function visuals(s: CalcState, r: Solved): Visual[] {
  const { t, r1, r2, e1, e2, z, db } = r.extra;
  if (!(db > 0) || !(z > 0)) return [];
  const rows = ['exact', 'E12', 'E24', 'E96'].map(name => {
    const a = nearest(e1, name), b = nearest(e2, name), x = padActual(t, a, b, z);
    return [name === 'exact' ? 'Exact' : name, eng(a, 'Ω'), eng(b, 'Ω'), `${x.db.toFixed(3)} dB`, `${signedFixed(x.db - db, 3)} dB`, eng(x.zin, 'Ω')];
  });
  return [
    { kind: 'schematic', title: t ? 'T pad' : 'Pi pad', ...ladderSketch(padEls(t, r1, r2), { inName: `IN ${eng(z, 'Ω')}`, outName: `OUT ${eng(z, 'Ω')}` }) },
    { kind: 'table', title: 'By series', head: ['Values', t ? 'R1, R3' : 'R1, R3', 'R2', 'Attenuation', 'Error', 'Input Z'], rows, highlight: ['exact', 'E12', 'E24', 'E96'].indexOf(s.c.e ?? 'exact') },
  ];
}

function placeOps(_s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const { t, r1, r2, z } = r.extra;
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: 1000 } }, rs: z, els: padEls(t, +r1.toPrecision(6), +r2.toPrecision(6)), rl: z }, ctx.placeAt);
}
const actions: CalcAction[] = [
  {
    id: 'ac', label: 'Place and run AC analysis', primary: true, ops: placeOps,
    open: (_s, r) => {
      const { act } = r.extra, g = act.gainAbs as number;
      return {
        view: 'split',
        analysis: { kind: 'ac', args: { source: 'V1', fStart: 10, fStop: 1e6, ppd: 20 } },
        // a matched source halves the voltage: OUT is the pad's attenuation plus 6.02 dB below the source
        measurements: [{ name: 'Pad gain at 1 kHz', kind: 'gain', signal: 'V(OUT)', args: { at: 1000 }, min: +(g - 0.02).toFixed(3), max: +(g + 0.02).toFixed(3) }],
        note: trf("Placed the pad between a {z} source and load. OUT must be {db} dB below the source: the pad's {pad} dB plus 6.02 dB of the matched source.", { z: eng(r.extra.z, 'Ω'), db: (-g).toFixed(2), pad: act.db.toFixed(2) }),
      };
    },
  },
  { id: 'place', label: 'Place as circuit', ops: placeOps, open: { view: 'schematic', note: 'Placed the pad with a matched source and load, and probes IN and OUT.' } },
  {
    id: 'apply', label: (_s, ctx) => { const rs = ctx.selection.filter(p => p.type === 'res'); return rs.length >= 3 ? trf('Apply to selected resistors ({ids})', { ids: rs.slice(0, 3).map(p => p.id).join(', ') }) : tr('Apply to selected resistors'); },
    when: (_s, ctx) => ctx.selection.filter(p => p.type === 'res').length >= 3,
    ops: (_s, r, ctx) => { const rs = ctx.selection.filter(p => p.type === 'res'); return [r.extra.r1, r.extra.r2, r.extra.r1].map((v: number, i: number) => ({ op: 'set', id: rs[i].id, key: 'r', value: +v.toPrecision(6) } as Op)); },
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
  formulas: s => ({
    title: isT(s) ? 'T pad, K = 10<sup>dB/20</sup>' : 'Pi pad, K = 10<sup>dB/20</sup>',
    items: isT(s) ? [{ lhs: 'R<sub>1</sub>', num: 'Z (K − 1)', den: 'K + 1' }, { lhs: 'R<sub>2</sub>', num: '2ZK', den: 'K<sup>2</sup> − 1' }] : [{ lhs: 'R<sub>1</sub>', num: 'Z (K + 1)', den: 'K − 1' }, { lhs: 'R<sub>2</sub>', num: 'Z (K<sup>2</sup> − 1)', den: '2K' }],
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

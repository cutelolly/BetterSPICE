// Crystal load capacitors: C1 = C2 = 2 (CL - Cstray), parts per million against hertz, pullability and the critical
// transconductance an oscillator needs. Method of the crystal makers' application notes (Abracon AN "Load capacitance
// and Pierce oscillators", NXP AN2867 and Epson's crystal guide):
//   CL = C1 C2 / (C1 + C2) + Cstray,  pulling = Cm / (2 (C0 + CL)^2),  gm,crit = 4 ESR (2 pi f)^2 (C0 + CL)^2
// The placed circuit is not offered: the amplifier of a Pierce oscillator (gate or transistor, bias, drive resistor) is
// the user's choice, so the calculator writes the load capacitors and the crystal's CL instead.
import { register, type CalcDef, type CalcState, type Solved, type Visual } from '../types';
import type { Op } from '../../editor/docops';
import { defaultsXtal } from '../adv/crystal/data';
import { tr, trf } from '@/i18n/tr';

const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const stdNear = (x: number) => { if (!(x > 0) || !isFinite(x)) return x; const d0 = Math.floor(Math.log10(x)); let best = x, e = Infinity; for (let d = d0 - 1; d <= d0 + 1; d++) for (const k of E12) { const v = +(k * 10 ** d).toPrecision(3); const q = Math.abs(Math.log(v / x)); if (q < e) { e = q; best = v; } } return best; };
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function fmt(v: number, unit = ''): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + unit;
  const a = Math.abs(v);
  const [m, p] = PREFIX.find(([k]) => a >= k * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(v / m).toPrecision(3)} ${p}${unit}`;
}

/** load capacitance seen by the crystal for two load capacitors and the stray capacitance */
export const loadCap = (c1: number, c2: number, cs: number) => c1 * c2 / (c1 + c2) + cs;
/** the two equal load capacitors for a load capacitance */
export const loadCapsFor = (cl: number, cs: number) => 2 * (cl - cs);
/** pulling sensitivity in ppm per pF at load capacitance cl */
export const pullability = (cm: number, c0: number, cl: number) => cm / (2 * (c0 + cl) ** 2) * 1e-6;
/** critical transconductance (S) the amplifier must beat */
export const gmCrit = (esr: number, f: number, c0: number, cl: number) => 4 * esr * (2 * Math.PI * f) ** 2 * (c0 + cl) ** 2;

function solve(s: CalcState): Solved {
  const v: Record<string, number> = { ...s.v };
  const warnings: string[] = [];
  const { cstray, freq, ppm, c0, cm, esr, gm: gmAmp } = s.v;
  if (s.solve === 'cl') v.cl = loadCap(s.v.c1, s.v.c1, cstray); else v.c1 = loadCapsFor(s.v.cl, cstray);
  const cl = v.cl;
  const c1 = v.c1;
  if (c1 <= 0) warnings.push('The stray capacitance is as large as the load capacitance, so no positive capacitor gives the wanted CL. Check the crystal CL and the board stray value (2 to 5 pF is usual).');
  const c1s = c1 > 0 ? stdNear(c1) : 0;
  const clAct = c1s > 0 ? loadCap(c1s, c1s, cstray) : NaN;
  const pull = pullability(cm, c0, cl);
  // a larger load capacitance pulls the crystal below its marked frequency: f = fs (1 + Cm / (2 (C0 + CL))), so the exact
  // error is Cm / 2 (1 / (C0 + CL') - 1 / (C0 + CL)), the relation the engine's xtal uses (the pulling figure is its slope)
  const errPpm = cm / 2 * (1 / (c0 + clAct) - 1 / (c0 + cl)) * 1e6;
  const df = freq * ppm * 1e-6;
  const gm = gmCrit(esr, freq, c0, cl);
  if (c1 > 0 && c1 < 5e-12) warnings.push('Load capacitors under about 5 pF are dominated by the pin and trace capacitance. Treat the result as a starting point and measure the stray capacitance.');
  if (Math.abs(errPpm) > 10) warnings.push(errPpm < 0
    ? trf('The standard E12 capacitor puts the crystal {ppm} ppm below its marked frequency. Use two capacitors in parallel or tune on the board.', { ppm: +Math.abs(errPpm).toFixed(1) })
    : trf('The standard E12 capacitor puts the crystal {ppm} ppm above its marked frequency. Use two capacitors in parallel or tune on the board.', { ppm: +Math.abs(errPpm).toFixed(1) }));
  if (cl > 0 && cl < 6e-12) warnings.push('Crystals with a CL under 6 pF are very sensitive to stray capacitance.');
  if (gmAmp / gm < 5) warnings.push(trf('The amplifier gm of {gm} mA/V gives a gain margin of {margin}, below the 5 that AN2867 asks for. Use a crystal with a lower ESR or CL, or an amplifier with at least {need} mA/V.', { gm: +(gmAmp * 1e3).toPrecision(3), margin: +(gmAmp / gm).toPrecision(2), need: +(gm * 5e3).toPrecision(3) }));
  if (cl > 32e-12) warnings.push('A CL above 32 pF is unusual and makes start-up harder because the amplifier needs more gain.');
  const outputs: Solved['outputs'] = [
    { label: s.solve === 'cl' ? 'Load capacitance CL' : 'C1 = C2', value: s.solve === 'cl' ? cl : c1, unit: 'F', accent: true },
    ...(s.solve === 'cl' ? [] : [{ label: 'Nearest E12', value: c1s, unit: 'F' }, { label: 'CL with it', value: clAct, unit: 'F' }, { label: 'Error with it', value: errPpm, unit: 'ppm', digits: 3 }]),
    { label: 'Tolerance', value: df, unit: 'Hz', text: `±${fmt(df, 'Hz')}` },
    { label: 'Pulling', value: pull, unit: 'ppm/pF' },
    { label: 'gm critical', value: gm, unit: 'S', text: `${+(gm * 1e3).toPrecision(3)} mA/V` },
    { label: 'Gain margin', value: gmAmp / gm, unit: '', text: `${+(gmAmp / gm).toPrecision(3)}×` },
    { label: 'gm for margin 5', value: gm * 5, unit: 'S', text: `${+(gm * 5e3).toPrecision(3)} mA/V` },
  ];
  return { v, outputs, warnings, extra: { cl, c1, c1s, cs: cstray, df, pull, gm, errPpm } };
}

const svgFor = (e: any): string => {
  const t = (x: number, y: number, txt: string, col = '#888', a = 'middle') => `<text x="${x}" y="${y}" fill="${col}" font-size="12" font-family="monospace" text-anchor="${a}">${txt}</text>`;
  const gnd = (x: number) => `<path d="M${x} 76v10M${x - 10} 86h20M${x - 6} 91h12M${x - 2} 96h4"/>`;
  let s = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square">`;
  s += `<path d="M30 40H125M175 40H270M60 40v14M60 62v14M240 40v14M240 62v14"/><path d="M50 54h20M50 62h20M230 54h20M230 62h20"/>`;
  s += `<path d="M125 28v24M175 28v24M135 28v24M165 28v24M125 40h10M165 40h10" stroke="#FF6B00"/><rect x="135" y="30" width="30" height="20" stroke="#FF6B00"/>`;
  s += gnd(60) + gnd(240) + '</g>';
  s += t(150, 66, 'crystal', '#FF6B00') + t(60, 112, `C1 ${fmt(e.c1, 'F')}`, '#3B82F6') + t(240, 112, `C2 ${fmt(e.c1, 'F')}`, '#3B82F6');
  s += t(150, 132, `CL = C1 · C2 / (C1 + C2) + Cstray = ${fmt(e.cl, 'F')}`, '#888');
  return s;
};

function visuals(_s: CalcState, r: Solved): Visual[] {
  const e = r.extra;
  return [{ kind: 'svg', title: 'Crystal and load capacitors', svg: svgFor(e), w: 300, h: 140 }];
}

const def: CalcDef = {
  id: 'crystal', title: 'Crystal load capacitors', group: 'Parts',
  icon: '<rect x="11" y="7" width="8" height="16"/><path d="M7 7v16M23 7v16M3 15h4M23 15h4"/>',
  blurb: 'The two load capacitors for a crystal, the frequency tolerance in hertz, pulling and the transconductance an oscillator needs.',
  keywords: ['crystal', 'xtal', 'load capacitor', 'oscillator', 'pierce', 'ppm', 'cl', 'quartz', 'stray', 'pullability', 'resonator'],
  fields: [
    { key: 'cl', label: 'Crystal load capacitance CL', unit: 'F', units: [['pF', 1e-12]], value: 18e-12, min: 1e-12, max: 100e-12, from: 'part:cl', when: s => s.solve !== 'cl', note: 'From the crystal datasheet.' },
    { key: 'cstray', label: 'Stray capacitance', unit: 'F', units: [['pF', 1e-12]], value: 3e-12, min: 0, max: 50e-12, note: 'Pins, traces and the amplifier input. 2 to 5 pF is typical.' },
    { key: 'c1', label: 'C1 = C2', unit: 'F', units: [['pF', 1e-12]], value: 30e-12, min: 1e-13, max: 200e-12, solvable: true },
    { key: 'freq', label: 'Frequency', unit: 'Hz', units: [['kHz', 1e3], ['MHz', 1e6]], value: 16e6, min: 1e3, from: 'part:freq' },
    { key: 'ppm', label: 'Tolerance', unit: 'ppm', value: 20, min: 0, note: 'Plus and minus, including stability if the datasheet adds it.' },
    { key: 'c0', label: 'Shunt capacitance C0', unit: 'F', units: [['pF', 1e-12]], value: 3e-12, min: 1e-13, from: 'part:c0' },
    { key: 'cm', label: 'Motional capacitance C1 of the crystal', unit: 'F', units: [['fF', 1e-15]], value: 7e-15, min: 1e-16, from: 'part:cm' },
    { key: 'esr', label: 'ESR', unit: 'Ω', value: 40, min: 1, from: 'part:esr' },
    { key: 'gm', label: 'Amplifier gm', unit: 'A/V', units: [['µA/V', 1e-6], ['mA/V', 1e-3]], value: 5e-3, min: 1e-7, note: 'From the MCU datasheet. The gain margin is gm over gm critical and must be 5 or more.' },
  ],
  solveDefault: 'c1',
  solve,
  formulas: () => ({
    title: 'Formulas', items: [
      { lhs: 'CL', num: 'C1 · C2 / (C1 + C2) + Cstray' },
      { lhs: 'C1 = C2', num: '2 · (CL − Cstray)' },
      { lhs: 'Δf', num: 'f · ppm', den: '10<sup>6</sup>' },
      { lhs: 'pulling', num: 'Cm', den: '2 · (C0 + CL)<sup>2</sup>' },
      { lhs: 'gm<sub>crit</sub>', num: '4 · ESR · (2π f)<sup>2</sup> · (C0 + CL)<sup>2</sup>' },
    ],
  }),
  visuals,
  actions: [
    {
      id: 'apply', label: (_s, c) => { const caps = c.selection.filter(p => p.type === 'cap').length; return caps >= 2 ? tr('Apply to the selected load capacitors') : tr('Apply to the selected crystal and capacitors'); },
      primary: true,
      when: (_s, c) => c.selection.some(p => p.type === 'cap' || p.type === 'xtal'),
      ops: (_s, r, c) => {
        const out: Op[] = [];
        for (const p of c.selection) {
          if (p.type === 'cap') out.push({ op: 'set', id: p.id, key: 'c', value: r.extra.c1s > 0 ? r.extra.c1s : r.extra.c1 });
          else if (p.type === 'xtal') out.push({ op: 'set', id: p.id, key: 'cl', value: r.extra.cl });
        }
        return out;
      },
    },
  ],
  advanced: {
    load: () => import('../adv/crystal/view'),
    defaults: defaultsXtal,
    links: [
      { simple: 'cl', adv: 'x.cl' }, { simple: 'cstray', adv: 'b.cs' }, { simple: 'c1', adv: 'b.c1' }, { simple: 'freq', adv: 'x.f' }, { simple: 'ppm', adv: 'x.tol' },
      { simple: 'c0', adv: 'x.c0' }, { simple: 'cm', adv: 'x.cm' }, { simple: 'esr', adv: 'x.esr' }, { simple: 'gm', adv: 'o.gm' },
    ],
  },
  related: ['timer555', 'led', 'thermal'],
  source: 'Crystal makers\' application notes (Abracon, NXP AN2867, Epson): CL = C1 C2 / (C1 + C2) + Cstray, pulling from the motional capacitance, critical transconductance 4 ESR (2 pi f)^2 (C0 + CL)^2.',
};
register(def);

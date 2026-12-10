// "Place with this model" of the regulator picker: the vendor regulator as its subcircuit (catalog pins, model and lib)
// with the power stage around it, drawn with wires (no label ties): the input source and capacitor on a rail over the
// part, the switch node to the inductor and the output bank, the feedback divider from the output, the bootstrap,
// soft-start, VCC and compensation parts, and the load. The pin roles come from the vendor pin names; a pin whose role
// is not known is left open and named in the note. Pure (tested with bspice check-drawing).
import type { CalcContext, CalcOpen } from '../../types';
import type { Op as EditOp } from '../../../editor/docops';
import * as M from './model';
import type { Design, Result, Reg } from './model';
import { normalizeAdvancedBuckDesign } from './keys';
import { pinsOf } from './place';

const { eng } = M;
type Pt = [number, number];
export type Role = 'vin' | 'en' | 'gnd' | 'sw' | 'boot' | 'vout' | 'fb' | 'comp' | 'ss' | 'vcc' | 'open';
const base = (n: string) => n.replace(/_\d+$/, '').toUpperCase();
/** the role of a vendor pin, from its name (TI naming) */
export function pinRole(name: string): Role {
  const n = base(name);
  if (/^(P?VIN\d?|AVIN|PVIN\d?|VINP|VI|IN|VBAT|VSUP)$/.test(n)) return 'vin';
  // enable inputs that run when pulled high (a name ending _N or ON_OFF is left open: its sense is not certain)
  if (/^(EN|ENABLE|EN_?A|SHDN_BAR|SHDN|RUN|UVLO|SS_ENA)$/.test(n)) return 'en';
  if (/^(A?GND\d?|PGND\d?|SGND|RTN|PWPD|PWRPD|POWERPAD|PAD|EP|ETPAD|EXP|DAP|THERMALPAD|THERMAL_PAD|GND_?PAD)$/.test(n)) return 'gnd';
  if (/^(SW\d?|PH|LX\d?|LL|L|VSWITCH)$/.test(n)) return 'sw';
  if (/^(BOOT|VBST|CBOOT|BST|HB|CB|BOOST)$/.test(n)) return 'boot';
  if (/^(VOS|VOUT|VO|OUT)$/.test(n)) return 'vout';
  if (/^(FB|VFB|VSENSE|V_SNS|VSNS|FDBACK)$/.test(n)) return 'fb';
  if (/^(COMP|VC|ITH)$/.test(n)) return 'comp';
  if (/^(SS|SS_TR|SS_TRK|TR)$/.test(n)) return 'ss';
  if (/^(VCC|VREG5|VDD|BIAS|VBIAS|BP|VREG|VCCX)$/.test(n)) return 'vcc';
  return 'open';
}
export interface RegPlaceCheck { ok: boolean; why?: string; roles: { name: string; role: Role }[]; open: string[] }
/** whether the part can be placed this way, and the role of each pin */
export function regPlaceable(q: Reg, stage: 'buck' | 'boost', vref: number | null): RegPlaceCheck {
  const pins = q.pinList ?? (q.pins ? q.pins.split(/\s+/) : []);
  const roles = pins.map(name => ({ name, role: pinRole(name) }));
  const open = roles.filter(r => r.role === 'open' && !/^NC/i.test(r.name)).map(r => r.name);
  const has = (r: Role) => roles.some(x => x.role === r);
  const no = (why: string): RegPlaceCheck => ({ ok: false, why, roles, open });
  if (!pins.length) return no('The catalog has no pin list for this model.');
  if (q.kind === 'ctrl') return no('A controller drives external FETs and a current-sense network. Place it from the library and draw the power stage.');
  if (q.topo !== stage && !q.topos?.includes(stage)) return no(`The part is a ${q.topo} regulator.`);
  if (/^(FB|VFB|EN)[2-9]$/.test(pins.map(base).find(n => /^(FB|VFB|EN)[2-9]$/.test(n)) ?? '')) return no('A regulator with two or more channels. Place it from the library.');
  if (!has('vin') || !has('sw') || !has('gnd')) return no('The pin names do not show the input, the switch node and the ground.');
  if (!has('fb') && !has('vout')) return no('No feedback or output-sense pin in the pin list.');
  if (has('fb') && !(vref && vref > 0)) return no('Vref is not in the catalog. Enter it from the datasheet to size the divider.');
  return { ok: true, roles, open };
}

/** The circuit around the part. Returns null when it cannot be placed (see regPlaceable). */
export function regPlacement(d: Design, r: Result, q: Reg, vref: number | null) {
  d = normalizeAdvancedBuckDesign(d);
  const chk = regPlaceable(q, d.stage, vref);
  if (!chk.ok) return null;
  const B = d.stage === 'boost', p = d.p, vin = p.inputVoltageNominal, vout = p.outputVoltage, rl = vout / p.outputCurrentMax;
  const roles = chk.roles;
  // sides: input and enable on top (the boot pin last, rightmost), ground at the bottom, switch node, output sense and
  // feedback on the right (the boost output pin under the switch node), the rest on the left
  const side = (x: { role: Role }) => (x.role === 'vin' || x.role === 'en' || x.role === 'boot' ? 't' : x.role === 'gnd' ? 'b' : x.role === 'sw' || x.role === 'vout' || x.role === 'fb' ? 'r' : 'l');
  // the pins in the drawing's order (the pinout): per side, by role, then in node order; `pinmap` takes each drawn pin
  // to its subcircuit node
  const rank: Record<Role, number> = { vin: 0, en: 1, boot: 2, sw: 0, vout: 1, fb: 2, comp: 0, ss: 1, vcc: 2, open: 3, gnd: 0 };
  const ord = roles.map((_, i) => i).sort((a, b) => 'trbl'.indexOf(side(roles[a])) - 'trbl'.indexOf(side(roles[b])) || rank[roles[a].role] - rank[roles[b].role] || a - b);
  const names = roles.map((x, i) => `${x.name.replace(/[:\s]+/g, '_') || String(i + 1)}`);
  const seen = new Map<string, number>();
  const uniq = names.map(n => { const k = (seen.get(n) ?? 0) + 1; seen.set(n, k); return k > 1 ? `${n}_${k}` : n; });
  const pinout = ord.map(i => `${uniq[i]}:${side(roles[i])}`).join(' ');
  const ic = { type: 'subckt', p: { model: q.model, lib: q.lib, libSource: 'raw', modelId: q.id, title: q.mpn, pinout, pinmap: ord } };
  const vrefUsed = vref ?? NaN, hasFb = roles.some(x => x.role === 'fb');
  const r2 = 10e3, r1 = hasFb ? +(r2 * (vout / vrefUsed - 1)).toPrecision(4) : NaN;
  const pl = M.placed(d, r, 1);
  const parts: string[] = [];
  const ops = (ctx: CalcContext): EditOp[] => {
    const out: EditOp[] = [];
    const [ox, oy] = ctx.placeAt;
    const at0: Pt = [ox + 40, oy + 14];
    const pins = pinsOf({ type: 'subckt', p: ic.p }, at0);
    const add = (id: string, type: string, at: Pt, rot = 0, pp?: Record<string, any>, variant?: string) => { out.push({ op: 'add', part: { id, type, at, rot, p: pp, ...(variant ? { variant } : {}) } } as EditOp); parts.push(id); };
    const w = (a: Pt, b: Pt) => { if (a[0] !== b[0] || a[1] !== b[1]) out.push({ op: 'wire', a, b } as EditOp); };
    const path = (...pts: Pt[]) => { for (let i = 0; i + 1 < pts.length; i++) w(pts[i], pts[i + 1]); };
    let g = 0;
    const gnd = (at: Pt) => add(`GND_RG_${++g}`, 'gnd', at);
    add('U_REG', 'subckt', at0, 0, ic.p);
    const P = ord.map((i, j) => ({ ...roles[i], pt: pins[j] as Pt, side: side(roles[i]) }));
    const xs = pins.map(q => q[0]), ys = pins.map(q => q[1]);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bot = Math.max(...ys);
    const topP = P.filter(x => x.side === 't').sort((a, b) => a.pt[0] - b.pt[0]), botP = P.filter(x => x.side === 'b'), rightP = P.filter(x => x.side === 'r').sort((a, b) => a.pt[1] - b.pt[1]), leftP = P.filter(x => x.side === 'l').sort((a, b) => a.pt[1] - b.pt[1]);
    const leftUsed = leftP.filter(x => x.role !== 'open');
    // ---- top: the input rail
    const yR = top - (B ? 8 : 6);
    const xSrc = left - 6 - 4 * leftUsed.length - 10;
    add('V_IN_RG', 'vdc', [xSrc, yR + 2], 0, { v: vin }); gnd([xSrc, yR + 4]);
    add('C_IN_RG', 'cap', [xSrc + 4, yR + 2], 1, { c: d.cin.c * d.cin.n, esr: d.cin.esr / d.cin.n }); gnd([xSrc + 4, yR + 4]);
    const railXs: number[] = [xSrc, xSrc + 4];
    let k = 0;
    for (const x of topP) {
      const [px, py] = x.pt;
      if (x.role === 'vin') { w([px, py], [px, yR]); railXs.push(px); }
      else if (x.role === 'en') { add(`R_EN_RG${++k}`, 'res', [px, py - 2], 1, { r: 100e3 }); w([px, py - 4], [px, yR]); railXs.push(px); }
    }
    // ---- right: switch node, inductor, output; boot from the top
    const sw = rightP.find(x => x.role === 'sw')!, ySw = sw.pt[1];
    const swAll = P.filter(x => x.role === 'sw' && x !== sw);
    const xb = right + 3, xd = right + 5, xL = right + 9;
    const boot = topP.find(x => x.role === 'boot');
    const swJ: number[] = [right, xL];
    if (boot) { const [px, py] = boot.pt; path([px, py], [px, py - 2], [xb, py - 2]); add('C_BOOT_RG', 'cap', [xb, py], 1, { c: 100e-9 }); w([xb, py + 2], [xb, ySw]); swJ.push(xb); }
    // the other switch pins (SW_1, SW_2 ...) join on the right side, one under the other
    for (const x of swAll) { if (x.side === 'r') { w(x.pt, [right + 1, x.pt[1]]); w([right + 1, x.pt[1]], [right + 1, ySw]); } }
    if (swAll.length) swJ.push(right + 1);
    const outRow = (yo: number, xo: number) => {
      // output bank, load, then the divider at the far end
      const xc = xo + 4, xr = xo + 8;
      add('C_OUT_RG', 'cap', [xc, yo + 3], 1, { c: pl.pred.ceff, esr: d.cout.esr / d.cout.n }); w([xc, yo], [xc, yo + 1]); gnd([xc, yo + 5]);
      add('R_LOAD_RG', 'res', [xr, yo + 3], 1, { r: rl }); w([xr, yo], [xr, yo + 1]); gnd([xr, yo + 5]);
      out.push({ op: 'label', name: 'OUT', at: [xc, yo] } as EditOp);
      return { xc, xr };
    };
    let xOut: number, yOut: number, xEnd: number;
    const lPart = (() => { const pi = pl.ind; const pp: Record<string, any> = { l: pi.l, dcr: pi.dcr }; if (pi.lisat) pp.lisat = pi.lisat; else if (pi.isat) pp.isat = pi.isat; return pp; })();
    if (!B) {
      // buck: SW - L - OUT; a diode stage gets the Schottky from ground to the switch node
      if (!q.sync) { add('D_RG', 'diode', [xd, ySw + 4], 3, {}, 'schottky'); w([xd, ySw], [xd, ySw + 2]); w([xd, ySw + 6], [xd, ySw + 7]); gnd([xd, ySw + 7]); swJ.push(xd); }
      add('L_RG', 'ind', [xL + 2, ySw], 0, lPart);
      xOut = xL + 6; yOut = ySw;
      w([xL + 4, ySw], [xOut, ySw]);
    } else {
      // boost: the inductor drops from the rail to the switch node; sync parts give the output on their VOUT pin, diode
      // parts through the Schottky to the right
      add('L_RG', 'ind', [xL, yR + 4], 1, lPart); w([xL, yR], [xL, yR + 2]); w([xL, yR + 6], [xL, ySw]); railXs.push(xL);
      if (!q.sync) { add('D_RG', 'diode', [xL + 4, ySw], 0, {}, 'schottky'); w([xL, ySw], [xL + 2, ySw]); xOut = xL + 6; yOut = ySw; }
      else { const vo = rightP.find(x => x.role === 'vout'); yOut = vo ? vo.pt[1] : ySw + 4; xOut = xL + 4; if (vo) w(vo.pt, [xOut, yOut]); }
    }
    // the switch-node row, split at every junction
    const sj = [...new Set(swJ)].sort((a, b) => a - b);
    for (let i = 0; i + 1 < sj.length; i++) w([sj[i], ySw], [sj[i + 1], ySw]);
    const o = outRow(yOut, xOut);
    // the output row: from the output node to the bank, the load and the divider
    const xDiv = o.xr + 6;
    const outJ = [xOut, o.xc, o.xr];
    // output sense (VOS) of a buck: from below, up into the output node
    const vos = !B ? rightP.find(x => x.role === 'vout') : undefined;
    const yRoute1 = yOut + 9, yRoute2 = yOut + 11;
    if (vos) { const xv = xL + 5; path(vos.pt, [right + 2, vos.pt[1]], [right + 2, yRoute1], [xv, yRoute1], [xv, yOut]); outJ.push(xv); }
    const fb = rightP.find(x => x.role === 'fb');
    if (fb) {
      outJ.push(xDiv);
      add('R_FB1_RG', 'res', [xDiv, yOut + 2], 1, { r: r1 });
      w([xDiv, yOut + 4], [xDiv + 3, yOut + 4]); add('R_FB2_RG', 'res', [xDiv + 3, yOut + 6], 1, { r: r2 }); gnd([xDiv + 3, yOut + 8]);
      path(fb.pt, [right + 1, fb.pt[1]], [right + 1, yRoute2], [xDiv, yRoute2], [xDiv, yOut + 4]);
    }
    const oj = [...new Set(outJ)].sort((a, b) => a - b);
    for (let i = 0; i + 1 < oj.length; i++) w([oj[i], yOut], [oj[i + 1], yOut]);
    xEnd = oj[oj.length - 1];
    void xEnd;
    // the rail, split at every junction
    const rj = [...new Set(railXs)].sort((a, b) => a - b);
    for (let i = 0; i + 1 < rj.length; i++) w([rj[i], yR], [rj[i + 1], yR]);
    // ---- bottom: ground
    for (const x of botP) { w(x.pt, [x.pt[0], x.pt[1] + 2]); gnd([x.pt[0], x.pt[1] + 2]); }
    // ---- left: one column each, the lower pins nearer the part (so no stub crosses a column)
    leftUsed.forEach((x, i) => {
      const [px, py] = x.pt, xc = left - 4 - 4 * (leftUsed.length - 1 - i);
      w([px, py], [xc, py]);
      const id = `${x.role.toUpperCase()}_RG${i + 1}`;
      if (x.role === 'comp') { add(`R_${id}`, 'res', [xc, py + 2], 1, { r: 10e3 }); add(`C_${id}`, 'cap', [xc, py + 6], 1, { c: 3.3e-9 }); gnd([xc, py + 8]); }
      else if (x.role === 'ss') { add(`C_${id}`, 'cap', [xc, py + 2], 1, { c: 10e-9 }); gnd([xc, py + 4]); }
      else if (x.role === 'vcc') { add(`C_${id}`, 'cap', [xc, py + 2], 1, { c: 1e-6 }); gnd([xc, py + 4]); }
      else if (x.role === 'gnd') gnd([xc, py]);
    });
    void bot;
    out.push({ op: 'probe', probe: { label: 'V out', kind: 'v', at: [o.xc, yOut] } } as EditOp);
    out.push({ op: 'probe', probe: { label: 'I L_RG', kind: 'i', part: 'L_RG' } } as EditOp);
    out.push({ op: 'probe', probe: { label: 'V sw', kind: 'v', at: [right, ySw] } } as EditOp);
    return out;
  };
  const sim = q.st === 'pspice' ? 'The model is encrypted: Simulate runs it only in PSpice for TI.' : q.st === 'broken' ? 'The model does not run in ngspice.' : `The model loads in ngspice${q.st === 'converted' ? ' after the BetterSPICE conversion' : ''}. This circuit has no tested bench. ngspice may not find the operating point of a vendor switching model: set Start from initial conditions to Yes in Setup (F6), then run a transient past the soft-start and check the output.`;
  const est = [roles.some(x => x.role === 'comp') ? 'the COMP network 10 kΩ + 3.3 nF' : '', roles.some(x => x.role === 'ss') ? 'the soft-start capacitor 10 nF' : '', roles.some(x => x.role === 'vcc') ? 'the VCC capacitor 1 µF' : ''].filter(Boolean);
  const open: CalcOpen = {
    view: 'split',
    note: `Placed ${q.mpn} with the design's inductor, ${eng(pl.pred.ceff, 'F')} out, ${eng(d.cin.c * d.cin.n, 'F')} in${hasFb ? `, divider ${eng(r1, 'Ω')} / ${eng(r2, 'Ω')} for ${eng(vout, 'V')} (Vref ${vrefUsed} V)` : ''} and a ${eng(rl, 'Ω')} load. ${sim}${est.length ? ` Starting values, not from the datasheet: ${est.join(', ')}.` : ''}${chk.open.length ? ` Left open: ${chk.open.join(', ')}.` : ''}`,
  };
  return { ops, open, r1, r2, chk, ic, parts };
}

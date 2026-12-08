// Generic IC box symbol: draws any type that has an `ic` pin table in the catalog (power blocks, 555, ctrl,
// controllers, drivers, mixed-signal blocks). New IC types only need a pin table.
import { CATALOG } from './catalog';
import { icLayout, IC_LABEL_SIZE, type IcLayout } from './iclayout';
import type { SymDef, SymState } from './types';
import type { Pen } from './pen';
import { muxLedCurrents, MuxAverager } from './seg7mux';

export function layoutFor(s: SymState): IcLayout | null {
  const info = CATALOG[s.type];
  if (!info || !info.ic) return null;
  return icLayout(info.ic(s.variant, { ...info.params, ...s.p }));
}

function codeGlyph(pen: Pen, x: number, y: number) {
  // "</>" glyph
  pen.begin(); pen.M(x - 4, y - 4); pen.L(x - 8, y); pen.L(x - 4, y + 4); pen.M(x + 4, y - 4); pen.L(x + 8, y); pen.L(x + 4, y + 4); pen.M(x + 1.5, y - 5); pen.L(x - 1.5, y + 5);
  pen.stroke('accent', 1.4);
}

/** Types that report a live duty per output (extra.<pin>_duty): the gate-drive models too, from 1.0.0 (ctrl.rs DutyMeter). */
export const DUTY_TYPES = new Set(['ctrl', 'pwmgen', 'mcu', 'gatedrv', 'pwmctl', 'ledctl', 'hbridge', 'uc384x']);

/** Colour of an MCU pin by its state: high red, low blue, floating grey, pwm orange (with its duty), analog green (with its volts). */
export function mcuPinState(role: string | undefined, v: number, vdd: number, duty: number | undefined): { color: string; glow: number; state: string } | null {
  if (!role || !isFinite(v)) return null;
  if (role === 'pwm' && duty !== undefined && isFinite(duty)) return { color: 'orange', glow: 1, state: 'pwm' };
  if (role === 'analog' || role === 'dac') return { color: 'green', glow: 1, state: 'analog' };
  if (v >= 0.7 * vdd) return { color: 'red', glow: 1, state: 'high' };
  if (v <= 0.3 * vdd) return { color: 'blue', glow: 1, state: 'low' };
  return { color: 'white', glow: 0.45, state: 'floating' };
}

/** The pin colours of an `mcu` and the volts of its analog pins, drawn where the lead meets the box. */
function mcuPinDots(pen: Pen, L: IcLayout, s: SymState, ex: Record<string, number>) {
  const pv = s.live?.pinV;
  if (!pv) return;
  const vdd = ex.vdd > 0.5 ? ex.vdd : 3.3;
  L.spec.pins.forEach((p, k) => {
    if (p.side === 't' || p.side === 'b') return;
    const st = mcuPinState(p.role, pv[k], vdd, ex[(p.key ?? p.name) + '_duty']);
    if (!st) return;
    const e = L.ends[k], at = s.pins[k], dir = Math.sign(at[0] - e[0]) || 1;
    pen.begin(); pen.circle(e[0], e[1], 3.6); pen.fill({ glow: st.glow, color: st.color });
    if (st.state === 'analog') pen.text((Math.abs(pv[k]) < 10 ? pv[k].toFixed(2) : pv[k].toFixed(1)) + ' V', e[0] + dir * 3, at[1] - 9, { size: 9, weight: 600, style: 'accent', align: dir > 0 ? 'left' : 'right', along: true });
  });
}

/** HD44780 glass: the 32 visible characters (live extra.c0..c31) in four lines of eight under the title. */
function lcdGlass(pen: Pen, L: IcLayout, ex: Record<string, number> | undefined) {
  const cw = 5.5, lh = 10, x0 = -4 * cw, y0 = L.title.y + 12;
  pen.begin(); pen.rect(x0 - 2, y0 - 2, 8 * cw + 4, 4 * lh + 4);
  const bl = ex?.backlight ?? 0;
  if (bl > 0.05) pen.fill({ glow: 0.1 + 0.3 * Math.min(1, bl), color: 'green' });
  pen.stroke('body', 1);
  if (!ex || ex.on !== 1 || (ex.contrast ?? 1) < 0.2) return;
  for (let k = 0; k < 32; k++) {
    const c = ex['c' + k];
    if (typeof c !== 'number' || c <= 32 || c > 126) continue;
    const row = (k >> 4) * 2 + ((k & 15) >> 3), col = k & 7;
    pen.text(String.fromCharCode(c), x0 + (col + 0.5) * cw, y0 + (row + 0.5) * lh, { size: 8, weight: 600, style: 'value' });
  }
}

/** 7-segment glass (seg7): a digit under the title whose segments a to g and the dot light with their pin's live
 *  current (an anode on a common-cathode display, a cathode on a common-anode one), full at the part's if_test. */
function seg7Glass(pen: Pen, L: IcLayout, s: SymState) {
  // between the pin names on the left and the dot: clear of the title above and of "com" at the middle of the right side
  const [x0, , x1, y1] = L.box;
  const w = Math.max(14, Math.min(36, x1 - x0 - 44)), t = Math.max(3, w * 0.17), h = 2 * w;
  const cx = (x0 + x1) / 2 - t * 0.6, top = Math.min(L.title.y + 22, y1 - h - 2 * t - 8);
  const xl = cx - w / 2, xr = cx + w / 2, ym = top + h / 2, yb = top + h;
  // segment rectangles in pin order a, b, c, d, e, f, g (horizontal: x, y, length; vertical: x, y, length)
  const g = t / 2, seg: [number, number, number, number][] = [
    [xl + g, top - g, w - t, t], [xr - g, top + g, t, h / 2 - t], [xr - g, ym + g, t, h / 2 - t], [xl + g, yb - g, w - t, t],
    [xl - g, ym + g, t, h / 2 - t], [xl - g, top + g, t, h / 2 - t], [xl + g, ym - g, w - t, t],
  ];
  const full = Number(s.p?.if_test) > 0 ? Number(s.p?.if_test) : 0.01;
  const lit = (k: number) => Math.min(1, Math.abs(Number(s.live?.pinI?.[k] ?? 0)) / full);
  const color = typeof s.p?.color === 'string' ? s.p.color : 'red';
  seg.forEach(([x, y, sw, sh], k) => {
    pen.begin(); pen.rect(x, y, sw, sh);
    const b = lit(k);
    if (b > 0.02) pen.fill({ glow: 0.25 + 0.75 * b, color }); else pen.stroke('body', 0.8);
  });
  const b = lit(7);
  pen.begin(); pen.circle(xr + t * 1.6, yb, t * 0.6);
  if (b > 0.02) pen.fill({ glow: 0.25 + 0.75 * b, color }); else pen.stroke('body', 0.8);
}

/** Persistence of each drawn seg7x4 (by its symbol state, which lives as long as the part is on the sheet). */
const muxAvg = new WeakMap<SymState, MuxAverager>();
/** 4-digit multiplexed glass (seg7x4): the box is tall and narrow with its title across the middle, so the digits stack
 *  down the middle, 1 and 2 above the title and 3 and 4 below it. Segment j of digit k lights when segment pin j and common k both
 *  carry current (seg7mux.ts), with its brightness averaged over the multiplex period as the eye sees it, full at the
 *  part's if_test. */
function seg7x4Glass(pen: Pen, L: IcLayout, s: SymState) {
  const [x0, y0, x1, y1] = L.box;
  const ty = L.title.y, gap = 12;
  // two digits in each half (between the box edge and the title), a digit's height plus room for its top and bottom bars
  const half = Math.max(30, Math.min(ty - y0, y1 - ty) - gap - 6);
  const h = Math.min(44, half / 2 - 7), w = Math.max(6, Math.min(h / 2, x1 - x0 - 50)), t = Math.max(1.6, w * 0.2);
  const ys = [ty - gap - half + h / 2 + 3, ty - gap - h / 2 - 3, ty + gap + h / 2 + 3, ty + gap + half - h / 2 - 3];
  const full = Number(s.p?.if_test) > 0 ? Number(s.p?.if_test) : 0.01;
  const color = typeof s.p?.color === 'string' ? s.p.color : 'red';
  let lit: ArrayLike<number> | null = null;
  const pinI = s.live?.pinI;
  if (pinI && pinI.length >= 12) {
    const now = muxLedCurrents(pinI, s.variant === 'ca');
    const tt = s.live?.t;
    if (typeof tt === 'number' && Number.isFinite(tt)) {
      let a = muxAvg.get(s);
      if (!a) { a = new MuxAverager(); muxAvg.set(s, a); }
      lit = a.push(tt, now);
    } else lit = now;
  }
  const cx = (x0 + x1) / 2 - t * 0.6;
  for (let k = 0; k < 4; k++) {
    const top = ys[k] - h / 2;
    const xl = cx - w / 2, xr = cx + w / 2, ym = top + h / 2, yb = top + h, g = t / 2;
    const seg: [number, number, number, number][] = [
      [xl + g, top - g, w - t, t], [xr - g, top + g, t, h / 2 - t], [xr - g, ym + g, t, h / 2 - t], [xl + g, yb - g, w - t, t],
      [xl - g, ym + g, t, h / 2 - t], [xl - g, top + g, t, h / 2 - t], [xl + g, ym - g, w - t, t],
    ];
    const b = (j: number) => (lit ? Math.min(1, lit[8 * k + j] / full) : 0);
    seg.forEach(([x, y, sw, sh], j) => {
      pen.begin(); pen.rect(x, y, sw, sh);
      const v = b(j);
      if (v > 0.02) pen.fill({ glow: 0.25 + 0.75 * v, color }); else pen.stroke('body', 0.7);
    });
    const v = b(7);
    pen.begin(); pen.circle(xr + t * 1.5, yb, t * 0.6);
    if (v > 0.02) pen.fill({ glow: 0.25 + 0.75 * v, color }); else pen.stroke('body', 0.7);
  }
}

export const icSymbol: SymDef = {
  // IC 矩形主体使用 2 px 描边，引线采用相同线宽，避免框图与连接线粗细不一致。
  leadWidth: 2,
  leads: s => {
    const L = layoutFor(s);
    if (!L) return [];
    return L.pins.map((_, k) => ({ pin: k, pts: [s.pins[k], L.ends[k]] }));
  },
  bbox: s => {
    const L = layoutFor(s);
    if (!L) return [-20, -20, 20, 20];
    // blocks with PWM outputs print a live duty readout over their right-side leads: the box covers it
    if (DUTY_TYPES.has(s.type)) return [L.box[0], L.box[1], L.box[2] + 22, L.box[3]];
    return L.box;
  },
  draw(pen, s) {
    const L = layoutFor(s);
    if (!L) return;
    const [x0, y0, x1, y1] = L.box;
    pen.begin(); pen.rect(x0, y0, x1 - x0, y1 - y0); pen.stroke('body', 2);
    L.spec.pins.forEach((p, k) => {
      const lb = L.labels[k];
      pen.text(lb.text ?? p.name, lb.x, lb.y, { size: IC_LABEL_SIZE, weight: 500, align: lb.align, style: 'label', along: true });
    });
    pen.text(L.spec.title, L.title.x, L.title.y, { size: L.title.size, weight: 700, style: 'value' });
    if (L.spec.glyph === 'code') codeGlyph(pen, x1 - 14, y0 + 10);
    if (s.type === 'display' && (s.variant ?? 'hd44780') === 'hd44780') lcdGlass(pen, L, s.live?.extra);
    if (s.type === 'seg7') seg7Glass(pen, L, s);
    if (s.type === 'seg7x4') seg7x4Glass(pen, L, s);
    // what the program calls a pin, next to the chip's own name (`VOUT_SENSE` on PA0)
    if (s.type === 'mcu') {
      L.spec.pins.forEach((p, k) => {
        if (!p.alias || p.side === 't' || p.side === 'b') return;
        const e = L.ends[k], at = s.pins[k], dir = Math.sign(at[0] - e[0]) || 1;
        pen.text(p.alias, e[0] + dir * 3, at[1] + 10, { size: 8, weight: 600, style: 'accent', align: dir > 0 ? 'left' : 'right', along: true });
      });
    }
    // live duty readout next to PWM outputs (ctrl / pwmgen engines report extra.out<k>_duty)
    const ex = s.live?.extra;
    if (ex && s.type === 'mcu') mcuPinDots(pen, L, s, ex);
    for (const d of dutyLabels(s, L)) pen.text(d.text, d.x, d.y, { size: DUTY_SIZE, weight: 600, style: 'accent', align: d.dir > 0 ? 'left' : 'right', along: true });
  },
};

/** Size of the duty readouts' text (px, 600 weight). */
export const DUTY_SIZE = 9;
/** The live duty readouts a block prints over its output leads, in the symbol's own px: the text ("43%") starts at
 *  (x, y), the middle of its line, and runs away from the body (dir +1 to the right). The drawing and the canvas tags
 *  that keep clear of them (editor drawDiags / drawProbes) both read this. */
export function dutyLabels(s: SymState, L: IcLayout | null = layoutFor(s)): { text: string; x: number; y: number; dir: number }[] {
  const ex = s.live?.extra;
  if (!ex || !L) return [];
  const out: { text: string; x: number; y: number; dir: number }[] = [];
  L.spec.pins.forEach((p, k) => {
    const d = ex[(p.key ?? p.name) + '_duty'];
    if (typeof d === 'number' && isFinite(d)) {
      const at = s.pins[k];
      const e = L.ends[k], dir = Math.sign(at[0] - e[0]) || 1;
      out.push({ text: Math.round(d * 100) + '%', x: e[0] + dir * 3, y: at[1] - 9, dir });
    }
  });
  return out;
}

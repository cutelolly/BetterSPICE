// Extension symbol drawings (AG7, part coverage) for the fixed-pin and two-pin types in ext-pins.ts.
// IC-box types need nothing here (the generic IC symbol draws them from the pin table).
// Local px (20 px = 1 grid unit), rotation 0, y down; pin positions come from s.pins (same order as ext-pins.ts).
import type { Pen, Style } from './pen';
import { grad, type Lead, type SymDef, type SymState } from './types';
import { TLINE_DRAW } from './tline-draw';
import { popMark } from './passive';

type Pt = [number, number];
const L = (pin: number, ...pts: Pt[]): Lead => ({ pin, pts });
const line = (pen: Pen, st: Style, w: number, ...pts: Pt[]) => { pen.begin(); pen.M(pts[0][0], pts[0][1]); for (let k = 1; k < pts.length; k++) pen.L(pts[k][0], pts[k][1]); pen.stroke(st, w); };
const dot = (pen: Pen, x: number, y: number, r = 2.6, st: Style = 'body') => { pen.begin(); pen.circle(x, y, r); pen.fill(st); };
const live = (s: SymState, k: string, d = 0): number => { const v = s.live?.extra?.[k]; return typeof v === 'number' && isFinite(v) ? v : Number(s.p?.[k] ?? d) || 0; };
const pinI = (s: SymState, k: number) => Math.abs(Number(s.live?.pinI?.[k] ?? 0));
const bboxOf = (pts: Pt[], pad = 4): [number, number, number, number] => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
};

/** Small diode glyph from p0 (anode) to p1 (cathode), centred, size h (half width). */
function diodeGlyph(pen: Pen, a: Pt, k: Pt, st: Style, h = 7) {
  const dx = k[0] - a[0], dy = k[1] - a[1], len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
  const cx = (a[0] + k[0]) / 2, cy = (a[1] + k[1]) / 2;
  const b: Pt = [cx - ux * h, cy - uy * h], t: Pt = [cx + ux * h, cy + uy * h];
  line(pen, st, 2, a, b); line(pen, st, 2, t, k);
  pen.begin(); pen.M(b[0] + nx * h, b[1] + ny * h); pen.L(t[0], t[1]); pen.L(b[0] - nx * h, b[1] - ny * h); pen.Z(); pen.stroke(st, 2);
  line(pen, st, 2, [t[0] + nx * h, t[1] + ny * h], [t[0] - nx * h, t[1] - ny * h]);
}
/**
 * 绘制一组两条平行的光箭头。
 *
 * 背景：LED、光电二极管和光耦共用该图元。不同器件对箭头间距、头部大小及箭杆是否
 * 伸入三角头部的要求不同，因此通过可选参数覆盖，避免复制整套几何计算。
 *
 * @param pen 当前画布或 SVG 画笔；颜色 0 表示主体色。
 * @param x 基准箭头尖端的局部 X 坐标；另一支沿垂直于 ang 的方向偏移。
 * @param y 基准箭头尖端的局部 Y 坐标。
 * @param out false 表示射向器件（箭头位于 x,y），true 表示从器件向外发射。
 * @param ang 箭头方向角（弧度），默认 -2.3；光电二极管使用 -1.1。
 * @param spacing 单支箭头相对基准线的偏移量，两支总间距为 2*spacing，默认 5。
 * @param headLen 三角箭头沿方向的长度，同时决定头部底边位置，默认 5。
 * @param trimShaft 为 true 时箭杆终止于头部底边；为 false 时保留原有箭杆至尖端，
 *   以免改变 LED、光耦等既有器件外观。只有需要避免直线穿出三角头的器件开启。
 * @returns 无返回值；路径和填充直接写入 pen。
 * @throws 不主动捕获 pen 的写入异常；正常Pen实现不会因有限坐标抛出。
 * @example
 * arrows(pen, -6, -17, false, -1.1, 3, 4.5, true);
 * // 在光电二极管上方绘制间距 6px、箭杆不穿过头部的入射双箭头。
 */
function arrows(pen: Pen, x: number, y: number, out = false, ang = -2.3, spacing = 5, headLen = 5, trimShaft = false) {
  for (const o of [-spacing, spacing]) {
    const ox = x + o * Math.cos(ang + Math.PI / 2), oy = y + o * Math.sin(ang + Math.PI / 2);
    const fx = ox + 14 * Math.cos(ang), fy = oy + 14 * Math.sin(ang);
    const [hx, hy, tx, ty] = out ? [fx, fy, ox, oy] : [ox, oy, fx, fy];
    const a = Math.atan2(hy - ty, hx - tx);
    // 箭杆只画到三角头部底边，避免直线穿过三角形并从尖端露出。
    const sx = hx - headLen * Math.cos(a), sy = hy - headLen * Math.sin(a);
    line(pen, 'body', 1.4, [tx, ty], trimShaft ? [sx, sy] : [hx, hy]);
    pen.begin(); pen.M(hx, hy); pen.L(hx - headLen * Math.cos(a - 0.5), hy - headLen * Math.sin(a - 0.5)); pen.L(hx - headLen * Math.cos(a + 0.5), hy - headLen * Math.sin(a + 0.5)); pen.Z(); pen.fill('body');
  }
}
function coil(pen: Pen, x: number, y0: number, y1: number, st: Style, right = true) {
  const n = Math.max(2, Math.round(Math.abs(y1 - y0) / 15)), h = (y1 - y0) / n;
  pen.begin(); pen.M(x, y0);
  for (let k = 0; k < n; k++) pen.A(x, y0 + h * (k + 0.5), Math.abs(h) / 2, -Math.PI / 2, Math.PI / 2, !right);
  pen.stroke(st, 2);
}
const blade = (pen: Pen, st: Style, from: Pt, to: Pt) => { line(pen, st, 2.2, from, to); dot(pen, from[0], from[1]); };

/* ------------------------------------------------------------ relays */
/**
 * 创建继电器、磁保持继电器及干簧继电器的原理图画笔定义。
 *
 * 用途：按当前变体的引脚表绘制一个或两个线圈、各组触点以及线圈与触点之间的联动虚线。
 * 背景：线圈原采用矩形，现统一复用 coil() 的半圆弧电感符号；弧线端点仍为 y=-24 和 y=24，
 * 因此引脚坐标、引线长度、触点间距、电气网络和仿真模型均无需调整。磁保持斜线、双线圈 S/R
 * 标记、可选续流二极管及干簧管虚线外框继续保留。
 *
 * @param latch true 表示磁保持继电器：保留线圈斜线，并允许 dual_coil 变体使用两个线圈。
 * @returns SymDef 包含 leads、bbox 和 draw；draw 由画布或 SVG 渲染器调用，无直接文件副作用。
 * @throws 本函数不主动抛出异常；若传入的 SymState 缺少预期引脚，后续读取可能得到 undefined，
 *         这与修改前的引脚契约一致，正常器件和测试夹具都会提供完整 pins。
 * @example
 * const relay = relayDef(false); // 普通继电器，可渲染 spdt、spst_no、reed 等变体
 * const latching = relayDef(true); // 磁保持继电器，可渲染 single/dual coil 变体
 */
function relayDef(latch: boolean): SymDef {
  const parts = (s: SymState) => {
    const nCoil = s.pins.length >= 4 && latch && /dual/.test(s.variant || '') ? 2 : 1;
    const contacts = s.pins.slice(nCoil * 2);
    const poles: { com: number; no?: number; nc?: number }[] = [];
    let k = nCoil * 2;
    const names = poleNames(s);
    for (let i = 0; i < contacts.length;) {
      const p: any = { com: k + i };
      i++;
      while (i < contacts.length && !/^com/.test(names[k + i] || '')) { p[/^nc/.test(names[k + i]) ? 'nc' : 'no'] = k + i; i++; }
      poles.push(p);
    }
    return { nCoil, poles };
  };
  const poleNames = (s: SymState): string[] => {
    const v = s.variant || '';
    const n = s.pins.length;
    const coilN = latch && /dual/.test(v) ? 4 : 2;
    const names: string[] = [];
    for (let i = 0; i < coilN; i++) names.push('coil');
    const single = /spst_no|reed/.test(v) ? 'no' : /spst_nc/.test(v) ? 'nc' : '';
    for (let i = coilN; i < n;) {
      names.push('com'); i++;
      if (single) { names.push(single); i++; } else if (/dpst/.test(v)) { names.push('no'); i++; } else { names.push('no', 'nc'); i += 2; }
    }
    return names;
  };
  return {
    leads: s => {
      const { nCoil, poles } = parts(s);
      const out: Lead[] = [];
      for (let c = 0; c < nCoil; c++) { const [t, b] = [s.pins[2 * c], s.pins[2 * c + 1]]; out.push(L(2 * c, t, [t[0], -24]), L(2 * c + 1, b, [b[0], 24])); }
      for (const p of poles) {
        const c = s.pins[p.com]; out.push(L(p.com, c, [c[0], 14]));
        if (p.no !== undefined) { const q = s.pins[p.no]; out.push(L(p.no, q, [q[0], -16])); }
        if (p.nc !== undefined) { const q = s.pins[p.nc]; out.push(L(p.nc, q, [q[0], -16])); }
      }
      return out;
    },
    bbox: s => { const xs = s.pins.map(p => p[0]); const dual = latch && /dual/.test(s.variant || ''); return [Math.min(...xs) - 14, -26, Math.max(...xs) + 18, dual ? 38 : 26]; },
    draw(pen, s) {
      const { nCoil, poles } = parts(s);
      const on = live(s, 'state') > 0.5;
      for (let c = 0; c < nCoil; c++) {
        const x = s.pins[2 * c][0];
        // 继电器线圈采用与电感一致的半圆弧符号；端点仍在 ±24，原引脚、引线和联动虚线无需移动。
        coil(pen, x, -24, 24, 'body', true);
        if (latch) { line(pen, 'body', 1.4, [x - 10, 24], [x + 10, -24]); }
        if (nCoil === 2) pen.text(c ? 'R' : 'S', x, 32, { size: 9, weight: 600 });
      }
      if (s.p?.diode && nCoil === 1) { const x = s.pins[0][0] - 22; line(pen, 'body', 1.4, [x + 22 - 10, -18], [x, -18], [x, 18], [x + 12, 18]); diodeGlyph(pen, [x, 12], [x, -12], 'body', 5); }
      let xLast = s.pins[2 * nCoil - 1][0] + 10;
      for (const p of poles) {
        const c = s.pins[p.com], piv: Pt = [c[0], 14];
        if (p.no !== undefined && p.nc !== undefined) {
          const no = s.pins[p.no], nc = s.pins[p.nc];
          line(pen, 'body', 1.6, [no[0] - 6, -16], [no[0], -16]); line(pen, 'body', 1.6, [nc[0], -16], [nc[0] + 6, -16]);
          blade(pen, p.com, piv, on ? [no[0] - 2, -16] : [nc[0] + 2, -16]);
        } else {
          const q = s.pins[(p.no ?? p.nc)!], isNc = p.nc !== undefined;
          line(pen, 'body', 1.6, [q[0], -16], [q[0] + 8, -16]);
          const closed = isNc ? !on : on;
          blade(pen, p.com, piv, closed ? [q[0] + 4, -16] : [q[0] + 14, -10]);
        }
        xLast = Math.max(xLast, c[0]);
      }
      const x0 = s.pins[2 * nCoil - 2][0] + 10;
      pen.begin(); pen.M(x0, 0); pen.L(xLast + 4, 0); pen.stroke('body', 1.2, [3, 3]);
      if (s.variant === 'reed') { pen.begin(); pen.rect(s.pins[2][0] - 8, -20, 28, 40); pen.stroke('body', 1, [2, 2]); }
    },
  };
}

/* ------------------------------------------------------------ switches */
const SW: SymDef = {
  leads: s => {
    const v = s.variant || 'spst';
    if (v === 'tact4') return [L(0, s.pins[0], [-20, -20]), L(1, s.pins[1], [-20, 20]), L(2, s.pins[2], [20, -20]), L(3, s.pins[3], [20, 20])];
    return s.pins.map((p, k) => L(k, p, [p[0] < 0 ? -20 : 20, p[1]]));
  },
  bbox: s => { const b = bboxOf(s.pins.map(p => [Math.sign(p[0]) * 20, p[1]] as Pt), 14); const plunger = /push|micro|tact/.test(s.variant || ''); return [b[0] - 2, Math.min(b[1] - 6, plunger ? -32 : 0), b[2] + 2, b[3]]; },
  draw(pen, s) {
    const v = s.variant || 'spst', st = Math.round(live(s, 'state'));
    const pressed = st > 0;
    const sp = (com: number, a: number, closed: boolean, pinIdx: number) => {
      const c = s.pins[com], t = s.pins[a];
      dot(pen, 20, t[1]);
      blade(pen, pinIdx, [-20, c[1]], closed ? [18, t[1]] : [16, t[1] - 14]);
    };
    const throw2 = (com: number, a: number, b: number, toB: boolean) => {
      const c = s.pins[com], pa = s.pins[a], pb = s.pins[b];
      dot(pen, 20, pa[1]); dot(pen, 20, pb[1]);
      blade(pen, com, [-20, c[1]], toB ? [18, pb[1]] : [18, pa[1]]);
    };
    if (v === 'spst' || v === 'reed' || v === 'push_no' || v === 'push_nc') {
      const closed = v === 'push_nc' ? !pressed : pressed;
      sp(0, 1, closed, 0);
      if (v === 'push_no' || v === 'push_nc') { const y = closed ? -6 : -16; line(pen, 'body', 1.6, [0, y], [0, -26]); line(pen, 'body', 2, [-8, -26], [8, -26]); }
      if (v === 'reed') { pen.begin(); pen.rect(-26, -14, 52, 22); pen.stroke('body', 1, [2, 2]); }
    } else if (v === 'spdt' || v === 'toggle' || v === 'slide' || v === 'micro') {
      throw2(0, 1, 2, pressed);
      if (v === 'micro') { line(pen, 'body', 1.6, [0, -4], [0, -26]); line(pen, 'body', 2, [-8, -26], [8, -26]); }
    } else if (v === 'dpst') {
      sp(0, 1, pressed, 0); sp(2, 3, pressed, 2);
      pen.begin(); pen.M(0, -44); pen.L(0, 36); pen.stroke('body', 1.2, [3, 3]);
    } else if (v === 'dpdt') {
      throw2(0, 1, 2, pressed); throw2(3, 4, 5, pressed);
      pen.begin(); pen.M(0, -44); pen.L(0, 40); pen.stroke('body', 1.2, [3, 3]);
    } else if (v === 'tact4') {
      line(pen, 0, 2, [-20, -20], [-20, 20]); line(pen, 2, 2, [20, -20], [20, 20]);
      const y = pressed ? 0 : -10;
      line(pen, 'body', 2.2, [-20, y], [20, y]); dot(pen, -20, 0); dot(pen, 20, 0);
      line(pen, 'body', 1.6, [0, y], [0, -28]); line(pen, 'body', 2, [-8, -28], [8, -28]);
    } else if (/^dip/.test(v)) {
      const n = s.pins.length / 2;
      for (let k = 0; k < n; k++) sp(2 * k, 2 * k + 1, ((st >> k) & 1) === 1, 2 * k);
      const ys = s.pins.map(p => p[1]);
      pen.begin(); pen.rect(-26, Math.min(...ys) - 18, 52, Math.max(...ys) - Math.min(...ys) + 28); pen.stroke('body', 1, [2, 2]);
    } else if (v === 'rotary') {
      const n = Math.max(2, Math.min(8, Math.round(Number(s.p?.positions ?? 8))));
      for (let k = 1; k <= 8; k++) dot(pen, 20, s.pins[k][1], k <= n ? 2.6 : 1.4);
      const sel = Math.max(0, Math.min(n - 1, st));
      blade(pen, 0, [-20, 0], [18, s.pins[1 + sel][1]]);
    }
  },
};

/* ------------------------------------------------------------ SSR, optocouplers */
function ledVert(pen: Pen, x: number, st: Style, glow: number) {
  if (glow > 0.02) { pen.begin(); pen.M(x - 8, -8); pen.L(x + 8, -8); pen.L(x, 6); pen.Z(); pen.fill({ glow: 0.2 + 0.7 * glow }); }
  pen.begin(); pen.M(x - 8, -8); pen.L(x + 8, -8); pen.L(x, 6); pen.Z(); pen.stroke(st, 2);
  line(pen, st, 2, [x - 8, 6], [x + 8, 6]);
}
const SSR: SymDef = {
  leads: s => [L(0, s.pins[0], [-20, -20], [-20, -8]), L(1, s.pins[1], [-20, 20], [-20, 6]), L(2, s.pins[2], [20, -20], [20, -10]), L(3, s.pins[3], [20, 20], [20, 10])],
  bbox: () => [-40, -32, 40, 32],
  draw(pen, s) {
    pen.begin(); pen.rect(-38, -30, 76, 60); pen.stroke('body', 1.6);
    ledVert(pen, -20, grad(0, 1, 0, -8, 0, 6), Math.min(1, pinI(s, 0) / 0.01));
    // 两支入射光箭头作为一组放在 LED 与输出触点之间：尖端 x=10，
    // 以 LED 图形垂直中心 y=-1 对称分布（-6、4）。箭杆止于箭头底边，
    // 不再一直画到尖端；DC/AC/MOS 三种变体共用这一组坐标。
    arrows(pen, 10, -1, false, Math.PI, 5, 5, true);
    const on = live(s, 'state') > 0.5;
    dot(pen, 20, -10); dot(pen, 20, 10);
    line(pen, 2, 2.2, [20, 10], on ? [20, -10] : [30, -6]);
    pen.text(s.variant === 'ac' ? 'AC' : s.variant === 'photomos' ? 'MOS' : 'DC', 0, 22, { size: 8, weight: 600 });
  },
};
const OPTO: SymDef = {
  leads: s => {
    const v = s.variant || 'transistor';
    const l: Lead[] = [L(0, s.pins[0], [-20, -20], [-20, -8]), L(1, s.pins[1], [-20, 20], [-20, 6])];
    if (v === 'logic') { l.push(L(2, s.pins[2], [20, -22]), L(3, s.pins[3], [26, 0]), L(4, s.pins[4], [20, 22]), L(5, s.pins[5], [-20, -30])); return l; }
    if (v === 'triac' || v === 'triac_zc') { l.push(L(2, s.pins[2], [24, -20], [24, -14]), L(3, s.pins[3], [24, 20], [24, 14])); return l; }
    l.push(L(2, s.pins[2], [32, -20], [16, -8]), L(3, s.pins[3], [32, 20], [16, 8]));
    if (v === 'transistor_b') l.push(L(4, s.pins[4], [20, 34], [12, 14]));
    return l;
  },
  bbox: () => [-40, -32, 40, 32],
  draw(pen, s) {
    const v = s.variant || 'transistor';
    pen.begin(); pen.rect(-38, -30, 76, 60); pen.stroke('body', 1.6);
    ledVert(pen, -20, grad(0, 1, 0, -8, 0, 6), Math.min(1, pinI(s, 0) / 0.01));
    if (v === 'slot') {
      line(pen, 'body', 1.4, [-4, -26], [-4, 26]); line(pen, 'body', 1.4, [4, -26], [4, 26]);
      if (live(s, 'blocked') > 0.5) { pen.begin(); pen.rect(-4, -12, 8, 24); pen.fill('body'); }
    } else if (v === 'reflective') {
      line(pen, 'body', 1.4, [-8, -4], [0, -24], [8, -4]);
    } else arrows(pen, 6, -2, false, Math.PI);
    if (v === 'triac' || v === 'triac_zc') {
      const st = grad(2, 3, 0, -14, 0, 14);
      pen.begin(); pen.M(16, -14); pen.L(32, -14); pen.L(24, 0); pen.Z(); pen.stroke(st, 1.8);
      pen.begin(); pen.M(16, 14); pen.L(32, 14); pen.L(24, 0); pen.Z(); pen.stroke(st, 1.8);
      if (v === 'triac_zc') pen.text('ZC', 30, 24, { size: 7, weight: 600 });
      return;
    }
    if (v === 'logic') {
      pen.begin(); pen.M(10, -10); pen.L(10, 10); pen.L(24, 0); pen.Z(); pen.stroke('body', 1.8);
      return;
    }
    line(pen, 'body', 2, [16, -14], [16, 14]);
    if (v === 'darlington') pen.text('×2', 30, 0, { size: 8, weight: 600 });
    // 发射极箭头必须与 (16,8)→(32,20) 的斜线共线。旧三角形的三个点不在线的方向上，
    // 放大后看起来像一段多余折线；这里以 37° 方向生成真正的 NPN 向外箭头。
    const ea = Math.atan2(12, 16), ex = 32, ey = 20, el = 7, ew = 0.52;
    pen.begin();
    pen.M(ex, ey);
    pen.L(ex - el * Math.cos(ea - ew), ey - el * Math.sin(ea - ew));
    pen.L(ex - el * Math.cos(ea + ew), ey - el * Math.sin(ea + ew));
    pen.Z();
    pen.fill(3);
  },
};

/* ------------------------------------------------------------ crystals, resonators */
function xtalGlyph(pen: Pen, st: Style) {
  line(pen, st, 2, [-8, -12], [-8, 12]); line(pen, st, 2, [8, -12], [8, 12]);
  pen.begin(); pen.rect(-4, -14, 8, 28); pen.stroke('body', 2);
}
const XTAL: SymDef = {
  leads: s => {
    const l: Lead[] = [L(0, s.pins[0], [-8, 0]), L(1, s.pins[1], [8, 0])];
    if (s.pins.length === 4) l.push(L(2, s.pins[2], [0, -20]), L(3, s.pins[3], [0, 20]));
    return l;
  },
  bbox: s => (s.pins.length === 4 ? [-16, -22, 16, 22] : [-10, -16, 10, 16]),
  draw(pen, s) {
    xtalGlyph(pen, grad(0, 1, -8, 0, 8, 0));
    if (s.pins.length === 4) { pen.begin(); pen.rect(-14, -20, 28, 40); pen.stroke('body', 1.2, [3, 3]); }
  },
};
const RESONATOR: SymDef = {
  leads: s => (s.pins.length === 2 ? [L(0, s.pins[0], [-8, 0]), L(1, s.pins[1], [8, 0])] : [L(0, s.pins[0], [-8, 0]), L(1, s.pins[1], [0, 26]), L(2, s.pins[2], [8, 0])]),
  bbox: s => (s.pins.length === 2 ? [-10, -16, 10, 16] : [-28, -16, 28, 28]),
  draw(pen, s) {
    if (s.pins.length === 2) { xtalGlyph(pen, grad(0, 1, -8, 0, 8, 0)); return; }
    xtalGlyph(pen, grad(0, 2, -8, 0, 8, 0));
    for (const x of [-22, 22]) {
      line(pen, x < 0 ? 0 : 2, 1.6, [x < 0 ? -8 : 8, 0], [x, 0], [x, 10]);
      line(pen, 'body', 1.8, [x - 5, 10], [x + 5, 10]); line(pen, 'body', 1.8, [x - 5, 15], [x + 5, 15]);
      line(pen, 1, 1.6, [x, 15], [x, 26], [0, 26]);
    }
  },
};

/* ------------------------------------------------------------ passives */
function zig(pen: Pen, x0: number, x1: number, y: number, st: Style, amp = 5) {
  const n = 8, w = (x1 - x0) / n;
  pen.begin(); pen.M(x0, y);
  for (let k = 1; k < n; k++) pen.L(x0 + k * w, y + (k % 2 ? -amp : amp));
  pen.L(x1, y); pen.stroke(st, 2);
}
const POT_DUAL: SymDef = {
  leads: s => [L(0, s.pins[0], [-16, -20]), L(1, s.pins[1], [16, -20]), L(2, s.pins[2], [0, -30]), L(3, s.pins[3], [-16, 60]), L(4, s.pins[4], [16, 60]), L(5, s.pins[5], [0, 50])],
  bbox: () => [-18, -32, 18, 66],
  draw(pen) {
    zig(pen, -16, 16, -20, grad(0, 1, -16, 0, 16, 0)); zig(pen, -16, 16, 60, grad(3, 4, -16, 0, 16, 0));
    for (const [y, k] of [[-28, 2], [52, 5]] as [number, number][]) { pen.begin(); pen.M(-4, y - 2); pen.L(0, y + 5); pen.L(4, y - 2); pen.Z(); pen.fill(k); }
    pen.begin(); pen.M(10, -26); pen.L(10, 54); pen.stroke('body', 1.2, [3, 3]);
  },
};
const RNET: SymDef = {
  leads: s => {
    if (/^bus/.test(s.variant || '')) return s.pins.map((p, k) => (k === 0 ? L(0, p, [0, -20]) : L(k, p, [p[0], 20])));
    return s.pins.map((p, k) => L(k, p, [p[0] < 0 ? -16 : 16, p[1]]));
  },
  bbox: s => { const b = bboxOf(s.pins, 0); return /^bus/.test(s.variant || '') ? [b[0] - 8, -22, b[2] + 8, 22] : [-22, b[1] - 10, 22, b[3] + 10]; },
  draw(pen, s) {
    if (/^bus/.test(s.variant || '')) {
      const xs = s.pins.slice(1).map(p => p[0]);
      line(pen, 0, 2, [Math.min(...xs), -20], [Math.max(...xs), -20]);
      for (let k = 1; k < s.pins.length; k++) {
        const x = s.pins[k][0];
        pen.begin(); pen.M(x, -20); for (let j = 1; j < 8; j++) pen.L(x + (j % 2 ? -4 : 4), -20 + j * 5); pen.L(x, 20); pen.stroke(grad(0, k, 0, -20, 0, 20), 2);
      }
      return;
    }
    for (let k = 0; k < s.pins.length; k += 2) zig(pen, -16, 16, s.pins[k][1], grad(k, k + 1, -16, 0, 16, 0), 4);
    const ys = s.pins.map(p => p[1]);
    pen.begin(); pen.rect(-20, Math.min(...ys) - 9, 40, Math.max(...ys) - Math.min(...ys) + 18); pen.stroke('body', 1, [2, 2]);
  },
};
const CMC: SymDef = {
  /**
   * 生成共模扼流圈两组绕组与四个固定引脚之间的正交引线。
   *
   * 背景：引脚表固定为 a1(-40,-40)、b1(40,-40)、a2(-40,40)、b2(40,40)，
   * 绕组移至 y=-20 和 y=20 后，必须保留从原引脚到绕组端部的连接。
   * 上组两端经 x=±18 的竖直线接到引脚，下组同理；不改变引脚编号和坐标。
   *
   * @param s 当前符号状态；s.pins[0..3] 依次对应 a1、b1、a2、b2。
   * @returns 四条带引脚编号的折线路径，每条路径均从实际引脚出发。
   * @throws 引脚缺失时会产生无效路径；正常 cmc 变体始终提供四个引脚。
   * @example
   * const leads = CMC.leads!(canonicalState('cmc'));
   */
  leads: s => [
    L(0, s.pins[0], [-18, -40], [-18, -20]), L(1, s.pins[1], [18, -40], [18, -20]),
    L(2, s.pins[2], [-18, 40], [-18, 20]), L(3, s.pins[3], [18, 40], [18, 20]),
  ],
  leadWidth: 2,
  bbox: () => [-24, -30, 24, 30],
  /**
   * 绘制上下两个水平绕组、共用双磁芯线和同名端圆点。
   *
   * 背景：旧实现把绕组放在 y=±40，而磁芯线位于 y=±6，导致两者视觉上
   * 分离。现将绕组放在 y=-20/+20，两条磁芯线放在 y=-6/+6，使两组
   * 绕组共享同一磁芯；两个圆点均位于对应绕组左端外侧，表示同名端。
   *
   * @param pen 画布或 SVG 画笔；绕组使用引脚 0→1、2→3 的渐变色。
   * @returns 无返回值；两组各四段绕组圆弧、两条磁芯线和两个圆点写入 pen。
   * @throws 本函数不主动捕获画笔异常。
   * @example
   * CMC.draw(pen, canonicalState('cmc'));
   */
  draw(pen) {
    for (const [y, a, b, upper] of [[-20, 0, 1, true], [20, 2, 3, false]] as [number, number, number, boolean][]) {
      pen.begin(); pen.M(-18, y);
      // A(π→0)：ccw=false 中点 y=-1（向上凸），ccw=true 中点 y=+1（向下凸）。
      // 两组绕组的圆弧均朝向中间的双磁芯线：上组向下，下组向上。
      for (let k = 0; k < 4; k++) pen.A(-13.5 + k * 9, y, 4.5, Math.PI, 0, upper);
      pen.stroke(grad(a, b, -18, 0, 18, 0), 2);
    }
    line(pen, 'body', 1.5, [-18, -6], [18, -6]); line(pen, 'body', 1.5, [-18, 6], [18, 6]);
    dot(pen, -22, -27, 2.2); dot(pen, -22, 13, 2.2);
  },
};
const CAP3: SymDef = {
  /**
   * 生成三端馈通电容的输入、输出和接地引线。
   *
   * 背景：in/out 位于 x=±40、y=0，gnd 位于 x=0、y=40；主导体在
   * x=±20 之间由 draw 接续，接地引线从下极板中点 y=12 延伸到引脚。
   * 不增加任何游离的板端引线或第四个连接点。
   *
   * @param s 当前符号状态；s.pins 顺序固定为 in、out、gnd，单位 px。
   * @returns 三条带引脚编号的引线路径，分别对应输入、输出和接地。
   * @throws 引脚缺失时 L 会收到 undefined 并在绘制时暴露错误；正常器件始终提供三端。
   * @example
   * const leads = CAP3.leads!(canonicalState('cap3'));
   */
  leads: s => [L(0, s.pins[0], [-20, 0]), L(1, s.pins[1], [20, 0]), L(2, s.pins[2], [0, 12])],
  leadWidth: 2,
  // bbox 必须覆盖贯通导体 x=±20（draw 中 -20→20）、上下弧形极板和接地支路到 y=12；
  // 四周各留 2 px 线宽余量。
  bbox: () => [-22, -20, 22, 16],
  /**
   * 绘制贯通导体、上下弧形极板和接地支路。
   *
   * 背景：输入与输出由同一水平导体连接；上下两块半圆弧构成穿心式电容的
   * 极板，弧的开口端朝外、弧底或弧顶靠近导体，下极板中点引至 gnd。
   * 弧线尺寸收紧为半径 7 px、线宽 2 px，与库内其它符号一致，并只保留
   * in、out、gnd 三个真实端点。
   *
   * @param pen 画布或 SVG 画笔；主导体使用引脚 0→1 渐变，上极板用引脚 0 色，下极板与接地支路用引脚 2 色。
   * @returns 无返回值；所有图形以 2 px 线宽写入画笔。
   * @throws 本函数不主动抛出异常；画笔实现错误会向上传递。
   * @example
   * CAP3.draw(pen, canonicalState('cap3'));
   */
  draw(pen) {
    // 直通导体：输入与输出由同一条水平线连接，表示信号穿过元件。
    line(pen, grad(0, 1, -20, 0, 20, 0), 2, [-20, 0], [20, 0]);
    // 上极板：开口向上的半圆弧，弧底靠近导体但不与导体相交。
    pen.begin(); pen.A(0, -10, 7, Math.PI, 0, true); pen.stroke(0, 2);
    // 下极板：开口向下的半圆弧，弧顶靠近导体，并由弧顶中点向下接 gnd。
    pen.begin(); pen.A(0, 10, 7, Math.PI, 0, false); pen.stroke(2, 2);
    line(pen, 2, 2, [0, 3], [0, 12]);
  },
};
const XFMR_MULTI: SymDef = {
  leads: s => s.pins.map((p, k) => {
    if (s.variant === 'current') return k < 2 ? L(k, p, [p[0] < 0 ? -20 : 20, -40]) : L(k, p, [p[0], 16]);
    return L(k, p, [p[0] < 0 ? -14 : 14, p[1]]);
  }),
  bbox: s => (s.variant === 'current' ? [-28, -52, 28, 28] : (() => { const b = bboxOf(s.pins, 0); return [-24, b[1] - 6, 24, b[3] + 6] as [number, number, number, number]; })()),
  draw(pen, s) {
    const v = s.variant || 'ct';
    const n = (name: string) => (EXTN[v] || []).indexOf(name);
    if (v === 'current') {
      line(pen, grad(0, 1, -20, 0, 20, 0), 2, [-20, -40], [20, -40]);
      pen.begin(); pen.circle(0, -40, 10); pen.stroke('body', 1.5);
      pen.begin(); pen.M(-20, 16); for (let k = 0; k < 4; k++) pen.A(-15 + k * 10, 16, 5, Math.PI, 0, false); pen.stroke(grad(2, 3, -20, 0, 20, 0), 2);
      line(pen, 'body', 1.5, [-22, 4], [22, 4]);
      return;
    }
    const wind = (a: number, b: number, side: number) => { const ya = s.pins[a][1], yb = s.pins[b][1]; coil(pen, 14 * side, ya, yb, grad(a, b, 0, ya, 0, yb), side < 0); };
    const W: Record<string, [string, string, number][]> = {
      ct: [['p1', 'p2', -1], ['s1', 's2', 1]], ct_pri: [['p1', 'p2', -1], ['s1', 's2', 1]],
      dual: [['p1', 'p2', -1], ['s1', 's2', 1], ['s3', 's4', 1]], flyback: [['p1', 'p2', -1], ['a1', 'a2', -1], ['s1', 's2', 1]],
    };
    for (const [a, b, side] of W[v] || W.ct) wind(n(a), n(b), side);
    const ys = s.pins.map(p => p[1]);
    line(pen, 'body', 1.5, [-3, Math.min(...ys)], [-3, Math.max(...ys)]); line(pen, 'body', 1.5, [3, Math.min(...ys)], [3, Math.max(...ys)]);
    dot(pen, -22, Math.min(...ys) + 6, 2); dot(pen, 22, Math.min(...ys) + 6, 2);
  },
};
/** pin name lists for xfmr_multi drawing (must match ext-pins.ts) */
const EXTN: Record<string, string[]> = {
  ct: ['p1', 'p2', 's1', 'sct', 's2'], ct_pri: ['p1', 'pct', 'p2', 's1', 's2'], dual: ['p1', 'p2', 's1', 's2', 's3', 's4'],
  flyback: ['p1', 'p2', 'a1', 'a2', 's1', 's2'], current: ['p1', 'p2', 's1', 's2'],
};
const JUMPER: SymDef = {
  leads: s => { const l = [L(0, s.pins[0], [-14, 0]), L(1, s.pins[1], [14, 0])]; if (s.pins.length === 3) l.push(L(2, s.pins[2], [0, 8])); return l; },
  bbox: s => (s.pins.length === 3 ? [-18, -10, 18, 10] : [-16, -10, 16, 10]),
  draw(pen, s) {
    // a closed solder jumper is always bridged; an open one follows its live state (0 = open)
    const v = s.variant || 'open', st = v === 'closed' || v === 'link0' ? 1 : Math.round(live(s, 'state', 0));
    if (v === 'link0') { pen.begin(); pen.M(-14, 0); pen.Q(0, -16, 14, 0); pen.stroke(grad(0, 1, -14, 0, 14, 0), 2); return; }
    if (s.pins.length === 3) {
      for (const x of [-14, -4, 6]) { pen.begin(); pen.rect(x, -6, 8, 12); pen.fill('body'); }
      pen.begin(); pen.rect(st ? -1 : -9, -3, 10, 6); pen.fill('accent');
      return;
    }
    pen.begin(); pen.A(-4, 0, 7, Math.PI / 2, -Math.PI / 2, false); pen.Z(); pen.fill('body');
    pen.begin(); pen.A(4, 0, 7, -Math.PI / 2, Math.PI / 2, false); pen.Z(); pen.fill('body');
    if (st) { pen.begin(); pen.rect(-5, -3, 10, 6); pen.fill('accent'); }
  },
};
const NET_TIE: SymDef = {
  leads: s => { const l = [L(0, s.pins[0], [-10, 0]), L(1, s.pins[1], [10, 0])]; if (s.pins.length === 3) l.push(L(2, s.pins[2], [0, 6])); return l; },
  bbox: () => [-12, -6, 12, 8],
  draw(pen) { line(pen, 'body', 2, [-10, 0], [10, 0]); },
};

/* ------------------------------------------------------------ diodes, thyristors, GDT */
const BRIDGE: SymDef = {
  leads: s => [L(0, s.pins[0], [-24, 0]), L(1, s.pins[1], [24, 0]), L(2, s.pins[2], [0, -24]), L(3, s.pins[3], [0, 24])],
  bbox: () => [-28, -36, 28, 36],
  draw(pen) {
    diodeGlyph(pen, [-24, 0], [0, -24], 'body', 5); diodeGlyph(pen, [24, 0], [0, -24], 'body', 5);
    diodeGlyph(pen, [0, 24], [-24, 0], 'body', 5); diodeGlyph(pen, [0, 24], [24, 0], 'body', 5);
    pen.text('+', 10, -30, { size: 9, weight: 700 }); pen.text('−', 10, 30, { size: 9, weight: 700 });
  },
};
const DIODE2: SymDef = {
  /**
   * 生成双二极管各引脚到图形的引线。
   *
   * @param s 当前符号状态；cc/ca 的第三脚为公共端，series 的第三脚为中点，
   *          dual 的四个引脚分别属于两个隔离二极管。
   * @returns 每个引脚对应的水平或垂直引线路径，不改变引脚顺序。
   * @throws 引脚缺失时可能产生无效路径；正常变体的引脚表与名称顺序一致。
   * @example
   * const leads = DIODE2.leads!(canonicalState('diode2', 'cc'));
   */
  leads: s => s.pins.map((p, k) => L(k, p, p[1] === 40 ? [p[0], 4] : [p[0] < 0 ? -24 : 24, p[1]])),
  leadWidth: 2,
  bbox: () => [-26, -28, 26, 28],
  /**
   * 绘制共阴、共阳、串联或隔离双二极管。
   *
   * 背景：cc/ca 的两个二极管在 x=8 的公共竖线上连接，并在 (8,0)
   * 增加实心圆点，明确第三脚与公共竖线的连接；series 保留中点圆点；
   * dual 的两对器件相互隔离，不添加公共连接点。
   *
   * @param pen 画布或 SVG 画笔；二极管与公共线使用对应引脚颜色。
   * @param s 当前符号状态，variant 为 cc、ca、series 或 dual。
   * @returns 无返回值；图形及必要的连接圆点写入 pen。
   * @throws 本函数不主动抛出异常；未知 variant 按隔离双管绘制。
   * @example
   * DIODE2.draw(pen, canonicalState('diode2', 'ca'));
   */
  draw(pen, s) {
    const v = s.variant || 'cc';
    if (v === 'cc') {
      diodeGlyph(pen, [-24, -20], [8, -20], 0); diodeGlyph(pen, [-24, 20], [8, 20], 1);
      line(pen, 2, 2, [8, -20], [8, 20]); line(pen, 2, 2, [8, 0], [24, 0]); dot(pen, 8, 0, 2.6, 2);
    } else if (v === 'ca') {
      diodeGlyph(pen, [8, -20], [-24, -20], 0); diodeGlyph(pen, [8, 20], [-24, 20], 1);
      line(pen, 2, 2, [8, -20], [8, 20]); line(pen, 2, 2, [8, 0], [24, 0]); dot(pen, 8, 0, 2.6, 2);
    } else if (v === 'series') { diodeGlyph(pen, [-24, 0], [0, 0], 0); diodeGlyph(pen, [0, 0], [24, 0], 2); line(pen, 1, 2, [0, 0], [0, 4]); dot(pen, 0, 0, 2.4); }
    else { diodeGlyph(pen, [-24, -20], [24, -20], 0); diodeGlyph(pen, [-24, 20], [24, 20], 2); }
  },
};
const SCR: SymDef = {
  /**
   * 生成晶闸管的主端子和门极引线。
   *
   * 门极从三角形右侧尖端 (10,0) 起笔，斜线到 (20,16) 后竖直连接外部引脚。
   * 旧实现从 (8,9) 起笔，导致斜线与三角形尖端之间出现断开的折线段。
   * 外部引脚 s.pins 保持不变，因此已有导线和仿真节点不会因图形修正而移动。
   */
  leads: s => [L(0, s.pins[0], [-10, 0]), L(1, s.pins[1], [10, 0]), L(2, s.pins[2], [20, 16], [10, 0])],
  bbox: () => [-12, -12, 14, 14],
  draw(pen) { diodeGlyph(pen, [-10, 0], [10, 0], grad(0, 1, -10, 0, 10, 0), 8); },
};
const TRIAC: SymDef = {
  /**
   * 生成双向晶闸管的 MT1、MT2 和门极引线。
   *
   * 两侧主端子的主体侧终点由 ±10 收到 ±6，与两条 x=±6 的竖线本体相接；
   * 外部引脚仍位于原网格端点。门极从右侧中部尖端 (6,0) 起笔，经 (20,16)
   * 折向竖直引脚，避免旧起点 (8,10) 离开三角形和竖线形成悬空斜线。
   */
  leads: s => [L(0, s.pins[0], [6, 0]), L(1, s.pins[1], [-6, 0]), L(2, s.pins[2], [20, 16], [6, 0])],
  bbox: () => [-12, -14, 14, 14],
  draw(pen) {
    const st = grad(1, 0, -10, 0, 10, 0);
    line(pen, st, 2, [-6, -12], [-6, 12]); line(pen, st, 2, [6, -12], [6, 12]);
    pen.begin(); pen.M(-6, -12); pen.L(6, -6); pen.L(-6, 0); pen.Z(); pen.stroke(st, 1.8);
    pen.begin(); pen.M(6, 0); pen.L(-6, 6); pen.L(6, 12); pen.Z(); pen.stroke(st, 1.8);
  },
};
const GDT: SymDef = {
  leads: s => { const l = [L(0, s.pins[0], [-16, 0]), L(1, s.pins[1], [16, 0])]; if (s.pins.length === 3) l.push(L(2, s.pins[2], [0, 12])); return l; },
  bbox: () => [-18, -14, 18, 14],
  draw(pen, s) {
    pen.begin(); pen.A(0, 0, 14, 0, Math.PI * 2); pen.stroke('body', 1.6);
    line(pen, 0, 2, [-16, 0], [-4, 0]); line(pen, 1, 2, [4, 0], [16, 0]);
    if (s.pins.length === 3) line(pen, 2, 2, [0, 12], [0, 5]);
    dot(pen, 0, -7, 1.8);
  },
};

/* ------------------------------------------------------------ opto parts */
const LED_RGB: SymDef = {
  leads: s => {
    return [L(0, s.pins[0], [-14, -40]), L(1, s.pins[1], [-14, 0]), L(2, s.pins[2], [-14, 40]), L(3, s.pins[3], [16, 0])];
  },
  bbox: () => [-16, -54, 20, 50],
  draw(pen, s) {
    const ca = s.variant === 'ca';
    const cols = ['red', 'green', 'blue'];
    [-40, 0, 40].forEach((y, k) => {
      const g = Math.min(1, pinI(s, k) / 0.015);
      if (g > 0.02) { pen.begin(); pen.circle(-2, y, 10); pen.fill({ glow: 0.15 + 0.6 * g, color: cols[k] }); }
      if (ca) diodeGlyph(pen, [12, y], [-14, y], k, 6); else diodeGlyph(pen, [-14, y], [12, y], k, 6);
    });
    line(pen, 3, 2, [12, -40], [12, 40]); line(pen, 3, 2, [12, 0], [16, 0]);
    pen.text('RGB', -2, -52, { size: 7, weight: 600 });
  },
};
const LED_BAR: SymDef = {
  leads: s => s.pins.map((p, k) => L(k, p, [p[0] < 0 ? -14 : 14, p[1]])),
  bbox: s => { const ys = s.pins.map(p => p[1]); return [-20, Math.min(...ys) - 12, 20, Math.max(...ys) + 12]; },
  draw(pen, s) {
    for (let k = 0; k < s.pins.length; k += 2) {
      const y = s.pins[k][1], g = Math.min(1, pinI(s, k) / 0.015);
      if (g > 0.02) { pen.begin(); pen.rect(-14, y - 8, 28, 16); pen.fill({ glow: 0.2 + 0.6 * g, color: s.p?.color }); }
      diodeGlyph(pen, [-14, y], [14, y], grad(k, k + 1, -14, 0, 14, 0), 6);
    }
    const ys = s.pins.map(p => p[1]);
    pen.begin(); pen.rect(-18, Math.min(...ys) - 10, 36, Math.max(...ys) - Math.min(...ys) + 20); pen.stroke('body', 1, [2, 2]);
  },
};
const PHOTOTR: SymDef = {
  leads: s => { const l = [L(0, s.pins[0], [18, -16], [8, -2]), L(1, s.pins[1], [18, 16], [8, 2])]; if (s.pins.length === 3) l.push(L(2, s.pins[2], [-4, 0])); return l; },
  bbox: () => [-24, -26, 30, 26],
  draw(pen) {
    pen.begin(); pen.circle(8, 0, 22); pen.stroke('body', 1.4);
    line(pen, 'body', 2, [0, -13], [0, 13]);
    pen.begin(); pen.M(20, 24); pen.L(12, 21); pen.L(16, 16); pen.Z(); pen.fill(1);
    // 入射光从右上方射向光电晶体管：尾部在右上，尖端落在圆内管芯上方。
    arrows(pen, 10, -12, false, -1.0);
  },
};

/* ------------------------------------------------------------ logic gates (IEEE shapes, any input count) */
/**
 * 解析扩展逻辑门的变体并计算主体几何参数。
 *
 * 背景：gate 的变体同时包含输入数量、施密特/三态后缀和可选电源脚；
 * AND、OR 与缓冲器的右端并不相同，反相气泡必须接在各自轮廓之外。
 * 本函数只读取变体和引脚表，不修改器件参数或引脚坐标。
 *
 * @param s 当前符号状态；variant 形如 nand2_p、xor2、inv_st 或 tri_inv。
 * @returns 包含 fn（功能名）、ins（输入数）、H（半高）、neg（是否反相）、
 *          right（门体右端 x）和 outEnd（输出引线/气泡外缘 x）的对象，单位 px。
 * @throws 本函数不主动抛出异常；s.pins 缺失时后续过滤可能抛出 TypeError，正常调用均提供引脚数组。
 * @example
 * const g = gateGeom(canonicalState('gate', 'nand2'));
 * // g.right === 32, g.outEnd === 40（气泡右缘 right + 8）
 */
function gateGeom(s: SymState) {
  const v = (s.variant || 'nand2').replace(/_p$/, '');
  const fn = v.replace(/\d+$/, '');
  const ins = s.pins.filter((_, k) => k < s.pins.length && /^in/.test(GN(s)[k])).length;
  const H = /buf|inv/.test(fn) ? 20 : Math.max(24, (ins - 1) * 20 + 12);
  const neg = /^(nand|nor|xnor|inv|inv_st|tri_inv)$/.test(fn);
  const right = /and/.test(fn) ? 32 : /or/.test(fn) ? 28 : 24;
  // 气泡左缘与门体右端相接，输出引线止于半径 4 的气泡外缘。
  return { fn, ins, H, neg, right, outEnd: neg ? right + 8 : right };
}
function GN(s: SymState): string[] {
  const v = s.variant || 'nand2';
  const base = v.replace(/_p$/, '');
  const fn = base.replace(/\d+$/, '');
  const n = Number(base.match(/\d+$/)?.[0] || 1);
  const names = /^tri/.test(fn) ? ['in', 'oe', 'out'] : /buf|inv/.test(fn) ? ['in', 'out'] : [...Array.from({ length: n }, (_, k) => 'in' + (k + 1)), 'out'];
  if (/_p$/.test(v)) names.push('VCC', 'GND');
  return names;
}
/**
 * 计算扩展 OR/NOR/XOR/XNOR 门背弧在输入高度上的横坐标。
 *
 * 背景：主体背弧从 (-24,-H) 经控制点 (-12,0) 到 (-24,H)，其 y 随参数
 * 线性变化，而 x=-24+24t(1-t)。XOR/XNOR 还在左侧 8 px 处绘制同形外弧，
 * 因此输入引线需止于外弧，避免穿过两条弧线。
 *
 * @param y 输入引脚的本地纵坐标（px）。
 * @param H 门体半高（px），由 gateGeom 按输入数量计算且大于 0。
 * @param exclusive true 表示 XOR/XNOR，需额外向左偏移 8 px。
 * @returns 输入引线主体侧终点的 x 坐标（px）。
 * @throws 本函数不主动抛出异常；H=0 时会得到非有限值，正常门体 H 至少为 20。
 * @example
 * const x = orX(-20, 32, false); // NOR 上方输入的背弧交点
 */
const orX = (y: number, H: number, exclusive: boolean) => {
  const t = Math.max(0, Math.min(1, (y / H + 1) / 2));
  return -24 + 24 * t * (1 - t) - (exclusive ? 8 : 0);
};
const GATE: SymDef = {
  /**
   * 按扩展门的引脚名生成输入、输出、三态使能和电源引脚引线。
   *
   * @param s 当前符号状态；引脚顺序必须与 ext-pins.ts 的 gate 变体表一致。
   * @returns 每个引脚对应的引线路径；输出止于气泡外缘，输入止于实际门弧。
   * @throws 引脚数量超出 GN(s) 名称表时按 undefined 名称进入输入分支，正常变体不会出现此情况。
   * @example
   * const leads = GATE.leads!(canonicalState('gate', 'nor3'));
   */
  leads: s => {
    const names = GN(s), g = gateGeom(s);
    return s.pins.map((p, k) => {
      const nm = names[k];
      if (nm === 'out') return L(k, p, [g.outEnd, 0]);
      if (nm === 'oe') return L(k, p, [0, -10]);
      if (nm === 'VCC') return L(k, p, [-20, /buf|inv/.test(g.fn) ? -18 : -g.H]);
      if (nm === 'GND') return L(k, p, [-20, /buf|inv/.test(g.fn) ? 18 : g.H]);
      const x = /or/.test(g.fn) ? orX(p[1], g.H, g.fn.startsWith('x')) : -24;
      return L(k, p, [x, p[1]]);
    });
  },
  leadWidth: 2,
  bbox: s => { const g = gateGeom(s); return [-34, -g.H - 2, g.outEnd + 3, g.H + 2]; },
  /**
   * 绘制扩展门的 IEEE 轮廓、施密特标记、XOR 外弧和输出反相气泡。
   *
   * @param pen 画布或 SVG 画笔。
   * @param s 当前符号状态；用于确定门功能、半高和反相位置。
   * @returns 无返回值；门体和气泡统一使用 2 px 线宽，施密特标记保留较细线宽。
   * @throws 本函数不主动捕获画笔异常；无效状态导致的几何错误会向上传递。
   * @example
   * GATE.draw(pen, canonicalState('gate', 'inv_st'));
   */
  draw(pen, s) {
    const g = gateGeom(s), H = g.H, st = 'body' as Style;
    if (/buf|inv/.test(g.fn)) {
      pen.begin(); pen.M(-24, -20); pen.L(24, 0); pen.L(-24, 20); pen.Z(); pen.stroke(st, 2);
      if (/_st/.test(g.fn)) { pen.begin(); pen.M(-8, 5); pen.L(0, 5); pen.L(-2, -5); pen.L(4, -5); pen.M(-6, 5); pen.L(-4, -5); pen.L(4, -5); pen.stroke(st, 1.2); }
    } else if (/and/.test(g.fn)) {
      pen.begin(); pen.M(-24, -H); pen.L(0, -H); pen.Q(32, -H, 32, 0); pen.Q(32, H, 0, H); pen.L(-24, H); pen.Z(); pen.stroke(st, 2);
    } else {
      pen.begin(); pen.M(-24, -H); pen.Q(8, -H, 28, 0); pen.Q(8, H, -24, H); pen.Q(-12, 0, -24, -H); pen.stroke(st, 2);
      if (g.fn.startsWith('x')) { pen.begin(); pen.M(-32, -H); pen.Q(-20, 0, -32, H); pen.stroke(st, 2); }
    }
    if (g.neg) { pen.begin(); pen.circle(g.right + 4, 0, 4); pen.stroke(st, 2); }
  },
};

/* ------------------------------------------------------------ board items, RF */
const TP: SymDef = {
  leads: s => [L(0, s.pins[0], [0, -8])],
  bbox: () => [-8, -24, 8, -6],
  draw(pen, s) {
    // pad: a filled SMD pad; loop: an open wire loop
    if (s.variant === 'loop') { pen.begin(); pen.circle(0, -15, 7); pen.stroke('body', 2); }
    else { pen.begin(); pen.circle(0, -15, 6); pen.fill('body'); }
    if (s.p?.label) pen.text(String(s.p.label), 12, -15, { size: 9, align: 'left' });
  },
};
const MHOLE: SymDef = {
  leads: s => (s.variant === 'np' ? [] : [L(0, s.pins[0], [0, -8])]),
  bbox: s => (s.variant === 'np' ? [-12, -12, 12, 12] : [-12, -32, 12, -6]),
  draw(pen, s) {
    const cy = s.variant === 'np' ? 0 : -20;
    pen.begin(); pen.circle(0, cy, 11); pen.stroke('body', 2);
    pen.begin(); pen.circle(0, cy, 5); pen.stroke('body', 1.4);
    if (s.variant !== 'np') { line(pen, 'body', 1.2, [-11, cy], [11, cy]); line(pen, 'body', 1.2, [0, cy - 11], [0, cy + 11]); }
  },
};
const FIDUCIAL: SymDef = {
  leads: () => [],
  bbox: () => [-11, -11, 11, 11],
  draw(pen) { pen.begin(); pen.circle(0, 0, 10); pen.stroke('body', 1.2); dot(pen, 0, 0, 5); },
};
const ANTENNA: SymDef = {
  leads: s => s.pins.map((p, k) => L(k, p, [p[0], 0])),
  bbox: s => (s.variant === 'dipole' ? [-34, -4, 34, 4] : s.variant === 'chip' || s.variant === 'pcb' ? [-6, -30, 44, 4] : [-16, -30, 16, 2]),
  draw(pen, s) {
    const v = s.variant || 'mono';
    if (v === 'dipole') { line(pen, 0, 2, [-20, 0], [-32, 0]); line(pen, 1, 2, [20, 0], [32, 0]); return; }
    if (v === 'chip' || v === 'pcb') { line(pen, 0, 2, [0, 0], [0, -24], [40, -24]); line(pen, 1, 2, [40, 0], [40, -10]); pen.begin(); pen.rect(8, -30, 26, 12); pen.stroke('body', 1.4); return; }
    line(pen, 0, 2, [0, 0], [0, -28]); line(pen, 'body', 2, [-14, -28], [0, -10], [14, -28]);
  },
};

/* ------------------------------------------------------------ two-pin bodies */
const rectBody = (mark: (pen: Pen, s: SymState) => void, body = 32, half = 10, box?: () => [number, number, number, number]): SymDef => ({
  body, half,
  box,
  draw(pen, s) { pen.begin(); pen.rect(-14, -6, 28, 12); pen.stroke(grad(0, 1, -14, 0, 14, 0), 2); mark(pen, s); },
});
const thermo = (label: string) => rectBody(pen => {
  line(pen, 'body', 1.4, [-18, 10], [-10, 10], [12, -12]);
  pen.text(label, 18, -12, { size: 8, weight: 600, align: 'left' });
}, 32, 14, () => [-20, -18, 30, 12]);
const motorLike = (glyph: string, extra?: (pen: Pen, s: SymState) => void): SymDef => ({
  body: 36, half: 18,
  box: () => [-27, -19, 19, 19],
  draw(pen, s) {
    pen.begin(); pen.circle(0, 0, 16); pen.stroke('body', 2);
    pen.upright(0, 0, () => pen.text(glyph, 0, 0, { size: 12, weight: 700, style: 'value', centerM: true }));
    pen.begin(); pen.M(-25, -10); pen.L(-19, -10); pen.M(-22, -13); pen.L(-22, -7); pen.stroke(0, 1.6);
    extra?.(pen, s);
  },
});

const TWO: Record<string, SymDef> = {
  // a tripped polyfuse says so (it resets by itself once the fault is gone and it cools)
  pptc: ((d: SymDef): SymDef => ({ ...d, draw(pen, s) { d.draw(pen, s); if (s.pop) popMark(pen, s.pop, 14, 6); } }))(thermo('+t°')),
  ptc: thermo('+t°'),
  ntc: thermo('−t°'),
  rtd: thermo('t°'),
  mov: rectBody(pen => { line(pen, 'body', 1.4, [-16, 10], [-8, 10], [8, -10], [16, -10]); pen.text('U', 0, -14, { size: 8, weight: 600 }); }, 32, 16),
  strain: rectBody(pen => { zig(pen, -10, 10, 0, 'body', 3); }),
  ldr: rectBody(pen => arrows(pen, -2, -8, false, -2.2), 32, 22),
  ferrite: {
    body: 28, half: 9,
    draw(pen) { pen.begin(); pen.rect(-10, -8, 20, 16); pen.fill('body'); line(pen, grad(0, 1, -14, 0, 14, 0), 2, [-14, 0], [-10, 0]); line(pen, 1, 2, [10, 0], [14, 0]); },
  },
  diac: {
    body: 20, half: 12,
    draw(pen) {
      const st = grad(0, 1, -10, 0, 10, 0);
      line(pen, st, 2, [-6, -12], [-6, 12]); line(pen, st, 2, [6, -12], [6, 12]);
      pen.begin(); pen.M(-6, -12); pen.L(6, -6); pen.L(-6, 0); pen.Z(); pen.stroke(st, 1.8);
      pen.begin(); pen.M(6, 0); pen.L(-6, 6); pen.L(6, 12); pen.Z(); pen.stroke(st, 1.8);
    },
  },
  crd: {
    body: 20, half: 12,
    draw(pen) {
      const st = grad(0, 1, -10, 0, 10, 0);
      pen.begin(); pen.M(-8, -8); pen.L(8, 0); pen.L(-8, 8); pen.Z(); pen.stroke(st, 2);
      line(pen, 1, 2, [8, -8], [8, 8]); line(pen, 'body', 1.4, [-4, -12], [4, -12]); line(pen, 'body', 1.4, [-4, 12], [4, 12]);
    },
  },
  photodiode: {
    body: 16, half: 22,
    box: () => [-13, -28, 10, 10],
    draw(pen) {
      pen.begin(); pen.M(-8, -8); pen.L(8, 0); pen.L(-8, 8); pen.Z(); pen.stroke(grad(0, 1, -8, 0, 8, 0), 2);
      line(pen, 1, 2, [8, -8], [8, 8]);
      // 入射光从右上方射向二极管。间距由 5 收窄到 3，整组尖端继续向左上移动，
      // 使右下箭头与 x=8 的阴极竖线及三角形上斜边都留出可见间隙；
      // 只调整光电二极管，不影响 LED 和光耦的光箭头。
      arrows(pen, -6, -17, false, -1.1, 3, 4.5, true);
    },
  },
  lamp: {
    body: 28, half: 14,
    draw(pen, s) {
      const on = Math.min(1, Math.abs(Number(s.live?.i ?? 0)) / 0.2);
      if (on > 0.02) { pen.begin(); pen.circle(0, 0, 13); pen.fill({ glow: 0.2 + 0.6 * on, color: s.variant === 'neon' ? 'orange' : 'yellow' }); }
      pen.begin(); pen.circle(0, 0, 12); pen.stroke('body', 2);
      if (s.variant === 'neon') { line(pen, 0, 2, [-12, 0], [-4, 0]); line(pen, 1, 2, [4, 0], [12, 0]); dot(pen, 0, -6, 1.8); }
      else { line(pen, 'body', 1.6, [-8, -8], [8, 8]); line(pen, 'body', 1.6, [-8, 8], [8, -8]); }
    },
  },
  tcouple: {
    body: 28, half: 14,
    draw(pen) {
      line(pen, 0, 2, [-14, -6], [8, 0]); line(pen, 1, 2, [14, 6], [8, 0]);
      dot(pen, 8, 0, 3);
      pen.text('+', -12, -12, { size: 9, weight: 700 });
    },
  },
  dcmotor: motorLike('M', (pen, s) => {
    const rpm = live(s, 'rpm');
    if (rpm) { const a = ((s.live?.extra?.angle ?? 0) as number) * Math.PI / 180; dot(pen, 11 * Math.cos(a), 11 * Math.sin(a), 2, 'accent'); }
  }),
  solenoid: {
    body: 36, half: 14,
    draw(pen) {
      pen.begin(); pen.M(-18, 0); for (let k = 0; k < 4; k++) pen.A(-13.5 + k * 9, 0, 4.5, Math.PI, 0, false); pen.stroke(grad(0, 1, -18, 0, 18, 0), 2);
      pen.begin(); pen.rect(-12, 4, 24, 6); pen.stroke('body', 1.4);
    },
  },
  buzzer: {
    body: 30, half: 16,
    draw(pen, s) {
      pen.begin(); pen.A(0, 4, 13, Math.PI, 0, false); pen.Z(); pen.stroke('body', 2);
      line(pen, 0, 2, [-15, 0], [-6, 0], [-6, 4]); line(pen, 1, 2, [15, 0], [6, 0], [6, 4]);
      pen.text('+', -12, -10, { size: 9, weight: 700 });
      if (/active/.test(s.variant || '')) pen.text('~', 0, -2, { size: 9, weight: 700 });
    },
  },
  speaker: {
    body: 24, half: 18,
    box: () => [-17, -20, 17, 20],
    draw(pen) {
      pen.begin(); pen.rect(-6, -12, 12, 8); pen.stroke('body', 2);
      pen.begin(); pen.M(-6, -4); pen.L(-14, 8); pen.L(14, 8); pen.L(6, -4); pen.stroke('body', 2);
      line(pen, 0, 2, [-12, 0], [-6, -8]); line(pen, 1, 2, [12, 0], [6, -8]);
    },
  },
  solar: {
    body: 16, half: 22,
    box: () => [-15, -34, 10, 18],
    draw(pen) {
      line(pen, 0, 2, [-4, -12], [-4, 12]); line(pen, 1, 2, [4, -6], [4, 6]);
      pen.begin(); pen.rect(-8, -16, 16, 32); pen.stroke('body', 1);
      arrows(pen, -2, -16, false, -2.0);
    },
  },
  peltier: rectBody(pen => pen.text('TEC', 0, 0, { size: 8, weight: 700, style: 'value' })),
};

/** Drawings keyed by type: AG4 merges this into the symbol DEFS (types without an entry use the IC box or fallback). */
export const EXT_DRAW: Record<string, SymDef> = {
  relay: relayDef(false), relay_latch: relayDef(true), ssr: SSR, sw: SW, opto: OPTO,
  xtal: XTAL, resonator: RESONATOR, pot_dual: POT_DUAL, rnet: RNET, cmc: CMC, cap3: CAP3, xfmr_multi: XFMR_MULTI,
  jumper: JUMPER, net_tie: NET_TIE, bridge: BRIDGE, diode2: DIODE2, scr: SCR, triac: TRIAC, gdt: GDT,
  led_rgb: LED_RGB, led_bar: LED_BAR, phototr: PHOTOTR, gate: GATE, tp: TP, mhole: MHOLE, fiducial: FIDUCIAL, antenna: ANTENNA,
  ...TWO,
  ...TLINE_DRAW,
};

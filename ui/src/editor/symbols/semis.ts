// Semiconductors: diode (variants), led, npn/pnp (darlington), nmos/pmos (enh, dep, 4pin, power, gan, sic), njf/pjf, igbt.
import type { Pen, Style } from './pen';
import { grad, type SymDef, type SymState } from './types';

const LED_RGB: Record<string, string> = {
  red: '239, 68, 68', green: '34, 197, 94', blue: '59, 130, 246', yellow: '250, 204, 21', white: '240, 240, 240',
  orange: '255, 136, 0', amber: '255, 170, 0', ir: '150, 40, 40', uv: '139, 92, 246',
};
export const ledRgb = (c?: string) => LED_RGB[String(c || 'red').toLowerCase()] || LED_RGB.red;

function triangle(pen: Pen, x0: number, x1: number, h = 8) { pen.begin(); pen.M(x0, -h); pen.L(x1, 0); pen.L(x0, h); pen.Z(); }

export const semis: Record<string, SymDef> = {
  diode: {
    body: 16, half: 10,
    /**
     * 指定二极管左右引线的主体侧起点。
     *
     * 背景：普通二极管的阴极竖线位于 x=8，引线从 8 向外绘制；变容管
     * 在 x=12 增加第二块电容板。若右引线仍从 8 开始，会穿过 8..12
     * 之间的电容间隙并与两块板相交。变容管改为从最外侧板 x=12 起线，
     * 使导线只与外板右缘相接，不进入电容图形内部；x=13 是极板 2 px
     * 描边的外缘，避免引线覆盖极板本身。
     *
     * @param s 当前符号状态；仅 variant === 'varactor' 使用 x=13 的右起点。
     * @returns [左引线终点 x, 右引线起点 x]，单位 px；普通变体为 [-8, 8]。
     * @throws 本函数不主动抛出异常。
     * @example
     * const ends = semis.diode.leadEnds!(canonicalState('diode', 'varactor')); // [-8, 13]
     */
    leadEnds: s => [-8, s.variant === 'varactor' ? 13 : 8],
    box: s => (s.variant === 'zener' || s.variant === 'tvs' || s.variant === 'tvs_bi' ? [s.variant === 'zener' ? -8 : -12, -12, 12, 12] : s.variant === 'schottky' || s.variant === 'varactor' ? [-8, -9, 14, 9] : [-8, -9, 9, 9]),
    /**
     * 绘制二极管三角形、阴极标记及各变体的附加符号。
     *
     * 背景：triangle 从 x=-8 到 x=8；zener、schottky、tvs 和 varactor
     * 在同一二极管基础上增加各自的阴极或电容标记。本函数不绘制外部
     * 引线，引线起点由 leadEnds 按变体提供。
     *
     * @param pen 画布或 SVG 画笔；主路径使用引脚 0→1 渐变和引脚 1 颜色。
     * @param s 当前符号状态，variant 决定稳压、肖特基、TVS 或变容结构。
     * @returns 无返回值；图形直接追加到 pen。
     * @throws 本函数不主动捕获画笔异常。
     * @example
     * semis.diode.draw(pen, canonicalState('diode', 'varactor'));
     */
    draw(pen, s) {
      const g = grad(0, 1, -8, 0, 8, 0);
      const v = s.variant || 'rectifier';
      if (v === 'tvs' || v === 'tvs_bi') {
        triangle(pen, -12, 0); pen.stroke(g);
        pen.begin(); pen.M(12, -8); pen.L(0, 0); pen.L(12, 8); pen.Z(); pen.stroke(g);
        pen.begin(); pen.M(-4, -11); pen.L(0, -8); pen.L(0, 8); pen.L(4, 11); pen.stroke(g);
        return;
      }
      triangle(pen, -8, 8); pen.stroke(g);
      pen.begin();
      if (v === 'zener') { pen.M(4, -11); pen.L(8, -8); pen.L(8, 8); pen.L(12, 11); }
      else if (v === 'schottky') { pen.M(12, -5); pen.L(12, -8); pen.L(8, -8); pen.L(8, 8); pen.L(4, 8); pen.L(4, 5); }
      else { pen.M(8, -8); pen.L(8, 8); }
      pen.stroke(1);
      if (v === 'varactor') { pen.begin(); pen.M(12, -8); pen.L(12, 8); pen.stroke(1); }
      if (v === 'signal') { pen.begin(); triangle(pen, -8, 8); pen.fill(grad(0, 1, -8, 0, 8, 0)); }
    },
  },
  led: {
    body: 16, half: 22,
    box: s => [-8, -22, s.variant === 'laser' ? 11.5 : 9.5, 22],
    draw(pen, s: SymState) {
      const i = s.live?.i ?? 0;
      // the eye sees light roughly as its square root: a dim LED (1 mA) still shows, full current (15 mA or more) is a solid
      // body with a strong halo; the halo is stacked discs, so it is brightest at the LED and fades outwards
      const lin = Math.max(0, Math.min(1, i / (s.rated ?? 0.015))), k = Math.sqrt(lin);
      if (lin > 0.003) {
        for (let j = 10; j >= 1; j--) { pen.begin(); pen.circle(0, 0, 9 + j * 2.2 * (0.5 + 0.5 * k)); pen.fill({ glow: 0.065 * k, color: s.p.color }); }
        triangle(pen, -8, 8);
        pen.fill({ glow: 0.45 + 0.55 * k, color: s.p.color });
        // a lit LED's die looks white-hot in the middle: a pale core that grows towards full current
        if (k > 0.5) { triangle(pen, -5.5, 2.5, 4); pen.fill({ glow: 0.6 * (k - 0.5) / 0.5, color: 'white' }); }
      }
      triangle(pen, -8, 8); pen.stroke(grad(0, 1, -8, 0, 8, 0));
      pen.begin(); pen.M(8, -8); pen.L(8, 8); pen.stroke(1);
      if (s.variant === 'laser') { pen.begin(); pen.M(11, -8); pen.L(11, 8); pen.stroke(1, 1.5); }
      pen.begin();
      for (const o of [0, 6]) {
        pen.M(-2 + o, -11); pen.L(4 + o, -17); pen.M(4 + o, -17); pen.L(0.5 + o, -16.5); pen.M(4 + o, -17); pen.L(3.5 + o, -13.5);
      }
      pen.stroke('body', 1.5);
    },
  },
};

/* ------------------------------------------------------------ BJT */
/**
 * 计算 BJT 发射极引线和箭头的共同几何参数。
 *
 * 普通 NPN/PNP 保留原有箭头位置。达林顿 NPN 的箭头移到发射极斜线末端：
 * 尖端与 (20,24) 折点重合，底边中心向基极方向退回 9 px。内部引线只画到
 * 底边中心，不再从实心箭头内部穿过并伸出尖端，避免视觉上出现“直线超出
 * 三角形”。引线端点就是箭头底边，因此两者之间不会留下空隙。
 *
 * @param pnp true 表示 PNP，箭头朝向基极；false 表示 NPN，箭头朝向发射极。
 * @param variant 当前三极管变体；仅 darlington + NPN 使用末端箭头。
 * @returns 箭头尖端、底边中心以及发射极斜线的内侧终点，均为局部坐标。
 */
function bjtEmitterGeometry(pnp: boolean, variant?: string) {
  const ex = 20, ey = 24, bx = -8, by = 8;
  const ux = ex - bx, uy = ey - by, length = Math.hypot(ux, uy);
  const dx = ux / length, dy = uy / length;
  const dir = pnp ? -1 : 1;
  const atOuterEnd = !pnp && variant === 'darlington';
  // 尖端 = 圆心参数 t 的位置再沿方向前进 5 px。令 t=(L-5)/L，尖端恰好落在外端折点。
  const t = atOuterEnd ? (length - 5) / length : pnp ? 0.3 : 0.8;
  const px = bx + ux * t, py = by + uy * t;
  const tip: [number, number] = [px + dir * dx * 5, py + dir * dy * 5];
  const base: [number, number] = [px - dir * dx * 4, py - dir * dy * 4];
  return {
    dx, dy, dir, tip, base, atOuterEnd,
    leadInnerEnd: atOuterEnd ? base : [bx, by] as [number, number],
  };
}

function bjt(pnp: boolean): SymDef {
  return {
    leads: s => {
      const emitter = bjtEmitterGeometry(pnp, s.variant);
      return [
        { pin: 0, pts: [s.pins[0], [20, -24], [-8, -8]] },
        { pin: 1, pts: [s.pins[1], [-10, 0]] },
        // 达林顿只保留引脚到末端折点的外部竖线；基极到箭头底边的内部斜线
        // 在 draw 中单独绘制，避免同一条斜线穿过实心箭头并伸出尖端。
        { pin: 2, pts: emitter.atOuterEnd
          ? [s.pins[2], [20, 24]]
          : [s.pins[2], [20, 24], emitter.leadInnerEnd] },
      ];
    },
    bbox: s => [s.variant === 'darlington' ? -17 : s.variant === 'prebias' ? -36 : -12, -26, 22, 26],
    draw(pen, s) {
      pen.begin(); pen.M(-10, -16); pen.L(-10, 16); pen.stroke(1, 2);
      if (s.variant === 'darlington') { pen.begin(); pen.M(-15, -12); pen.L(-15, 12); pen.stroke(1, 1.6); }
      if (s.variant === 'prebias') { pen.begin(); pen.rect(-34, -3.5, 14, 7); pen.stroke('body', 1.4); }
      const emitter = bjtEmitterGeometry(pnp, s.variant);
      const [tipx, tipy] = emitter.tip;
      const [bxx, byy] = emitter.base;
      const { dx, dy } = emitter;
      if (emitter.atOuterEnd) {
        // 从基极发射极起点画到箭头底边中心后停止；三角形内部不再有贯穿直线。
        pen.begin(); pen.M(-8, 8); pen.L(bxx, byy); pen.stroke(2, 2);
      }
      pen.begin(); pen.M(tipx, tipy); pen.L(bxx - dy * 4.5, byy + dx * 4.5); pen.L(bxx + dy * 4.5, byy - dx * 4.5); pen.Z(); pen.fill(2);
    },
  };
}
semis.npn = bjt(false);
semis.pnp = bjt(true);

/* ------------------------------------------------------------ MOSFET */
function mos(pch: boolean): SymDef {
  return {
    leads: s => {
      const l = [
        { pin: 0, pts: [s.pins[0], [20, -15], [-6, -15]] as [number, number][] },
        { pin: 1, pts: [s.pins[1], [-14, 0]] as [number, number][] },
        { pin: 2, pts: [s.pins[2], [20, 15], [-6, 15]] as [number, number][] },
      ];
      if (s.pins.length > 3) l.push({ pin: 3, pts: [s.pins[3], [-6, 0]] });
      return l;
    },
    bbox: s => [s.variant === 'gan' || s.variant === 'sic' ? -34 : -16, -22, s.variant === 'power' ? 42 : 22, 22],
    draw(pen, s) {
      const v = s.variant || 'enh';
      const four = s.pins.length > 3;
      pen.begin(); pen.M(-14, -14); pen.L(-14, 14); pen.stroke(1);
      pen.begin();
      if (v === 'dep' || v === 'gan') { pen.M(-6, -20); pen.L(-6, 20); }
      else { pen.M(-6, -20); pen.L(-6, -10); pen.M(-6, -5); pen.L(-6, 5); pen.M(-6, 10); pen.L(-6, 20); }
      pen.stroke(grad(0, 2, 0, -20, 0, 20));
      // body connection (3-pin: tied to source)
      const bodyStyle: Style = four ? 3 : 2;
      if (!four) { pen.begin(); pen.M(-6, 0); pen.L(20, 0); pen.L(20, 15); pen.stroke(2); }
      // arrow on the body line: N points in (towards channel), P points out
      pen.begin();
      if (!pch) { pen.M(-5, 0); pen.L(3, -4.5); pen.L(3, 4.5); }
      else { pen.M(5, 0); pen.L(-3, -4.5); pen.L(-3, 4.5); }
      pen.Z(); pen.fill(bodyStyle);
      if (v === 'power') {
        pen.begin(); pen.M(20, -15); pen.L(34, -15); pen.L(34, 15); pen.L(20, 15); pen.stroke(grad(0, 2, 0, -15, 0, 15), 2);
        pen.begin();
        if (!pch) { pen.M(28, 6); pen.L(40, 6); pen.L(34, -4); pen.Z(); }
        else { pen.M(28, -6); pen.L(40, -6); pen.L(34, 4); pen.Z(); }
        pen.stroke(grad(0, 2, 0, -15, 0, 15), 2);
        pen.begin(); pen.M(28, pch ? 4 : -4); pen.L(40, pch ? 4 : -4); pen.stroke(grad(0, 2, 0, -15, 0, 15), 2);
      }
      if (v === 'gan' || v === 'sic') pen.text(v === 'gan' ? 'GaN' : 'SiC', -26, 16, { size: 8, weight: 600, style: 'label' });
    },
  };
}
semis.nmos = mos(false);
semis.pmos = mos(true);

/* ------------------------------------------------------------ JFET, IGBT */
function jfet(pch: boolean): SymDef {
  return {
    leads: s => [
      { pin: 0, pts: [s.pins[0], [20, -14], [-6, -14]] },
      { pin: 1, pts: [s.pins[1], [-6, 0]] },
      { pin: 2, pts: [s.pins[2], [20, 14], [-6, 14]] },
    ],
    bbox: () => [-26, -22, 22, 22],
    draw(pen) {
      pen.begin(); pen.M(-6, -20); pen.L(-6, 20); pen.stroke(grad(0, 2, 0, -20, 0, 20), 3);
      pen.begin();
      if (!pch) { pen.M(-7, 0); pen.L(-15, -4.5); pen.L(-15, 4.5); }
      else { pen.M(-25, 0); pen.L(-17, -4.5); pen.L(-17, 4.5); }
      pen.Z(); pen.fill(1);
    },
  };
}
semis.njf = jfet(false);
semis.pjf = jfet(true);

semis.igbt = {
  leads: s => [
    { pin: 0, pts: [s.pins[0], [20, -24], [-6, -8]] },
    { pin: 1, pts: [s.pins[1], [-14, 0]] },
    { pin: 2, pts: [s.pins[2], [20, 24], [-6, 8]] },
  ],
  bbox: () => [-16, -26, 22, 26],
  draw(pen) {
    pen.begin(); pen.M(-14, -12); pen.L(-14, 12); pen.stroke(1);
    pen.begin(); pen.M(-6, -16); pen.L(-6, 16); pen.stroke(grad(0, 2, 0, -16, 0, 16), 3);
    const px = -6 + 26 * 0.8, py = 8 + 16 * 0.8, L = Math.hypot(26, 16), dx = 26 / L, dy = 16 / L;
    pen.begin(); pen.M(px + dx * 5, py + dy * 5); pen.L(px - dx * 4 - dy * 4.5, py - dy * 4 + dx * 4.5); pen.L(px - dx * 4 + dy * 4.5, py - dy * 4 - dx * 4.5); pen.Z(); pen.fill(2);
  },
};

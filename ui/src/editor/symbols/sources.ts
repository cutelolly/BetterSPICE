// Sources: vdc, vsin, vpulse, vpwl, idc, isin, battery, vcvs, vccs, ccvs, cccs, gnd.
import type { Pen } from './pen';
import { grad, G, type Lead, type SymDef, type SymState } from './types';
import { gndDomain } from '../../engine/types';
import { funcShape, shapePoints, type FuncShape } from '../../engine/funcgen';
import { squareShape } from '../../engine/sourcewave';

/** Waveform glyph: 1.5 periods of the part's actual waveform squeezed into x -10..10, y -6..6. */
function funcGlyph(pen: Pen, s: SymState, current: boolean, shape?: FuncShape) {
  const sh = shape ?? funcShape(s.p ?? {}, s.variant, current);
  const T = sh.kind === 'sin' ? 1 / sh.freq : sh.period;
  const pts = shapePoints(sh, 0, 1.5, 60);
  let lo = Infinity, hi = -Infinity;
  for (const [, v] of pts) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const span = hi - lo || 1;
  pen.begin();
  pts.forEach(([t, v], k) => { const x = -10 + (t / (1.5 * T)) * 20, y = 6 - ((v - lo) / span) * 12; k ? pen.L(x, y) : pen.M(x, y); });
  pen.stroke('body', 1.8);
}
const funcBody = (current: boolean): SymDef => ({
  body: 32, half: 17,
  box: current ? undefined : () => [-26, -17, 16, 17],
  draw(pen, s) {
    pen.begin(); pen.circle(0, 0, 16); pen.stroke('body', 2);
    if (current) {
      // current leaves the + pin: small arrow above, waveform below
      pen.upright(0, 0, () => {
        pen.begin(); pen.M(8, -8); pen.L(-6, -8); pen.stroke('body', 1.6);
        pen.begin(); pen.M(-8, -8); pen.L(-3, -11); pen.L(-3, -5); pen.Z(); pen.fill('body');
        pen.begin(); pen.M(0, 0); pen.stroke('body', 1);
      });
      pen.upright(0, 3, () => funcGlyph(pen, s, true));
    } else {
      pen.upright(0, 0, () => funcGlyph(pen, s, false));
      pen.begin(); pen.M(-25, -10); pen.L(-19, -10); pen.M(-22, -13); pen.L(-22, -7); pen.stroke(0, 1.6);
    }
  },
});

const circleBody = (glyph: (pen: Pen) => void, plusMark = true, upright = plusMark): SymDef => ({
  body: 32, half: 17,
  box: plusMark ? () => [-26, -17, 16, 17] : undefined,
  draw(pen) {
    pen.begin(); pen.circle(0, 0, 16); pen.stroke('body', 2);
    if (upright) pen.upright(0, 0, () => glyph(pen)); else glyph(pen);
    if (plusMark) { pen.begin(); pen.M(-25, -10); pen.L(-19, -10); pen.M(-22, -13); pen.L(-22, -7); pen.stroke(0, 1.6); }
  },
});

/**
 * 绘制直流电压源圆内的正、负极性标记。
 *
 * 背景：默认引脚沿本地 x 轴排列，器件在画布上可能旋转为垂直方向。
 * circleBody 对该 glyph 启用 upright 后，标记始终按屏幕坐标绘制：
 * 左侧为加号，右侧为横向减号。加号横笔限制在 x=-12..-4、竖笔位于
 * x=-8，负极横线限制在 x=5..12；两者都与半径 16 的圆周留出空隙，
 * 不会重叠、越出圆周，也不会通过圆周或引线与电气引脚直接相连。
 *
 * @param pen 画布或 SVG 画笔；加号使用引脚 0 颜色，减号使用引脚 1 颜色。
 * @returns 无返回值；两条极性标记以 2 px 线宽追加到画笔。
 * @throws 本函数不主动抛出异常；Pen 实现错误会向上传递。
 * @example
 * vdcGlyph(new SvgPen()); // 圆内左侧 +、右侧独立横向 −
 */
function vdcGlyph(pen: Pen) {
  // 圆心 (0,0)、半径 16；加号最外侧为 -12，计入双方线宽后仍与圆周保留约 2 px 净间隙。
  pen.begin(); pen.M(-8, -4); pen.L(-8, 4); pen.M(-12, 0); pen.L(-4, 0); pen.stroke(0, 2);
  pen.begin(); pen.M(5, 0); pen.L(12, 0); pen.stroke(1, 2);
}

/**
 * 绘制正弦电流源圆内的电流箭头和正弦波形。
 *
 * 背景：旧实现把箭头和小段正弦集中在右下区域，线条相互拥挤。现将箭头
 * 放在局部 y=-7、波形放在 y=7，避免重叠。两个标记都留在器件局部坐标
 * 系中并随整个符号旋转：箭头始终与引脚支路平行，波形也不会因 upright
 * 的锚点变换而在垂直支路中移出圆周。引脚顺序和电流正方向保持不变。
 *
 * @param pen 画布或 SVG 画笔；箭头使用正文色，正弦波使用正文色 1.8 px 线宽。
 * @returns 无返回值；箭头为填充三角形，正弦波为一个完整周期的折线路径。
 * @throws 本函数不主动抛出异常；24 段采样始终产生有限坐标。
 * @example
 * isinGlyph(new SvgPen()); // 圆内一侧为电流箭头，另一侧为正弦波
 */
function isinGlyph(pen: Pen) {
  pen.begin(); pen.M(9, -7); pen.L(-6, -7); pen.stroke('body', 2);
  pen.begin(); pen.M(-9, -7); pen.L(-2, -11); pen.L(-2, -3); pen.Z(); pen.fill('body');
  pen.begin();
  for (let k = 0; k <= 24; k++) {
    const x = -10 + k * 20 / 24;
    const y = 7 - 4 * Math.sin(k * Math.PI / 12);
    if (k) pen.L(x, y); else pen.M(x, y);
  }
  pen.stroke('body', 1.8);
}

export const sources: Record<string, SymDef> = {
  vdc: circleBody(vdcGlyph, false, true),
  vsin: circleBody(pen => {
    pen.begin();
    for (let k = 0; k <= 20; k++) { const x = -9 + k * 0.9, y = -6 * Math.sin((k / 20) * 2 * Math.PI); k ? pen.L(x, y) : pen.M(x, y); }
    pen.stroke('body', 2);
  }),
  vpulse: circleBody(pen => {
    pen.begin(); pen.M(-10, 5); pen.L(-5, 5); pen.L(-5, -5); pen.L(3, -5); pen.L(3, 5); pen.L(10, 5); pen.stroke('body', 2);
  }),
  vfunc: funcBody(false),
  vsquare: {
    body: 32, half: 17, box: () => [-26, -17, 16, 17],
    draw(pen, s) {
      pen.begin(); pen.circle(0, 0, 16); pen.stroke('body', 2);
      pen.upright(0, 0, () => funcGlyph(pen, s, false, squareShape(s.p)));
      pen.begin(); pen.M(-25, -10); pen.L(-19, -10); pen.M(-22, -13); pen.L(-22, -7); pen.stroke(0, 1.6);
    },
  },
  ifunc: funcBody(true),
  vpwl: circleBody(pen => {
    pen.begin(); pen.M(-10, 6); pen.L(-4, -5); pen.L(2, 1); pen.L(10, -6); pen.stroke('body', 2);
  }),
  idc: circleBody(pen => {
    // current leaves the + pin (pin 1, -x side): arrow points towards -x
    pen.begin(); pen.M(9, 0); pen.L(-8, 0); pen.stroke('body', 2);
    pen.begin(); pen.M(-10, 0); pen.L(-3, -5); pen.L(-3, 5); pen.Z(); pen.fill('body');
  }, false),
  isin: circleBody(isinGlyph, false, false),
  battery: {
    body: 16, half: 13,
    box: () => [-15, -15, 10, 13],
    /**
     * 指定电池左右引线与极板的实际连接位置。
     *
     * 背景：电池正极长板位于 x=-6，最右侧负极短板位于 x=8；旧渲染器
     * 固定以 ±8 为界，使左引线和长板之间留有 2 px 间隙。此处仅修正
     * 引线端点，不移动引脚或改变 s.len。
     *
     * @param s 当前符号状态；电池极板位置固定，不读取 variant。
     * @returns 左引线止于 -6，右引线始于 8，单位 px。
     * @throws 本函数不主动抛出异常。
     * @example
     * const ends = sources.battery.leadEnds!(canonicalState('battery')); // [-6, 8]
     */
    leadEnds: () => [-6, 8],
    dotSkip: () => [-6, 8],
    /**
     * 绘制多单元电池的交替长、短极板及正极标记。
     *
     * 背景：四块极板使用相同的 2 px 描边和实线样式，避免旧版短板
     * 4 px 造成的视觉粗细不一致；两块长板长度均为 24 px，两块短板均为
     * 12 px，正极长线在左、负极短线在右。默认旋转 90° 后，这些极板
     * 在屏幕上呈横向，其横向长度对应源码中的 y 方向。
     *
     * @param pen 画布或 SVG 画笔；左侧两组极板使用引脚 0 颜色，右侧两组使用引脚 1 颜色。
     * @returns 无返回值；极板和正极加号直接追加到画笔。
     * @throws 本函数不主动捕获画笔异常。
     * @example
     * sources.battery.draw(pen, canonicalState('battery'));
     */
    draw(pen) {
      // 四块极板与受控源主体统一为 2 px，避免同一符号内出现两种线宽。
      pen.begin(); pen.M(-6, -12); pen.L(-6, 12); pen.stroke(0, 2);
      pen.begin(); pen.M(-1, -6); pen.L(-1, 6); pen.stroke(0, 2);
      pen.begin(); pen.M(3, -12); pen.L(3, 12); pen.stroke(1, 2);
      pen.begin(); pen.M(8, -6); pen.L(8, 6); pen.stroke(1, 2);
      pen.begin(); pen.M(-14, -12); pen.L(-10, -12); pen.M(-12, -14); pen.L(-12, -10); pen.stroke(0, 1.5);
    },
  },
  // the main ground: three bars; an isolated ground (a domain name in p.net): an open triangle with its name under it
  gnd: {
    leads: s => [{ pin: 0, pts: [s.pins[0], [0, 12]] }],
    bbox: s => { const d = gndDomain(s.p); const w = Math.max(12, d.length * 3 + 4); return d ? [-w, 0, w, 37] : [-12, 0, 12, 24]; },
    draw(pen, s) {
      const d = gndDomain(s.p);
      if (!d) { pen.begin(); pen.M(-11, 12); pen.L(11, 12); pen.M(-6, 17); pen.L(6, 17); pen.M(-2, 22); pen.L(2, 22); pen.stroke(0); return; }
      pen.begin(); pen.M(-11, 12); pen.L(11, 12); pen.L(0, 24); pen.Z(); pen.stroke(0);
      pen.upright(0, 31, () => pen.text(d, 0, 31, { size: 9, weight: 600 }));
    },
  },
};

/** POLY sources with n controls (variant poly2 to poly4, engine devices/poly.rs): a box with the output pins above and below
 *  and the control pairs down the left edge, each pair labelled (1+ 1- 2+ 2- ...). Grid rows of the control pins: -n..-1, 1..n. */
export const polyN = (v?: string): number => { const m = /^poly(\d)$/.exec(v ?? ''); return m ? Math.min(4, Math.max(2, +m[1])) : 0; };
export const polyRows = (n: number): number[] => [...Array.from({ length: n }, (_, k) => k - n), ...Array.from({ length: n }, (_, k) => k + 1)];
const polySym = (sense: boolean, kind: string): SymDef => ({
  leads: s => {
    const n = polyN(s.variant), H = n * G + 10, ys = polyRows(n);
    const out: Lead[] = [{ pin: 0, pts: [s.pins[0], [0, -H]] }, { pin: 1, pts: [s.pins[1], [0, H]] }];
    ys.forEach((y, k) => out.push({ pin: 2 + k, pts: [s.pins[2 + k], [sense ? -26 : -16, y * G]] }));
    return out;
  },
  bbox: s => { const H = polyN(s.variant) * G + 10; return [-34, -H - 1, 17, H + 1]; },
  draw(pen, s) {
    const n = polyN(s.variant), H = n * G + 10, ys = polyRows(n);
    pen.begin(); pen.M(-16, -H); pen.L(16, -H); pen.L(16, H); pen.L(-16, H); pen.Z(); pen.stroke(grad(0, 1, 0, -H, 0, H), 2);
    pen.text('POLY', 0, -4, { size: 8, weight: 600 });
    pen.text(kind, 0, 8, { size: 8, weight: 600 });
    for (let k = 0; k < n; k++) {
      const y1 = ys[2 * k] * G, y2 = ys[2 * k + 1] * G;
      if (sense) {
        pen.begin(); pen.M(-26, y1); pen.L(-26, y2); pen.stroke(grad(2 + 2 * k, 3 + 2 * k, 0, y1, 0, y2), 2);
        pen.begin(); pen.M(-26, (y1 + y2) / 2 + 5); pen.L(-30, (y1 + y2) / 2 - 3); pen.L(-22, (y1 + y2) / 2 - 3); pen.Z(); pen.fill('body');
        pen.text(`s${k + 1}`, -12, (y1 + y2) / 2 + 3, { size: 8, weight: 600 });
      } else {
        pen.text(`${k + 1}+`, -8, y1 + 3, { size: 8, weight: 600 });
        pen.text(`${k + 1}−`, -8, y2 + 3, { size: 8, weight: 600 });
      }
    }
    pen.text('+', 8, -H + 10, { size: 9, weight: 600 });
    pen.text('−', 8, H - 4, { size: 9, weight: 600 });
  },
});

const controlled = (glyph: (pen: Pen) => void): SymDef => ({
  leads: s => [
    { pin: 0, pts: [s.pins[0], [0, -16]] }, { pin: 1, pts: [s.pins[1], [0, 16]] },
    { pin: 2, pts: [s.pins[2], [-26, -20]] }, { pin: 3, pts: [s.pins[3], [-26, 20]] },
  ],
  bbox: () => [-26, -17, 17, 26],
  draw(pen) {
    pen.begin(); pen.M(0, -16); pen.L(16, 0); pen.L(0, 16); pen.L(-16, 0); pen.Z(); pen.stroke(grad(0, 1, 0, -16, 0, 16), 2);
    glyph(pen);
    pen.text('+', -22, -11, { size: 10, weight: 600 });
    pen.text('−', -22, 11, { size: 10, weight: 600 });
  },
});
const vcvsD = controlled(pen => {
  pen.begin(); pen.M(-3, -7); pen.L(3, -7); pen.M(0, -10); pen.L(0, -4); pen.M(-3, 7); pen.L(3, 7); pen.stroke('body', 1.6);
});
/** Current-controlled: the sense port is a wire from s+ to s− (a 0 V ammeter branch) with an arrow for the sensed current. */
const sensed = (glyph: (pen: Pen) => void): SymDef => ({
  leads: s => [
    { pin: 0, pts: [s.pins[0], [0, -16]] }, { pin: 1, pts: [s.pins[1], [0, 16]] },
    { pin: 2, pts: [s.pins[2], [-26, -20]] }, { pin: 3, pts: [s.pins[3], [-26, 20]] },
  ],
  bbox: () => [-34, -20, 17, 26],
  draw(pen) {
    pen.begin(); pen.M(0, -16); pen.L(16, 0); pen.L(0, 16); pen.L(-16, 0); pen.Z(); pen.stroke(grad(0, 1, 0, -16, 0, 16), 2);
    glyph(pen);
    pen.begin(); pen.M(-26, -20); pen.L(-26, 20); pen.stroke(grad(2, 3, 0, -20, 0, 20), 2);
    pen.begin(); pen.M(-26, 7); pen.L(-30, -1); pen.L(-22, -1); pen.Z(); pen.fill('body');
    pen.text('I', -33, -8, { size: 9, weight: 600 });
  },
});
const ccvsD = sensed(pen => {
  pen.begin(); pen.M(-3, -7); pen.L(3, -7); pen.M(0, -10); pen.L(0, -4); pen.M(-3, 7); pen.L(3, 7); pen.stroke('body', 1.6);
});
const cccsD = sensed(pen => {
  pen.begin(); pen.M(0, -8); pen.L(0, 6); pen.stroke('body', 1.8);
  pen.begin(); pen.M(0, 9); pen.L(-4, 2); pen.L(4, 2); pen.Z(); pen.fill('body');
});
const vccsD = controlled(pen => {
  pen.begin(); pen.M(0, -8); pen.L(0, 6); pen.stroke('body', 1.8);
  pen.begin(); pen.M(0, 9); pen.L(-4, 2); pen.L(4, 2); pen.Z(); pen.fill('body');
});

/** The plain symbol, or the POLY box for variants poly2 to poly4. */
const pick = (plain: SymDef, poly: SymDef): SymDef => ({
  leads: s => (polyN(s.variant) ? poly : plain).leads!(s),
  bbox: s => (polyN(s.variant) ? poly : plain).bbox!(s),
  draw: (pen, s) => (polyN(s.variant) ? poly : plain).draw(pen, s),
});
sources.vcvs = pick(vcvsD, polySym(false, 'E'));
sources.vccs = pick(vccsD, polySym(false, 'G'));
sources.ccvs = pick(ccvsD, polySym(true, 'H'));
sources.cccs = pick(cccsD, polySym(true, 'F'));

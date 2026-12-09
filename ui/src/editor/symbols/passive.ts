// Passive symbols: res, cap, ind, pot, xfmr, switch, vswitch, fuse.
import type { Pen } from './pen';
import { grad, type SymDef, type SymState } from './types';

function zigzag(pen: Pen, x0: number, x1: number, amp = 6) {
  const n = 8, w = (x1 - x0) / n;
  pen.M(x0, 0);
  for (let k = 1; k < n; k++) pen.L(x0 + k * w, k % 2 ? -amp : amp);
  pen.L(x1, 0);
}

/** The mark of an open fuse / breaker / PPTC (s.pop, editor/fuseState.ts): the body outlined in the accent colour
 *  (dashed when only a Simulate run saw it blow) and a burst of sparks for the short flash after it went. The word
 *  (BLOWN / TRIPPED / OPEN) goes under the part's value, where it always reads upright. `hw` / `hh`: the body's half
 *  width and half height. */
export function popMark(pen: Pen, pop: NonNullable<SymState['pop']>, hw: number, hh: number) {
  if (pop.flash > 0) {
    const k = pop.flash;
    pen.begin(); pen.circle(0, 0, 4 + 10 * (1 - k)); pen.fill({ glow: 0.55 * k, color: 'orange' });
    pen.begin();
    for (let j = 0; j < 8; j++) {
      const a = (j * Math.PI) / 4 + Math.PI / 8, r0 = 4, r1 = 7 + 9 * k;
      pen.M(r0 * Math.cos(a), r0 * Math.sin(a)); pen.L(r1 * Math.cos(a), r1 * Math.sin(a));
    }
    pen.stroke('accent', 1.6);
  }
  pen.begin(); pen.rect(-hw, -hh, 2 * hw, 2 * hh); pen.stroke('accent', pop.open ? 1.6 : 1.2, pop.open ? undefined : [3, 2]);
}
export const passive: Record<string, SymDef> = {
  res: {
    body: 32, half: 10,
    draw(pen) { pen.begin(); zigzag(pen, -16, 16); pen.stroke(grad(0, 1, -16, 0, 16, 0)); },
  },
  cap: {
    body: 8, half: 13,
    /**
     * 指定不同电容变体的右引线起点。
     *
     * 背景：极性电容的负极板是从 (8,-12) 经 (2,0) 到 (8,12) 的弧线，
     * 中点在 x=5；若仍按普通电容的 x=4 起线，会与极板之间留下空隙。
     * 其余变体的右极板位于 x=4，不能统一移动，以免改变标准平板间距。
     *
     * @param s 当前符号状态；variant 可为 ideal、polarized、tantalum、polymer、supercap 或 trimmer。
     * @returns 二元组 [左引线主体侧终点 x, 右引线主体侧起点 x]，单位 px。
     * @throws 本函数不主动抛出异常；未知 variant 按普通平板电容处理。
     * @example
     * const ends = passive.cap.leadEnds!(canonicalState('cap', 'polarized')); // [-4, 5]
     */
    leadEnds: s => [-4, s.variant === 'polarized' || s.variant === 'tantalum' || s.variant === 'polymer' ? 5 : 4],
    dotSkip: () => [-4, 4],
    box: s => (s.variant === 'polarized' || s.variant === 'tantalum' || s.variant === 'supercap' || s.variant === 'polymer' ? [-13, -14, 8, 13] : s.variant === 'trimmer' ? [-12, -16, 14, 16] : [-4, -13, 4, 13]),
    /**
     * 绘制电容极板、极性加号和微调标记。
     *
     * 背景：左极板固定为 x=-4；polarized/tantalum/polymer 使用弧形负极板，
     * supercap 保留内部短竖线，trimmer 保留对角调整箭头。所有变体只绘制
     * 两块主极板及功能标记，不增加额外电气引脚或外部接线端。
     *
     * @param pen 画布或 SVG 画笔；极板使用引脚渐变色，功能标记使用正文色或引脚 0 色。
     * @param s 当前符号状态，variant 决定极板和标记样式。
     * @returns 无返回值；路径直接追加到 pen。
     * @throws 本函数不主动捕获画笔异常；无效 Pen 实现会导致其自身抛出异常。
     * @example
     * passive.cap.draw(pen, canonicalState('cap', 'tantalum'));
     */
    draw(pen, s) {
      const v = s.variant || 'ideal';
      pen.begin(); pen.M(-4, -12); pen.L(-4, 12); pen.stroke(0);
      if (v === 'polarized' || v === 'tantalum' || v === 'polymer') {
        // curved negative plate + plus mark on the positive side
        pen.begin(); pen.M(8, -12); pen.Q(2, 0, 8, 12); pen.stroke(1);
        pen.begin(); pen.M(-12, -10); pen.L(-7, -10); pen.M(-9.5, -12.5); pen.L(-9.5, -7.5); pen.stroke(0, 1.5);
      } else if (v === 'supercap') {
        pen.begin(); pen.M(4, -12); pen.L(4, 12); pen.stroke(1);
        pen.begin(); pen.M(-0.5, -8); pen.L(-0.5, 8); pen.stroke('body', 1.2);
        pen.begin(); pen.M(-12, -10); pen.L(-7, -10); pen.M(-9.5, -12.5); pen.L(-9.5, -7.5); pen.stroke(0, 1.5);
      } else {
        pen.begin(); pen.M(4, -12); pen.L(4, 12); pen.stroke(1);
      }
      if (v === 'trimmer') {
        // 短斜线与长斜线垂直，长斜线端头正好落在短斜线中点（短线下端略伸出选择框，box 随之扩到 x=14）。
        const x0 = -10, y0 = 12, x1 = 10, y1 = -12;
        const len = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / len, uy = (y1 - y0) / len;
        const half = 4, nx = -uy, ny = ux;
        pen.begin(); pen.M(x0, y0); pen.L(x1, y1); pen.stroke('body', 1.5);
        pen.begin(); pen.M(x1 + nx * half, y1 + ny * half); pen.L(x1 - nx * half, y1 - ny * half); pen.stroke('body', 1.5);
      }
    },
  },
  ind: {
    body: 36, half: 6,
    box: s => (s.variant === 'adjustable' ? [-18, -14, 18, 10] : s.variant === 'power' ? [-18, -10, 18, 6] : [-18, -6, 18, 6]),
    draw(pen, s) {
      pen.begin(); pen.M(-18, 0);
      for (let k = 0; k < 4; k++) pen.A(-13.5 + k * 9, 0, 4.5, Math.PI, 0, false);
      pen.stroke(grad(0, 1, -18, 0, 18, 0));
      if (s.variant === 'power') { pen.begin(); pen.M(-16, -8); pen.L(16, -8); pen.stroke('body', 1.5); }
      if (s.variant === 'adjustable') {
        // 实心三角箭头与光敏器件相同；斜线止于三角底边，不穿过尖端。
        const x0 = -12, y0 = 8, x1 = 12, y1 = -12;
        const len = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / len, uy = (y1 - y0) / len;
        const head = 8, half = 4.5, nx = -uy, ny = ux;
        const bx = x1 - ux * head, by = y1 - uy * head;
        pen.begin(); pen.M(x0, y0); pen.L(bx, by); pen.stroke('body', 1.5);
        pen.begin(); pen.M(x1, y1); pen.L(bx + nx * half, by + ny * half); pen.L(bx - nx * half, by - ny * half); pen.Z(); pen.fill('body');
      }
    },
  },
  wireseg: {
    // a thick conductor with an insulation sleeve: a real length of wire (R and L), not an ideal connection
    body: 32, half: 6,
    draw(pen) {
      pen.begin(); pen.rect(-14, -4.5, 28, 9); pen.stroke('body', 1.4);
      pen.begin(); pen.M(-16, 0); pen.L(16, 0); pen.stroke(grad(0, 1, -16, 0, 16, 0), 2);
      pen.begin(); pen.M(-4, 6); pen.L(4, -6); pen.stroke('body', 1.2);
    },
  },
  fuse: {
    body: 30, half: 7,
    // open (blown / tripped): no current runs through it
    dotSkip: s => (s.pop?.open ? 'all' : null),
    draw(pen, s) {
      pen.begin(); pen.rect(-15, -6, 30, 12); pen.stroke('body', 2);
      if (!s.pop) { pen.begin(); pen.M(-15, 0); pen.L(15, 0); pen.stroke(grad(0, 1, -15, 0, 15, 0), 2); return; }
      // the element broken in the middle, its ends curled back (a melted link), each end in its pin's colour
      pen.begin(); pen.M(-15, 0); pen.L(-5, 0); pen.L(-3, -3); pen.stroke(0, 2);
      pen.begin(); pen.M(15, 0); pen.L(5, 0); pen.L(3, 3); pen.stroke(1, 2);
      popMark(pen, s.pop, 15, 6);
    },
  },
  switch: {
    body: 40, half: 12,
    dotSkip: s => (s.p.closed ? null : 'all'),
    draw(pen, s) {
      const ang = s.p.closed ? 0 : -0.45;
      pen.begin(); pen.M(-20, 0); pen.L(-20 + Math.cos(ang) * 40, Math.sin(ang) * 40); pen.stroke(0);
      pen.begin(); pen.circle(-20, 0, 2.6); pen.circle(20, 0, 2.6); pen.fill('body');
    },
  },
  pot: {
    leads: s => [{ pin: 0, pts: [s.pins[0], [-16, 0]] }, { pin: 1, pts: [s.pins[1], [16, 0]] }, { pin: 2, pts: [s.pins[2], [0, -12]] }],
    bbox: () => [-18, -14, 18, 8],
    draw(pen, s) {
      pen.begin(); zigzag(pen, -16, 16); pen.stroke(grad(0, 1, -16, 0, 16, 0));
      if (s.variant === 'trimmer') { pen.begin(); pen.M(-5, -9); pen.L(5, -9); pen.stroke(2, 2); }
      else {
        // the wiper sits where the position puts it on the track (A = left end, B = right end)
        const wx = -14 + 28 * Math.min(1, Math.max(0, Number(s.p?.pos ?? 0.5)));
        pen.begin(); pen.M(0, -12); pen.L(wx, -12); pen.stroke(2);
        pen.begin(); pen.M(wx - 4, -12); pen.L(wx, -6); pen.L(wx + 4, -12); pen.Z(); pen.fill(2);
      }
      if (s.variant === 'rheostat') { pen.begin(); pen.M(0, -12); pen.L(16, -12); pen.L(16, 0); pen.stroke('body', 1.2, [3, 2]); }
    },
  },
  xfmr: {
    leads: s => [
      { pin: 0, pts: [s.pins[0], [-12, -40], [-12, -30]] }, { pin: 1, pts: [s.pins[1], [-12, 40], [-12, 30]] },
      { pin: 2, pts: [s.pins[2], [12, -40], [12, -30]] }, { pin: 3, pts: [s.pins[3], [12, 40], [12, 30]] },
    ],
    bbox: () => [-22, -32, 22, 32],
    /**
     * 绘制变压器符号：两组各 4 段半圆绕组、两条磁芯线和两个同名端圆点。
     *
     * 背景：绕组半圆弧的绕行方向决定弧的凸起朝向。左右两组绕组现在对称地
     * 朝向中央铁芯：左绕组向右凸，右绕组向左凸。旋转、镜像和缩放仍由统一的
     * 符号变换处理。只改绘制几何，不动引脚、绕组数据、磁芯与极性点位置；
     * 参数来自 s.pins 与固定 4 段布局，颜色沿用引脚渐变。
     *
     * @param pen 画布或 SVG 画笔；绕组使用两端引脚的渐变色，磁芯与圆点使用正文色。
     * @returns 无返回值；图形直接写入 pen，不修改符号数据或仿真参数。
     * @throws 本函数不主动抛异常；缺少引脚时由 drawSymbol 的 leads 逻辑处理。
     * @example
     * drawSymbol(pen, symbolDef('xfmr'), canonicalState('xfmr'));
     */
    draw(pen) {
      pen.begin(); pen.M(-12, -30);
      for (let k = 0; k < 4; k++) pen.A(-12, -22.5 + k * 15, 7.5, -Math.PI / 2, Math.PI / 2, false);
      pen.stroke(grad(0, 1, 0, -30, 0, 30));
      pen.begin(); pen.M(12, -30);
      // 右绕组与左绕组对称，圆弧向中央铁芯（左侧）凸出。
      for (let k = 0; k < 4; k++) pen.A(12, -22.5 + k * 15, 7.5, -Math.PI / 2, Math.PI / 2, true);
      pen.stroke(grad(2, 3, 0, -30, 0, 30));
      pen.begin(); pen.M(-2.5, -32); pen.L(-2.5, 32); pen.M(2.5, -32); pen.L(2.5, 32); pen.stroke('body', 1.5);
      pen.begin(); pen.circle(-22, -30, 2.2); pen.circle(22, -30, 2.2); pen.fill('body');
    },
  },
  vswitch: {
    leads: s => [
      { pin: 0, pts: [s.pins[0], [-20, 0]] }, { pin: 1, pts: [s.pins[1], [20, 0]] },
      { pin: 2, pts: [s.pins[2], [-20, 32]] }, { pin: 3, pts: [s.pins[3], [20, 32]] },
    ],
    bbox: () => [-26, -20, 26, 32],
    draw(pen, s: SymState) {
      const on = s.live?.pinI ? Math.abs(s.live.pinI[0]) > 1e-6 : false;
      const ang = on ? 0 : -0.45;
      pen.begin(); pen.M(-20, 0); pen.L(-20 + Math.cos(ang) * 40, Math.sin(ang) * 40); pen.stroke(0);
      pen.begin(); pen.circle(-20, 0, 2.6); pen.circle(20, 0, 2.6); pen.fill('body');
      pen.begin(); pen.rect(-24, 22, 48, 10); pen.stroke('body', 1.5);
      pen.begin(); pen.M(0, 22); pen.L(0, -6); pen.stroke('body', 1.5, [3, 3]);
      pen.text('+', -14, 27, { size: 9, weight: 600 });
      pen.text('−', 14, 27, { size: 9, weight: 600 });
    },
  },
};

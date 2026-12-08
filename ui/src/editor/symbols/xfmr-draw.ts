// Symbol of xfmr_wdg: coils down the left and right edge with a lead at every tap, the core between them (broken by the
// air gap when there is one), a dot at the dotted end of every winding and the turns of every section beside its coil.
// Everything is generated from the winding definition (editor/xfmr.ts), so the drawing and the pins always agree.
import type { Pt } from '../../engine/types';
import { grad, G, type SymDef, type SymState } from './types';
import { layoutOf, windingsOf, type Terminal } from '../xfmr';

const XC = 24; // coil centre line from the middle, px
const XT = 42; // turns label

function geom(s: SymState) {
  const ws = windingsOf(s.p);
  const lay = layoutOf(ws);
  const byName = new Map(lay.map(t => [t.name, t]));
  const tops = lay.map(t => t.y * G);
  const y0 = Math.min(...tops, 0) - 12, y1 = Math.max(...tops, 0) + 12;
  return { ws, lay, byName, y0, y1 };
}

/**
 * 判断当前状态是否应绘制为带抽头电感而非多绕组变压器。
 *
 * 背景：xfmr_wdg 同时承载变压器和抽头电感模板；只有 variant === 'tapped'
 * 的单绕组模板使用电感符号。其他用户自行编辑的多绕组器件仍保留变压器
 * 双铁芯，避免仅凭“存在中间端子”就误删变压器铁芯。
 *
 * @param s 当前符号状态；variant 来自放置时选择的模板。
 * @returns true 表示 tapped 单绕组；其余情况返回 false。
 * @throws 本函数不主动抛出异常；windingsOf 的容错由 geom 调用链处理。
 * @example
 * isTapped(canonicalState('xfmr_wdg', 'tapped')); // true
 */
function isTapped(s: SymState): boolean {
  return s.variant === 'tapped';
}

export const xfmrWdg: SymDef = {
  /**
   * 生成每个绕组端子到其线圈对应高度的引线。
   *
   * 背景：普通变压器端子直接水平进入左右线圈；tapped 的 A/T/B 均在
   * 左侧，其中 T 是匝间抽头，同样水平接到线圈上的实际节点。引脚坐标
   * 仍由 windings/layoutOf 决定，本函数不增删端子。
   *
   * @param s 当前符号状态；s.pins 与 layoutOf(s.p.windings) 顺序一致。
   * @returns 按引脚编号排列的引线路径数组，终点为线圈中心线 x=±XC。
   * @throws 绕组定义损坏时 geom 可能使用默认绕组，正常目录和已保存文档均有有效 pins。
   * @example
   * const leads = xfmrWdg.leads!(canonicalState('xfmr_wdg', 'tapped'));
   */
  leads: s => {
    const { lay } = geom(s);
    return lay.map((t: Terminal, k) => ({ pin: k, pts: [s.pins[k] ?? [t.x * G, t.y * G], [(t.side === 'l' ? -1 : 1) * XC, t.y * G] as Pt] }));
  },
  leadWidth: 2,
  bbox: s => { const g = geom(s); return [-50, g.y0, 50, g.y1]; },
  /**
   * 按绕组定义绘制线圈、可选铁芯、同名端、匝数及抽头连接点。
   *
   * 背景：普通变压器在中央绘制两条磁芯线；tapped 是单绕组电感，不画
   * 变压器铁芯，避免与共模扼流圈或变压器混淆。每个中间端子都位于
   * 相邻两段圆弧的交界，因此为其添加实心圆点，明确这是真实抽头节点。
   * 线圈弧度、端子高度、同名端和匝数仍由原始 windings 数据生成。
   *
   * @param pen 画布或 SVG 画笔；线圈使用端子引脚渐变色，铁芯和圆点使用正文色。
   * @param s 当前符号状态；p.windings 定义匝数、端子、方向和侧边，p.lg 决定气隙。
   * @returns 无返回值；图形直接写入 pen，不修改绕组数据或仿真参数。
   * @throws 若 winding 的端子名无法在布局中匹配，当前实现会跳过该绕组，与既有容错行为一致。
   * @example
   * xfmrWdg.draw(pen, canonicalState('xfmr_wdg', 'tapped'));
   */
  draw(pen, s) {
    const { ws, lay, byName, y0, y1 } = geom(s);
    const idx = new Map(lay.map((t, k) => [t.name, k]));
    const gapped = Number(s.p?.lg) > 0, ym = (y0 + y1) / 2;
    const tapped = isTapped(s);
    // core: two lines, broken in the middle by the gap; a tapped inductor has no transformer core
    if (!tapped) {
      pen.begin();
      for (const x of [-3, 3]) {
        if (gapped) { pen.M(x, y0); pen.L(x, ym - 4); pen.M(x, ym + 4); pen.L(x, y1); } else { pen.M(x, y0); pen.L(x, y1); }
      }
      pen.stroke('body', 1.5);
    }
    ws.forEach((w, j) => {
      const ts = w.pins.map(n => byName.get(n)!);
      if (ts.some(t => !t)) return;
      const left = ts[0].side === 'l', xc = (left ? -1 : 1) * XC;
      const first = idx.get(w.pins[0])!, last = idx.get(w.pins[w.pins.length - 1])!;
      const ya = ts[0].y * G, yb = ts[ts.length - 1].y * G;
      pen.begin();
      pen.M(xc, ya);
      for (let k = 0; k < w.turns.length; k++) {
        const a = ts[k].y * G, b = ts[k + 1].y * G, n = Math.max(1, Math.round(Math.abs(b - a) / 20)), r = Math.abs(b - a) / n / 2;
        // A(-π/2→π/2)：ccw=true 中点 x=-1（向左凸），ccw=false 中点 x=+1（向右凸）。
        // 左右绕组均向中央铁芯凸出：左绕组向右，右绕组向左；抽头电感同样朝向符号中线。
        for (let q = 0; q < n; q++) pen.A(xc, a + (q + 0.5) * (b - a) / n, r, -Math.PI / 2, Math.PI / 2, !left);
      }
      pen.stroke(grad(first, last, 0, Math.min(ya, yb), 0, Math.max(ya, yb)), 2);
      // Every intermediate terminal is a real tap where its lead meets the section boundary.
      for (let k = 1; k < ts.length - 1; k++) {
        pen.begin(); pen.circle(xc, ts[k].y * G, 2.4); pen.fill(first);
      }
      // dots: the dotted end of the winding, and the dotted end of every section wound the other way round
      pen.begin();
      const dot = (y: number, up: boolean) => pen.circle(xc + (left ? -9 : 9), y + (up ? 6 : -6), 2.2);
      const flip = !!w.flip;
      const dotY = flip ? yb : ya;
      dot(dotY, !flip);
      w.turns.forEach((_, k) => {
        if (!w.rev?.[k]) return;
        const a = ts[k].y * G, b = ts[k + 1].y * G;
        // this section's dot is at the end the winding's dot is not
        if (flip) dot(a, true); else dot(b, false);
      });
      pen.fill('body');
      // turns beside each section
      w.turns.forEach((t, k) => {
        const ym = (ts[k].y + ts[k + 1].y) * G / 2;
        pen.text(String(Number.isInteger(t) ? t : Math.round(t * 100) / 100), (left ? -1 : 1) * XT, ym, { size: 9, weight: 600, style: 'value' });
      });
      void j;
    });
  },
};

// Logic gates: not, and, or, nand, nor, xor (dff, counter4 and pwmgen use the generic IC box).
import type { Pen } from './pen';
import type { SymDef, SymState } from './types';

function andShape(pen: Pen) { pen.begin(); pen.M(-24, -26); pen.L(0, -26); pen.A(0, 0, 26, -Math.PI / 2, Math.PI / 2, false); pen.L(-24, 26); pen.Z(); }
function orShape(pen: Pen) { pen.begin(); pen.M(-28, -26); pen.L(-10, -26); pen.Q(16, -24, 30, 0); pen.Q(16, 24, -10, 26); pen.L(-28, 26); pen.Q(-14, 0, -28, -26); pen.Z(); }

/**
 * 计算 OR/NOR/XOR 门背弧在指定高度上的横坐标。
 *
 * 背景：orShape() 的背弧从 (-28,-26) 经控制点 (-14,0) 到 (-28,26)。
 * 控制点纵坐标等于两端点平均值，因此 y(t)=-26+52t 是线性的，而
 * x(t)=-28+28t(1-t)。XOR 调用方还需减去 7 px，使引线止于附加外弧。
 * 本函数只计算普通 OR/NOR 背弧，不改变门体形状或引脚坐标。
 *
 * @param y 本地纵坐标（px），正常输入为 -20 或 20；超出 [-26,26] 时按端点参数截断。
 * @returns 该 y 对应的普通背弧 x 坐标（px）；y=±20 时约为 -25.14，y=±26 时为 -28。
 * @throws 本函数不主动抛出异常；非有限 y 会得到 NaN，正常渲染不会传入该值。
 * @example
 * const x = orInputX(-20); // OR 上方输入引线在门背弧上的终点
 */
function orInputX(y: number): number {
  const t = Math.max(0, Math.min(1, (y + 26) / 52));
  return -28 + 28 * t * (1 - t);
}

/**
 * 创建二输入 AND/OR/XOR 及其反相输出门的绘制定义。
 *
 * 背景：统一门体、输入引线、输出引线和反相圆圈的 2 px 线宽；反相圆圈
 * 半径固定为 4，圆心位于门体右端 +4，因此圆圈左右缘分别为 right 和 right+8。
 * 引脚仍由 pins.ts 固定在 ±60 px，不改变编号、名称或电气连接。
 *
 * @param kind 门类型：and、or、xor、nand、nor；是否反相由名称决定。
 * @returns SymDef，包含输入/输出引线、主体包围盒及绘制函数。
 * @throws 本函数不主动抛出异常；未知 kind 会按 AND、非反相门处理，调用方只传目录中的合法类型。
 * @example
 * const nand = gate('nand');
 * drawSymbol(pen, nand, canonicalState('nand'));
 */
function gate(kind: string): SymDef {
  const bubble = kind === 'nand' || kind === 'nor';
  const isOr = kind === 'or' || kind === 'nor' || kind === 'xor';
  const right = isOr ? 30 : 26;
  const outEnd = bubble ? right + 8 : right;
  const xorOffset = kind === 'xor' ? 7 : 0;
  return {
    /**
     * 生成两个输入引脚和一个输出引脚到门体的引线路径。
     *
     * @param s 当前符号状态；s.pins 顺序为 in1、in2、out，坐标单位为 px。
     * @returns 三条带引脚编号的折线路径；输入终点位于门体边界，输出终点位于气泡外缘或门尖。
     * @throws 引脚缺失时读取 s.pins[k] 可能返回 undefined，正常目录器件始终提供三个引脚。
     * @example
     * const leads = gate('nor').leads!(canonicalState('nor'));
     */
    leads: (s: SymState) => [
      { pin: 0, pts: [s.pins[0], [isOr ? orInputX(-20) - xorOffset : -24, -20]] },
      { pin: 1, pts: [s.pins[1], [isOr ? orInputX(20) - xorOffset : -24, 20]] },
      { pin: 2, pts: [s.pins[2], [outEnd, 0]] },
    ],
    leadWidth: 2,
    bbox: () => [kind === 'xor' ? -36 : -28, -27, outEnd, 27],
    /**
     * 绘制门体、XOR 附加背弧和可选反相圆圈。
     *
     * @param pen 当前画布或 SVG 画笔。
     * @returns 无返回值；所有图形以 2 px 线宽追加到画笔。
     * @throws 本函数不主动抛出异常；画笔实现异常会向上传递。
     * @example
     * gate('xor').draw(pen, canonicalState('xor'));
     */
    draw(pen) {
      if (isOr) orShape(pen); else andShape(pen);
      pen.stroke('body', 2);
      if (kind === 'xor') { pen.begin(); pen.M(-35, -26); pen.Q(-21, 0, -35, 26); pen.stroke('body', 2); }
      if (bubble) { pen.begin(); pen.circle(right + 4, 0, 4); pen.stroke('body', 2); }
    },
  };
}

export const digital: Record<string, SymDef> = {
  not: {
    /**
     * 生成反相器输入、输出引线。
     *
     * 背景：三角形顶点在 x=14，反相气泡圆心为 x=22、半径 4，右缘为 x=26；
     * 输出引线终止于 26，三角尖端与气泡左缘之间的短连线由 draw() 绘制。
     *
     * @param s 当前符号状态，s.pins[0] 为输入、s.pins[1] 为输出，单位 px。
     * @returns 两条分别属于引脚 0、1 的水平引线路径。
     * @throws 引脚数据缺失时可能读取 undefined；正常器件始终具有两个引脚。
     * @example
     * const leads = digital.not.leads!(canonicalState('not'));
     */
    leads: s => [{ pin: 0, pts: [s.pins[0], [-22, 0]] }, { pin: 1, pts: [s.pins[1], [26, 0]] }],
    leadWidth: 2,
    bbox: () => [-22, -17, 26, 17],
    /**
     * 绘制反相器三角形、尖端到气泡的连接线及输出反相圆圈。
     *
     * @param pen 画布或 SVG 画笔。
     * @returns 无返回值；门体、连接线和气泡均使用统一的 2 px 线宽。
     * @throws 不主动捕获画笔异常；传入无效画笔实现时异常向上传递。
     * @example
     * digital.not.draw(new SvgPen(), canonicalState('not'));
     */
    draw(pen) {
      pen.begin(); pen.M(-22, -16); pen.L(14, 0); pen.L(-22, 16); pen.Z(); pen.stroke('body', 2);
      // 顶点到圆心保留 8 px，给锐角斜接外缘留出空间；水平线只连接到圆圈左缘。
      pen.begin(); pen.M(14, 0); pen.L(18, 0); pen.stroke('body', 2);
      pen.begin(); pen.circle(22, 0, 4); pen.stroke('body', 2);
    },
  },
  and: gate('and'), or: gate('or'), nand: gate('nand'), nor: gate('nor'), xor: gate('xor'),
};

import type { Pen } from './pen';

/**
 * 绘制一组两条平行的光箭头。
 *
 * LED、光电二极管、光敏三极管、光耦和光敏电阻共用同一套实心三角头部几何。
 * 坐标是元件局部坐标：y 向下，因此 ang=-1.1 时箭头指向右上，反方向的入射
 * 箭头尖端位于基准点附近。
 *
 * @param x 基准箭头尖端（out=false）或箭杆起点（out=true）的 X 坐标。
 * @param y 对应的 Y 坐标。
 * @param out false 表示射向器件，true 表示从器件向外发射。
 * @param ang 箭头方向角（弧度），默认 -2.3；光敏二极管使用 -1.1。
 * @param spacing 单支箭头相对基准线的偏移量，两支总间距为 2*spacing。
 * @param headLen 三角箭头沿方向的长度，同时决定头部底边位置。
 * @param trimShaft true 时箭杆止于头部底边，false 时画到箭头尖端。
 * @param length 箭杆起点到尖端的总长度；LED 使用较短尺寸以保留原占位。
 */
export function lightArrows(
  pen: Pen, x: number, y: number, out = false, ang = -2.3,
  spacing = 5, headLen = 5, trimShaft = false, length = 14,
): void {
  for (const o of [-spacing, spacing]) {
    const ox = x + o * Math.cos(ang + Math.PI / 2), oy = y + o * Math.sin(ang + Math.PI / 2);
    const fx = ox + length * Math.cos(ang), fy = oy + length * Math.sin(ang);
    const [hx, hy, tx, ty] = out ? [fx, fy, ox, oy] : [ox, oy, fx, fy];
    const a = Math.atan2(hy - ty, hx - tx);
    // 箭杆只画到三角头部底边，避免直线穿过三角形并从尖端露出。
    const sx = hx - headLen * Math.cos(a), sy = hy - headLen * Math.sin(a);
    pen.begin();
    pen.M(tx, ty);
    pen.L(...(trimShaft ? [sx, sy] as const : [hx, hy] as const));
    pen.stroke('body', 1.4);
    pen.begin();
    pen.M(hx, hy);
    pen.L(hx - headLen * Math.cos(a - 0.5), hy - headLen * Math.sin(a - 0.5));
    pen.L(hx - headLen * Math.cos(a + 0.5), hy - headLen * Math.sin(a + 0.5));
    pen.Z();
    pen.fill('body');
  }
}

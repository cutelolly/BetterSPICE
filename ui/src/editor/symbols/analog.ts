// Analog ICs drawn as classic symbols: opamp (3pin, 5pin, 8pin, sd), comparator, vref (series, shunt).
import type { Pen } from './pen';
import { type Lead, type SymDef, type SymState } from './types';

function triangleBody(pen: Pen) {
  pen.begin(); pen.M(-40, -40); pen.L(40, 0); pen.L(-40, 40); pen.Z(); pen.stroke('body', 2);
  pen.begin(); pen.M(-34, -20); pen.L(-26, -20); pen.M(-34, 20); pen.L(-26, 20); pen.M(-30, 16); pen.L(-30, 24); pen.stroke('body', 1.8);
}

function opLeads(s: SymState): Lead[] {
  const l: Lead[] = [
    { pin: 0, pts: [s.pins[0], [-40, 20]] }, { pin: 1, pts: [s.pins[1], [-40, -20]] }, { pin: 2, pts: [s.pins[2], [40, 0]] },
  ];
  if (s.pins.length >= 5) { l.push({ pin: 3, pts: [s.pins[3], [0, -20]] }, { pin: 4, pts: [s.pins[4], [0, 20]] }); }
  if (s.pins.length === 7) { l.push({ pin: 5, pts: [s.pins[5], [-20, 30]] }, { pin: 6, pts: [s.pins[6], [20, 10]] }); }
  if (s.pins.length === 6) l.push({ pin: 5, pts: [s.pins[5], [20, 16]] });
  return l;
}

export const analog: Record<string, SymDef> = {
  opamp: {
    leads: opLeads,
    bbox: () => [-40, -40, 41, 40],
    draw(pen, s) {
      triangleBody(pen);
      if (s.pins.length === 6) { pen.begin(); pen.circle(20, 13, 3); pen.stroke(5, 1.6); }
      if (s.pins.length === 7) { pen.text('N1', -20, 24, { size: 7 }); pen.text('N2', 14, 14, { size: 7 }); }
      if (s.pins.length === 6) pen.text('EN', 9, 7, { size: 7 });
    },
  },
  comparator: {
    leads: opLeads,
    bbox: () => [-40, -40, 41, 40],
    draw(pen) {
      triangleBody(pen);
      pen.begin(); pen.M(-14, 6); pen.L(-6, 6); pen.L(-6, -6); pen.L(4, -6); pen.stroke('body', 1.6);
    },
  },
  vref: {
    leads: s => s.variant === 'shunt'
      // REF 侧线保持水平，端头落在三角形左斜边（y=0 处的交点），不折进体内。
      ? [{ pin: 0, pts: [s.pins[0], [0, -7]] }, { pin: 1, pts: [s.pins[1], [0, 4]] }, { pin: 2, pts: [s.pins[2], [-4.5, 0]] }]
      : [{ pin: 0, pts: [s.pins[0], [0, -16]] }, { pin: 1, pts: [s.pins[1], [0, 16]] }],
    bbox: s => (s.variant === 'shunt' ? [-14, -14, 14, 14] : [-18, -16, 18, 16]),
    draw(pen, s) {
      if (s.variant === 'shunt') {
        // 照参考图绘制：细矩形框、尖朝上的实心三角形、左低右高的三段阴极折线。
        pen.begin(); pen.rect(-11, -12, 22, 24); pen.stroke('body', 2);
        pen.begin(); pen.M(-7, 4); pen.L(7, 4); pen.L(0, -7); pen.Z(); pen.fill('body');
        pen.begin(); pen.M(-7, -4); pen.L(-4, -7); pen.L(6, -7); pen.L(8, -11); pen.stroke('body', 2);
        return;
      }
      pen.begin(); pen.rect(-18, -16, 36, 32); pen.stroke('body', 2);
      pen.text('REF', 0, 0, { size: 10, weight: 700, style: 'value' });
    },
  },
};

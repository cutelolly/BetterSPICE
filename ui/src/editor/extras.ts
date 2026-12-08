// Non-part document elements: power flags, global labels, sheet ports, hierarchical sheets and graphics
// (text / line / rect / circle / arc / polyline, fractional coordinates allowed). Layout, drawing and hit tests.
import type { BscDoc, BscGraphic, BscPower, BscSheet, Pt } from '../engine/types';
import { pkey, sheetPinAt } from '../engine/types';
import { powerFlagVoltage, formatFlagVoltage, parseVoltageText } from '../engine/powerSource';
import { powerId, globalId, portId, graphicId, sheetId, busId, busEntryId, PIN_NAME_DRAWN, turnsOf } from './docops';
import { xform } from './symbols/catalog';
import { tr } from '@/i18n/tr';

const G = 20;
type Rect = [number, number, number, number];
export type Measure = (text: string, weight: number, size: number) => number;

export interface ExtraItem {
  id: string;
  kind: 'power' | 'global' | 'port' | 'sheet' | 'graphic' | 'bus' | 'entry';
  /** hit / obstacle box in world px */
  box: Rect;
  /** true when the box should keep part labels away (text, flags, sheets); lines are soft */
  hard: boolean;
  /** connection point (grid) for voltage colouring */
  at?: Pt;
  textW?: number;
  /** flags: drawn to the left of their point */
  left?: boolean;
}

export const DEFAULT_TEXT = 0.6; // grid units

/** Which way a flag at `at` should point: away from the wires / parts it connects to ('r' = flag extends right). */
export function flagSide(doc: BscDoc, at: Pt): 'l' | 'r' {
  let score = 0;
  for (const w of doc.wires) {
    if (w[0] === at[0] && w[1] === at[1]) score += Math.sign(w[2] - at[0]);
    else if (w[2] === at[0] && w[3] === at[1]) score += Math.sign(w[0] - at[0]);
  }
  for (const p of doc.parts) {
    if (!p.pins.some(q => q[0] === at[0] && q[1] === at[1])) continue;
    const cx = p.pins.reduce((a, q) => a + q[0], 0) / p.pins.length;
    score += Math.sign(cx - at[0]) || 0;
  }
  return score > 0 ? 'l' : 'r';
}

function textHeightPx(g: BscGraphic) { return Math.max(4, (typeof g.size === 'number' && g.size > 0 ? g.size : DEFAULT_TEXT) * G); }

/** flagSide for many points at once (one pass over wires and parts instead of one per flag). */
function flagSides(doc: BscDoc, pts: Pt[]): Map<string, 'l' | 'r'> {
  const score = new Map<string, number>();
  for (const p of pts) score.set(pkey(p[0], p[1]), 0);
  if (score.size) {
    for (const w of doc.wires) {
      const a = pkey(w[0], w[1]), b = pkey(w[2], w[3]);
      if (score.has(a)) score.set(a, score.get(a)! + Math.sign(w[2] - w[0]));
      if (score.has(b)) score.set(b, score.get(b)! + Math.sign(w[0] - w[2]));
    }
    for (const p of doc.parts) {
      let cx = NaN;
      for (const q of p.pins) {
        const k = pkey(q[0], q[1]);
        if (!score.has(k)) continue;
        if (isNaN(cx)) cx = p.pins.reduce((a, r) => a + r[0], 0) / p.pins.length;
        score.set(k, score.get(k)! + (Math.sign(cx - q[0]) || 0));
      }
    }
  }
  const out = new Map<string, 'l' | 'r'>();
  for (const [k, v] of score) out.set(k, v > 0 ? 'l' : 'r');
  return out;
}

export function layoutExtras(doc: BscDoc, measure: Measure): ExtraItem[] {
  const out: ExtraItem[] = [];
  const sides = flagSides(doc, [...(doc.globals || []).map(g => g.at), ...(doc.ports || []).map(p => p.at)]);
  const sideAt = (at: Pt) => sides.get(pkey(at[0], at[1])) || 'r';
  for (const p of doc.power || []) {
    const x = p.at[0] * G, y = p.at[1] * G, tw = measure(p.net, 600, 11);
    const r = powerShapeBox(p, tw);
    // a turned flag: the box of the upright flag, turned about its point
    const k = turnsOf(p.rot), cs = [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]].map(q => (k || p.mirror ? xform({ r: k, m: !!p.mirror }, q as Pt) : q));
    const b: Rect = k || p.mirror ? [Math.min(...cs.map(q => q[0])), Math.min(...cs.map(q => q[1])), Math.max(...cs.map(q => q[0])), Math.max(...cs.map(q => q[1]))] : r;
    out.push({ id: powerId(p), kind: 'power', box: [x + b[0], y + b[1], x + b[2], y + b[3]], hard: true, at: p.at, textW: tw });
  }
  for (const g of doc.globals || []) {
    const x = g.at[0] * G, y = g.at[1] * G, tw = measure(g.name, 600, 11), l = sideAt(g.at) === 'l';
    out.push({ id: globalId(g), kind: 'global', box: l ? [x - tw - 22, y - 10, x, y + 10] : [x, y - 10, x + tw + 22, y + 10], hard: true, at: g.at, textW: tw, left: l });
  }
  for (const p of doc.ports || []) {
    const x = p.at[0] * G, y = p.at[1] * G, tw = measure(p.name, 600, 11), l = sideAt(p.at) === 'l';
    out.push({ id: portId(p), kind: 'port', box: l ? [x - tw - 22, y - 10, x, y + 10] : [x, y - 10, x + tw + 22, y + 10], hard: true, at: p.at, textW: tw, left: l });
  }
  for (const sh of doc.sheets || []) {
    const x0 = sh.at[0] * G, y0 = sh.at[1] * G, x1 = x0 + sh.size[0] * G, y1 = y0 + sh.size[1] * G;
    const nw = measure(sh.name, 700, 12), fw = sh.file ? measure(sh.file, 500, 10) : 0;
    out.push({ id: sheetId(sh), kind: 'sheet', box: [x0, y0 - 18, Math.max(x1, x0 + nw, x0 + fw), y1 + (sh.file ? 16 : 0)], hard: true });
  }
  for (const w of doc.buses || []) {
    const x0 = Math.min(w[0], w[2]) * G, x1 = Math.max(w[0], w[2]) * G, y0 = Math.min(w[1], w[3]) * G, y1 = Math.max(w[1], w[3]) * G;
    out.push({ id: busId(w), kind: 'bus', box: [x0 - 4, y0 - 4, x1 + 4, y1 + 4], hard: false });
  }
  for (const e of doc.busEntries || []) {
    const x0 = Math.min(e.at[0], e.to[0]) * G, x1 = Math.max(e.at[0], e.to[0]) * G, y0 = Math.min(e.at[1], e.to[1]) * G, y1 = Math.max(e.at[1], e.to[1]) * G;
    out.push({ id: busEntryId(e), kind: 'entry', box: [x0 - 3, y0 - 3, x1 + 3, y1 + 3], hard: false });
  }
  (doc.graphics || []).forEach((g, i) => {
    const r = graphicBox(g, measure);
    if (r) out.push({ id: graphicId(i), kind: 'graphic', box: r, hard: g.kind === 'text' });
  });
  return out;
}

function powerShapeBox(p: BscPower, tw: number): Rect {
  const st = p.style || 'bar';
  if (st === 'gnd' || st === 'chassis') return [-12, -2, 12, 24 + (showGndText(p) ? 14 : 0)].map((v, k) => (k === 0 ? Math.min(v, -tw / 2) : k === 2 ? Math.max(v, tw / 2) : v)) as Rect;
  const top = st === 'arrow' ? -34 : -30;
  return [Math.min(-11, -tw / 2 - 2), top, Math.max(11, tw / 2 + 2), 2];
}
const showGndText = (p: BscPower) => !/^(gnd|0)$/i.test(p.net);

function graphicBox(g: BscGraphic, measure: Measure): Rect | null {
  const P = (q: [number, number]) => [q[0] * G, q[1] * G] as [number, number];
  const a = P(g.at);
  switch (g.kind) {
    case 'text': {
      const h = textHeightPx(g), lines = String(g.text ?? '').split('\n');
      const w = Math.max(...lines.map(l => measure(l, 500, h)), 4);
      const align = (g as any).align;
      const x0 = align === 'center' ? a[0] - w / 2 : align === 'right' ? a[0] - w : a[0];
      const ang = typeof (g as any).angle === 'number' ? (g as any).angle : 0;
      if (ang) {
        // turned text: the box of the upright text, turned about its anchor as drawn (counter-clockwise by `angle`)
        const th = -ang * Math.PI / 180, c = Math.cos(th), s = Math.sin(th), u0 = x0 - a[0], v0 = -h * 0.6, u1 = u0 + w, v1 = v0 + lines.length * h * 1.2;
        const xs = [[u0, v0], [u1, v0], [u0, v1], [u1, v1]].map(([u, v]) => a[0] + u * c - v * s), ys = [[u0, v0], [u1, v0], [u0, v1], [u1, v1]].map(([u, v]) => a[1] + u * s + v * c);
        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      }
      return [x0, a[1] - h * 0.6, x0 + w, a[1] - h * 0.6 + lines.length * h * 1.2];
    }
    case 'line': case 'rect': {
      if (!g.to) return null;
      const b = P(g.to);
      return [Math.min(a[0], b[0]) - 2, Math.min(a[1], b[1]) - 2, Math.max(a[0], b[0]) + 2, Math.max(a[1], b[1]) + 2];
    }
    case 'circle': {
      const r = circleR(g);
      return [a[0] - r - 2, a[1] - r - 2, a[0] + r + 2, a[1] + r + 2];
    }
    case 'polyline': case 'arc': {
      const pts = (g.pts && g.pts.length ? g.pts : [g.at, ...(g.to ? [g.to] : [])]).map(P);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return [Math.min(...xs) - 2, Math.min(...ys) - 2, Math.max(...xs) + 2, Math.max(...ys) + 2];
    }
  }
  return null;
}
function circleR(g: BscGraphic): number {
  if (g.to) return Math.hypot(g.to[0] - g.at[0], g.to[1] - g.at[1]) * G;
  return (typeof g.size === 'number' ? g.size : 1) * G;
}

/** Circle through three points (arc helper). */
function circle3(p1: [number, number], p2: [number, number], p3: [number, number]): { cx: number; cy: number; r: number } | null {
  const ax = p1[0], ay = p1[1], bx = p2[0], by = p2[1], cx = p3[0], cy = p3[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  return { cx: ux, cy: uy, r: Math.hypot(ax - ux, ay - uy) };
}

export interface ExtraTheme { line: string; text: string; value: string; label: string; bg: string; accent: string; sel: string; font: string; body: string }

/** Graphics layer (drawn under the circuit). */
export function drawGraphics(ctx: CanvasRenderingContext2D, doc: BscDoc, th: ExtraTheme, sel: Set<string>, skip = -1) {
  (doc.graphics || []).forEach((g, i) => {
    if (i === skip) return; // the in-place editor shows this note itself
    const selected = sel.has(graphicId(i));
    const col = selected ? th.sel : (typeof (g as any).color === 'string' ? (g as any).color : th.line);
    const P = (q: [number, number]) => [q[0] * G, q[1] * G] as [number, number];
    const a = P(g.at);
    ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, typeof (g as any).width === 'number' ? (g as any).width * G : 1.25);
    ctx.setLineDash((g as any).dash ? [6, 4] : []);
    switch (g.kind) {
      case 'text': {
        const h = textHeightPx(g);
        // explanatory notes on example sheets are there to be read: the brighter ink of part values, not the muted label ink
        ctx.fillStyle = selected ? th.sel : (typeof (g as any).color === 'string' ? (g as any).color : (g as any).explain ? th.value : th.text);
        ctx.font = `${(g as any).bold ? 700 : 500} ${h}px ${th.font}`;
        ctx.textAlign = (g as any).align === 'center' ? 'center' : (g as any).align === 'right' ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        const ang = typeof (g as any).angle === 'number' ? (g as any).angle : 0;
        ctx.save(); ctx.translate(a[0], a[1]); if (ang) ctx.rotate(-ang * Math.PI / 180);
        // 示例图纸上的说明文字（explain: true）随界面语言显示；用户自己放置的文本不受影响。
        const note = (g as any).explain ? tr(String(g.text ?? '')) : String(g.text ?? '');
        note.split('\n').forEach((l, k) => ctx.fillText(l, 0, k * h * 1.2));
        ctx.restore();
        break;
      }
      case 'line': if (g.to) { const b = P(g.to); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); } break;
      case 'rect': if (g.to) { const b = P(g.to); ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])); } break;
      case 'circle': { ctx.beginPath(); ctx.arc(a[0], a[1], circleR(g), 0, Math.PI * 2); ctx.stroke(); break; }
      case 'polyline': {
        const pts = (g.pts || []).map(P);
        if (pts.length < 2) break;
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]);
        if ((g as any).closed) ctx.closePath();
        ctx.stroke(); break;
      }
      case 'arc': {
        const pts = (g.pts || []).map(P);
        if (pts.length < 3) break;
        const c = circle3(pts[0], pts[1], pts[2]);
        if (!c) { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[2][0], pts[2][1]); ctx.stroke(); break; }
        const a0 = Math.atan2(pts[0][1] - c.cy, pts[0][0] - c.cx), a1 = Math.atan2(pts[1][1] - c.cy, pts[1][0] - c.cx), a2 = Math.atan2(pts[2][1] - c.cy, pts[2][0] - c.cx);
        // go from a0 to a2 through a1
        const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const ccw = !(norm(a1 - a0) < norm(a2 - a0));
        ctx.beginPath(); ctx.arc(c.cx, c.cy, c.r, a0, a2, ccw); ctx.stroke();
        break;
      }
    }
    ctx.setLineDash([]);
  });
}

/** Power flags, global labels, ports and sheets (drawn with the circuit). vcol(key) gives the net colour. */
export function drawConnectors(ctx: CanvasRenderingContext2D, doc: BscDoc, items: ExtraItem[], th: ExtraTheme, vcol: (k: string) => string, sel: Set<string>, lw: number) {
  const tw = new Map(items.map(i => [i.id, i.textW || 0]));
  const leftOf = new Map(items.map(i => [i.id, !!i.left]));
  ctx.lineCap = 'square';
  for (const p of doc.power || []) {
    const id = powerId(p), x = p.at[0] * G, y = p.at[1] * G, c = sel.has(id) ? th.sel : vcol(pkey(p.at[0], p.at[1]));
    const st = p.style || 'bar';
    ctx.strokeStyle = c; ctx.lineWidth = 2.5;
    // a turned flag is drawn upright about (0, 0) under a turn and a mirror; its name stays upright where the turn puts it
    const tr = turnsOf(p.rot), mir = !!p.mirror, turned = tr !== 0 || mir;
    const ox = x, oy = y;
    if (turned) { ctx.save(); ctx.translate(ox, oy); ctx.rotate(tr * Math.PI / 2); if (mir) ctx.scale(-1, 1); ctx.translate(-ox, -oy); }
    ctx.beginPath();
    if (st === 'gnd') { ctx.moveTo(x, y); ctx.lineTo(x, y + 12); ctx.moveTo(x - 11, y + 12); ctx.lineTo(x + 11, y + 12); ctx.moveTo(x - 6, y + 17); ctx.lineTo(x + 6, y + 17); ctx.moveTo(x - 2, y + 22); ctx.lineTo(x + 2, y + 22); }
    else if (st === 'chassis') { ctx.moveTo(x, y); ctx.lineTo(x, y + 12); ctx.moveTo(x - 11, y + 12); ctx.lineTo(x + 11, y + 12); for (const dx of [-11, -2, 7]) { ctx.moveTo(x + dx, y + 12); ctx.lineTo(x + dx - 5, y + 20); } }
    else if (st === 'arrow') { ctx.moveTo(x, y); ctx.lineTo(x, y - 9); ctx.moveTo(x - 7, y - 9); ctx.lineTo(x, y - 19); ctx.lineTo(x + 7, y - 9); ctx.closePath(); }
    else { ctx.moveTo(x, y); ctx.lineTo(x, y - 12); ctx.moveTo(x - 10, y - 12); ctx.lineTo(x + 10, y - 12); }
    ctx.stroke();
    if (turned) ctx.restore();
    ctx.font = `600 11px ${th.font}`; ctx.fillStyle = sel.has(id) ? th.sel : th.value; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // the name sits where the turn put the point it is drawn at in the upright flag
    // a flag with a voltage is a source: its value (with its sign) goes beside the name, upright at every turn
    // (not when the name already says that voltage: "+10V" once, not "+10V" twice, and the name keeps its own place)
    const volts = powerFlagVoltage(p);
    const showV = volts !== null && parseVoltageText(p.net, false) !== volts;
    const spot = flagNameSpot(st, tr, mir, showV);
    if (!(st === 'gnd' || st === 'chassis') || showGndText(p)) {
      ctx.textAlign = spot.align; ctx.fillText(p.net, x + spot.dx, y + spot.dy);
      if (showV) { ctx.font = `500 10px ${th.font}`; ctx.fillStyle = sel.has(id) ? th.sel : th.accent; ctx.fillText(formatFlagVoltage(volts), x + spot.dx, y + spot.dy + spot.vdy); }
    }
  }
  const flag = (x: number, y: number, w: number, kind: 'global' | 'port', left = false) => {
    if (left) { ctx.save(); ctx.translate(x, y); ctx.scale(-1, 1); ctx.translate(-x, -y); }
    ctx.beginPath();
    if (kind === 'global') { ctx.moveTo(x, y); ctx.lineTo(x + 6, y - 9); ctx.lineTo(x + 16 + w, y - 9); ctx.lineTo(x + 22 + w, y); ctx.lineTo(x + 16 + w, y + 9); ctx.lineTo(x + 6, y + 9); }
    else { ctx.moveTo(x, y - 9); ctx.lineTo(x + 14 + w, y - 9); ctx.lineTo(x + 22 + w, y); ctx.lineTo(x + 14 + w, y + 9); ctx.lineTo(x, y + 9); }
    ctx.closePath();
    if (left) ctx.restore();
  };
  for (const g of doc.globals || []) {
    const id = globalId(g), x = g.at[0] * G, y = g.at[1] * G, w = tw.get(id) || 0, c = vcol(pkey(g.at[0], g.at[1])), l = leftOf.get(id);
    flag(x, y, w, 'global', l); ctx.fillStyle = th.bg; ctx.fill(); ctx.strokeStyle = sel.has(id) ? th.sel : c; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.font = `600 11px ${th.font}`; ctx.fillStyle = th.value; ctx.textAlign = l ? 'right' : 'left'; ctx.textBaseline = 'middle'; ctx.fillText(g.name, l ? x - 11 : x + 11, y + 0.5);
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 3, 0, 6.2832); ctx.fill();
  }
  for (const p of doc.ports || []) {
    const id = portId(p), x = p.at[0] * G, y = p.at[1] * G, w = tw.get(id) || 0, c = vcol(pkey(p.at[0], p.at[1])), l = leftOf.get(id);
    flag(x, y, w, 'port', l); ctx.fillStyle = th.bg; ctx.fill(); ctx.strokeStyle = sel.has(id) ? th.sel : th.accent; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.font = `600 11px ${th.font}`; ctx.fillStyle = th.value; ctx.textAlign = l ? 'right' : 'left'; ctx.textBaseline = 'middle'; ctx.fillText(p.name, l ? x - 7 : x + 7, y + 0.5);
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 3, 0, 6.2832); ctx.fill();
  }
  for (const sh of doc.sheets || []) drawSheet(ctx, sh, th, vcol, sel.has(sheetId(sh)), lw);
}

/** Bus wires (thick) and bus entries, drawn under the circuit wires. */
export function drawBuses(ctx: CanvasRenderingContext2D, doc: BscDoc, busColor: string, sel: Set<string>, selColor: string) {
  ctx.lineCap = 'round';
  for (const w of doc.buses || []) {
    ctx.strokeStyle = sel.has(busId(w)) ? selColor : busColor; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(w[0] * G, w[1] * G); ctx.lineTo(w[2] * G, w[3] * G); ctx.stroke();
  }
  for (const e of doc.busEntries || []) {
    ctx.strokeStyle = sel.has(busEntryId(e)) ? selColor : busColor; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(e.at[0] * G, e.at[1] * G); ctx.lineTo(e.to[0] * G, e.to[1] * G); ctx.stroke();
  }
  ctx.lineCap = 'square';
}

/** Characters that fit beside the left and the right pins of a box (pins with a direction), from its width. */
export function pinNameRoom(sh: BscSheet): { l: number; r: number } {
  const pins = sh.pins || [], pad = 18, per = 6.2;
  const len = (side: string) => Math.min(PIN_NAME_DRAWN, Math.max(0, ...pins.filter(p => p.side === side && p.dir).map(p => p.name.length)));
  const a = len('l'), b = len('r'), total = Math.max(6, Math.floor((sh.size[0] * G - 2 * pad - 8) / per));
  if (a + b <= total) return { l: Math.max(3, total - b), r: Math.max(3, total - a) };
  const half = Math.floor(total / 2);
  if (a <= half) return { l: Math.max(3, a), r: Math.max(3, total - a) };
  if (b <= half) return { l: Math.max(3, total - b), r: Math.max(3, b) };
  return { l: Math.max(3, half), r: Math.max(3, total - half) };
}
function drawSheet(ctx: CanvasRenderingContext2D, sh: BscSheet, th: ExtraTheme, vcol: (k: string) => string, selected: boolean, lw: number) {
  const x0 = sh.at[0] * G, y0 = sh.at[1] * G, w = sh.size[0] * G, h = sh.size[1] * G;
  ctx.fillStyle = th.bg; ctx.fillRect(x0, y0, w, h);
  ctx.strokeStyle = selected ? th.sel : th.body; ctx.lineWidth = 2; ctx.strokeRect(x0, y0, w, h);
  // double frame marks a sheet (vs an IC box)
  ctx.lineWidth = lw; ctx.strokeRect(x0 + 4, y0 + 4, w - 8, h - 8);
  ctx.font = `700 12px ${th.font}`; ctx.fillStyle = th.value; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(sh.name, x0, y0 - 9);
  if (sh.file) { ctx.font = `500 10px ${th.font}`; ctx.fillStyle = th.label; ctx.fillText(sh.file, x0, y0 + h + 9); }
  ctx.font = `500 10px ${th.font}`;
  const pins = sh.pins || [];
  // names beside left and right pins share the width of the box: a name that does not fit ends in an ellipsis (the pin
  // window shows it whole) instead of running into the names on the other side
  const sideRoom = pinNameRoom(sh);
  for (const sp of pins) {
    const [gx, gy] = sheetPinAt(sh, sp), x = gx * G, y = gy * G;
    ctx.fillStyle = vcol(pkey(gx, gy)); ctx.fillRect(x - 3, y - 3, 6, 6);
    ctx.fillStyle = th.label;
    // a pin with a direction (input, output, both) carries a small mark just inside the frame; a pin from a file that has
    // none is drawn as before
    const dir = sp.dir === 'in' || sp.dir === 'out' || sp.dir === 'io' ? sp.dir : null;
    const pad = dir ? 18 : 10;
    const horiz = sp.side === 'l' || sp.side === 'r';
    let text = sp.name;
    if (dir) {
      // names too long for their place end in an ellipsis (the pin window shows them whole)
      let room = horiz ? Math.min(PIN_NAME_DRAWN, sideRoom[sp.side === 'l' ? 'l' : 'r']) : PIN_NAME_DRAWN;
      if (!horiz) {
        const gaps = pins.filter(o => o !== sp && o.side === sp.side).map(o => Math.abs(o.offset - sp.offset));
        const gap = gaps.length ? Math.min(...gaps) : 8;
        room = Math.max(3, Math.min(room, Math.floor((gap * G - 8) / 6.2)));
      }
      if (text.length > room) text = text.slice(0, Math.max(1, room - 1)) + '…';
    }
    if (sp.side === 'l') { ctx.textAlign = 'left'; ctx.fillText(text, x + pad, y); }
    else if (sp.side === 'r') { ctx.textAlign = 'right'; ctx.fillText(text, x - pad, y); }
    else { ctx.textAlign = 'center'; ctx.fillText(text, x, sp.side === 't' ? y + pad + 2 : y - pad - 2); }
    if (dir) drawPinMark(ctx, x, y, sp.side, dir);
  }
  ctx.font = `500 9px ${th.font}`; ctx.fillStyle = th.label; ctx.textAlign = 'right';
  ctx.fillText('double-click to open', x0 + w - 8, y0 + h - 10);
}

/** The mark of a pin's direction, inside the frame: a small triangle pointing into the box (input) or out of it (output),
 *  a diamond for a pin that goes both ways. Direction is a label; it says nothing about which way current flows. */
function drawPinMark(ctx: CanvasRenderingContext2D, x: number, y: number, side: 'l' | 'r' | 't' | 'b', dir: 'in' | 'out' | 'io') {
  // unit vector pointing into the box, and its perpendicular
  const ix = side === 'l' ? 1 : side === 'r' ? -1 : 0, iy = side === 't' ? 1 : side === 'b' ? -1 : 0;
  const px = -iy, py = ix;
  const at = (d: number, w: number): [number, number] => [x + ix * d + px * w, y + iy * d + py * w];
  ctx.beginPath();
  if (dir === 'io') { const a = at(5, 0), b = at(9, 3.5), c = at(13, 0), e = at(9, -3.5); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(e[0], e[1]); }
  else if (dir === 'in') { const a = at(5, 3.5), b = at(13, 0), c = at(5, -3.5); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); }
  else { const a = at(13, 3.5), b = at(5, 0), c = at(13, -3.5); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); }
  ctx.closePath(); ctx.fill();
}

/** Ghost of a power flag while placing. */
export function powerGhost(net: string, style: string, at: Pt): BscPower { return { net, style, at }; }

/** Distance-based hit for graphics lines; box hit for everything else. Returns element id. */
export function hitExtras(items: ExtraItem[], doc: BscDoc, wx: number, wy: number, tol: number): string | null {
  let best: string | null = null, bestArea = Infinity;
  for (const it of items) {
    const b = it.box;
    if (wx < b[0] - tol || wx > b[2] + tol || wy < b[1] - tol || wy > b[3] + tol) continue;
    if (it.kind === 'graphic') {
      const g = (doc.graphics || [])[+it.id.slice(3)];
      if (g && g.kind !== 'text' && !nearGraphic(g, wx, wy, tol)) continue;
    }
    if (it.kind === 'entry') {
      const e = (doc.busEntries || []).find(x => busEntryId(x) === it.id);
      if (e && !nearGraphic({ kind: 'line', at: e.at, to: e.to }, wx, wy, tol)) continue;
    }
    if (it.kind === 'sheet') {
      // sheets: hit on the frame, the title or near a pin; the inside stays clickable for box select
      const sh = (doc.sheets || []).find(s => sheetId(s) === it.id);
      if (sh) {
        const x0 = sh.at[0] * G, y0 = sh.at[1] * G, x1 = x0 + sh.size[0] * G, y1 = y0 + sh.size[1] * G;
        const onFrame = Math.min(Math.abs(wx - x0), Math.abs(wx - x1)) <= tol + 4 || Math.min(Math.abs(wy - y0), Math.abs(wy - y1)) <= tol + 4 || wy < y0 || wy > y1;
        const inside = wx > x0 && wx < x1 && wy > y0 && wy < y1;
        if (!onFrame && !inside) continue;
      }
    }
    const area = (b[2] - b[0] + 1) * (b[3] - b[1] + 1);
    if (area < bestArea) { bestArea = area; best = it.id; }
  }
  return best;
}
function nearGraphic(g: BscGraphic, wx: number, wy: number, tol: number): boolean {
  const P = (q: [number, number]) => [q[0] * G, q[1] * G] as [number, number];
  const seg = (a: [number, number], b: [number, number]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1;
    let t = ((wx - a[0]) * dx + (wy - a[1]) * dy) / L; t = Math.max(0, Math.min(1, t));
    return Math.hypot(wx - a[0] - t * dx, wy - a[1] - t * dy) <= tol;
  };
  const a = P(g.at);
  if (g.kind === 'line' && g.to) return seg(a, P(g.to));
  if (g.kind === 'rect' && g.to) { const b = P(g.to); return seg(a, [b[0], a[1]]) || seg([b[0], a[1]], b) || seg(b, [a[0], b[1]]) || seg([a[0], b[1]], a); }
  if (g.kind === 'circle') return Math.abs(Math.hypot(wx - a[0], wy - a[1]) - circleR(g)) <= tol;
  const pts = (g.pts || []).map(P);
  for (let k = 1; k < pts.length; k++) if (seg(pts[k - 1], pts[k])) return true;
  return false;
}

/** Where a rail / ground flag's name goes, relative to the flag's pin, after a turn (quarter turns, clockwise) and a mirror:
 *  beyond the far end of the symbol, upright. Facing up or down it is centred above or below the symbol; turned to the side
 *  it sits clear of the far end with its near edge `GAP` px off it (a centred name used to cover the stem at 90 / 270). */
export function flagNameSpot(st: string, tr: number, mir: boolean, withValue = false): { dx: number; dy: number; align: CanvasTextAlign; vdy: number } {
  const far = st === 'gnd' || st === 'chassis' ? 22 : st === 'arrow' ? 19 : 12; // how far the drawing reaches from the pin
  const off = st === 'gnd' || st === 'chassis' ? 31 : st === 'arrow' ? -27 : -21; // where the upright name is centred
  const t = xform({ r: tr, m: mir }, [0, off]);
  if (Math.abs(t[0]) > Math.abs(t[1])) {
    // to the side: the name and, under it, the value, both clear of the line
    const sgn = t[0] > 0 ? 1 : -1;
    return { dx: sgn * (far + 5), dy: withValue ? -5.5 : 0.5, align: sgn > 0 ? 'left' : 'right', vdy: 13 };
  }
  // above or below: the value goes on the far side of the name, away from the symbol
  const dir = t[1] > 0 ? 1 : -1;
  return { dx: t[0], dy: t[1] + (withValue ? dir * 6 : 0), align: 'center', vdy: dir * 13 };
}

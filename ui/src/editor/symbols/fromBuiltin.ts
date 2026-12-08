// A part's own symbol (docs/SYMBOL_FORMAT.md) made from what the part shows now, so its pins can be moved in the symbol
// editor ("Edit symbol" on a placed part). The built-in drawing is recorded through a Pen: leads become pins (with their
// side and lead length), the body drawing becomes outline graphics. Box ICs keep their pin names (drawn by the symbol, so
// they follow the pins); drawn symbols (resistor, transistor, op-amp) keep their exact drawing with names hidden.
import type { Pen, Style, TextOpts } from './pen';
import type { SymState } from './types';
import type { Pt } from '../../engine/types';
import { CATALOG, fitOrient } from './catalog';
import { PINS, partLayoutVariant } from './pins';
import { symbolDef, devicePinNames, partSymbol } from './index';
import type { SymbolDoc, SymGraphic, SymPin, PinSide } from './usersym';

const G = 20;
const q = (v: number) => Math.round(v / G * 20) / 20; // grid units, 0.05 steps
const qp = (x: number, y: number): [number, number] => [q(x), q(y)];

/** Records a symbol drawing as SymGraphic outlines (no fills: symbols are outline only, filled marks become outlines). */
class RecordPen implements Pen {
  out: SymGraphic[] = [];
  private seg: [number, number][] = [];
  private segs: { pts: [number, number][]; closed: boolean }[] = [];
  private arcs: SymGraphic[] = [];
  private shapes: SymGraphic[] = [];
  private cur: [number, number] = [0, 0];
  private start: [number, number] = [0, 0];
  begin() { this.seg = []; this.segs = []; this.arcs = []; this.shapes = []; }
  private flush(closed = false) { if (this.seg.length >= 2) this.segs.push({ pts: this.seg, closed }); this.seg = []; }
  M(x: number, y: number) { this.flush(); this.cur = [x, y]; this.start = [x, y]; this.seg = [[x, y]]; }
  L(x: number, y: number) { if (!this.seg.length) this.seg = [this.cur]; this.seg.push([x, y]); this.cur = [x, y]; }
  Q(cx: number, cy: number, x: number, y: number) {
    const [x0, y0] = this.cur;
    if (!this.seg.length) this.seg = [this.cur];
    for (let k = 1; k <= 8; k++) { const t = k / 8, u = 1 - t; this.seg.push([u * u * x0 + 2 * u * t * cx + t * t * x, u * u * y0 + 2 * u * t * cy + t * t * y]); }
    this.cur = [x, y];
  }
  A(cx: number, cy: number, r: number, a0: number, a1: number, ccw?: boolean) {
    this.flush();
    const deg = (a: number) => Math.round(a * 180 / Math.PI * 10) / 10;
    const full = Math.abs(a1 - a0) >= 2 * Math.PI - 1e-6;
    if (full) this.arcs.push({ kind: 'circle', at: qp(cx, cy), r: Math.max(0.05, q(r)) });
    else this.arcs.push({ kind: 'arc', at: qp(cx, cy), r: Math.max(0.05, q(r)), start: deg(ccw ? a1 : a0), end: deg(ccw ? a0 : a1) });
    this.cur = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
    this.seg = [this.cur];
  }
  Z() { if (this.seg.length >= 2) { this.flush(true); } this.cur = this.start; }
  rect(x: number, y: number, w: number, h: number) { this.shapes.push({ kind: 'rect', at: qp(x, y), to: qp(x + w, y + h) }); }
  circle(cx: number, cy: number, r: number) { this.shapes.push({ kind: 'circle', at: qp(cx, cy), r: Math.max(0.05, q(r)) }); }
  private emit(width?: number, dash?: boolean) {
    this.flush();
    const w = width ? Math.min(4, Math.max(0.5, Math.round(width * 10) / 10)) : undefined;
    const extra = { ...(w && w !== 2 ? { width: w } : {}), ...(dash ? { dash: true } : {}) };
    for (const s of this.segs) {
      const pts = s.pts.map(([x, y]) => qp(x, y));
      if (pts.length === 2 && !s.closed) this.out.push({ kind: 'line', at: pts[0], to: pts[1], ...extra });
      else this.out.push({ kind: 'polyline', pts, ...(s.closed ? { closed: true } : {}), ...extra });
    }
    for (const g of [...this.arcs, ...this.shapes]) this.out.push({ ...g, ...extra } as SymGraphic);
    this.segs = []; this.arcs = []; this.shapes = [];
  }
  stroke(_style: Style, width?: number, dash?: number[]) { this.emit(width, !!dash?.length); }
  fill(style: Style) {
    // an LED's glow is light, not drawing; other filled marks (arrows, dots) keep their outline
    if (typeof style === 'object' && 'glow' in style) { this.segs = []; this.arcs = []; this.shapes = []; this.seg = []; return; }
    this.emit(1);
  }
  text(s: string, x: number, y: number, o?: TextOpts) {
    if (!s.trim()) return;
    this.out.push({ kind: 'text', at: qp(x, y), text: s, ...(o?.size ? { size: Math.min(4, Math.max(0.2, q(o.size))) } : {}), ...(o?.align && o.align !== 'center' ? { align: o.align } : {}), ...(o?.weight ? { weight: Math.min(900, Math.max(100, o.weight)) } : {}), ...(o?.centerM ? { centerM: true } : {}), style: o?.style === 'value' ? 'value' : 'label' });
  }
  upright(_cx: number, _cy: number, fn: () => void) { fn(); }
}

function boxOf(gs: SymGraphic[]): [number, number, number, number] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const g of gs) {
    if (g.kind === 'line' || g.kind === 'rect') { add(g.at[0], g.at[1]); add(g.to[0], g.to[1]); }
    else if (g.kind === 'polyline') for (const p of g.pts) add(p[0], p[1]);
    else if (g.kind === 'circle' || g.kind === 'arc') { add(g.at[0] - g.r, g.at[1] - g.r); add(g.at[0] + g.r, g.at[1] + g.r); }
  }
  return x0 <= x1 ? [x0, y0, x1, y1] : null;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'part';

export interface PartSymbolDraft {
  sym: SymbolDoc;
  /** symbol pin number of each device pin (device order) */
  symPins: string[];
  /** the symbol's pin points (device order) that match the part's pins as placed now */
  base: Pt[];
}

/** A unique symbol id for a part's own symbol in a document. */
export function ownSymbolId(partId: string, taken: Set<string>): string {
  const b = `${slug(partId)}-own`;
  if (!taken.has(b)) return b;
  for (let k = 2; ; k++) if (!taken.has(`${b}-${k}`)) return `${b}-${k}`;
}

/** The symbol a part shows now, as an editable symbol of its own. A part that already has one gets a copy of it. */
export function partSymbolDraft(part: { id: string; type: string; variant?: string; p?: Record<string, any>; pins: Pt[]; symbol?: unknown; symPins?: unknown; symVariant?: unknown }, id: string): PartSymbolDraft | string {
  const us = partSymbol(part);
  if (typeof us === 'string') return `${part.id}: its symbol cannot be used (${us})`;
  if (us) {
    const sym = structuredClone(us.sym) as SymbolDoc;
    const symPins = us.map.main.map(i => sym.pins[i].number);
    return { sym: { ...sym, id, name: `${part.id} (own symbol)` }, symPins, base: us.local.map(p => [p[0], p[1]] as Pt) };
  }
  const info = CATALOG[part.type];
  if (!info) return `${part.id}: unknown part type ${part.type}`;
  const p = { ...(info.params || {}), ...(part.p || {}) };
  const names = devicePinNames(part);
  const def = symbolDef(part.type);
  let local: Pt[];
  let s: SymState;
  if (info.twoPin) {
    if (part.pins.length !== 2) return `${part.id}: a two-pin part needs two pins`;
    const [a, b] = part.pins;
    if (a[0] !== b[0] && a[1] !== b[1]) return `${part.id} is drawn at an angle. Place it horizontal or vertical first`;
    const n = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
    if (n < 1) return `${part.id}: its pins are on one point`;
    local = [[0, 0], [n, 0]];
    s = { type: part.type, variant: part.variant, p, len: n * G, pins: [[-n * G / 2, 0], [n * G / 2, 0]] };
  } else {
    const lv = partLayoutVariant(part);
    local = info.pins(lv, p).map(q => [q[0], q[1]] as Pt);
    s = { type: part.type, variant: lv, p, len: 0, pins: local.map(q => [q[0] * G, q[1] * G] as Pt) };
  }
  if (!fitOrient(local, part.pins)) return `${part.id}: its pins do not match its symbol (move it or reset it first)`;
  // body drawing; a two-pin body is drawn around 0: shift it so pin 1 sits at (0, 0)
  const pen = new RecordPen();
  def.draw(pen, s);
  const shift = info.twoPin ? s.len / 2 / G : 0;
  const mv = (pt: [number, number]): [number, number] => [Math.round((pt[0] + shift) * 20) / 20, pt[1]];
  let graphics: SymGraphic[] = pen.out.map(g => {
    switch (g.kind) {
      case 'line': case 'rect': return { ...g, at: mv(g.at), to: mv(g.to) };
      case 'polyline': return { ...g, pts: g.pts.map(mv) };
      default: return { ...g, at: mv(g.at) };
    }
  });
  const kindDef = PINS[part.type];
  const isBox = kindDef?.kind === 'ic';
  let title: string | null = null;
  if (isBox) {
    // box ICs: the symbol draws the pin names and the title itself, so they follow the pins
    graphics = graphics.filter(g => g.kind !== 'text');
    try { title = String((kindDef as any).spec(part.variant, p)?.title ?? '') || null; } catch { title = null; }
  }
  // two-pin bodies run between the leads; multi-pin leads come from def.leads
  const leads: Pt[][] = info.twoPin
    ? (def.body !== undefined ? [[[0, 0], [(s.len / 2 - Math.min(def.body, s.len) / 2) / G, 0]], [[local[1][0], 0], [local[1][0] - (s.len / 2 - Math.min(def.body, s.len) / 2) / G, 0]]] : [])
    : names.map((_, i) => { const l = def.leads?.(s).find(x => x.pin === i); return l ? l.pts.map(pt => [pt[0] / G, pt[1] / G] as Pt) : []; });
  // a bent or slanted lead (a transistor's collector and emitter) is part of the drawing: only its first straight,
  // axis-aligned stretch stays with the pin, the rest is kept as body outline
  if (!info.twoPin) leads.forEach((lead, i) => {
    if (lead.length < 2) return;
    const r = (pt: Pt): [number, number] => [Math.round(pt[0] * 20) / 20, Math.round(pt[1] * 20) / 20];
    const straight = lead[0][0] === lead[1][0] || lead[0][1] === lead[1][1];
    if (lead.length >= 3 && straight) { graphics.push({ kind: 'polyline', pts: lead.slice(1).map(r) }); leads[i] = [lead[0], lead[1]]; }
    else if (!straight) { graphics.push(lead.length === 2 ? { kind: 'line', at: r(lead[0]), to: r(lead[1]) } : { kind: 'polyline', pts: lead.map(r) }); leads[i] = [lead[0], lead[0]]; }
  });
  // the + / − marks beside an input (op-amp, comparator, instrumentation amp) belong to that pin: they become its label,
  // so they move with it in the symbol editor instead of staying in the drawing next to whatever pin lands there
  const marks = new Map<number, string>();
  if (!isBox) {
    const ends: (Pt | null)[] = local.map((_, i) => { const l = leads[i]; return l && l.length >= 2 ? l[l.length - 1] : null; });
    const small = new Map<number, { g: number; h: boolean }[]>();
    graphics.forEach((g, gi) => {
      if (g.kind !== 'line') return;
      const len = Math.hypot(g.to[0] - g.at[0], g.to[1] - g.at[1]);
      const hz = Math.abs(g.to[1] - g.at[1]) < 0.01, vt = Math.abs(g.to[0] - g.at[0]) < 0.01;
      if (len > 0.6 || !(hz || vt)) return;
      const mx = (g.at[0] + g.to[0]) / 2, my = (g.at[1] + g.to[1]) / 2;
      let best = -1, bd = 1.0;
      ends.forEach((e, i) => { if (e) { const d = Math.hypot(mx - e[0], my - e[1]); if (d < bd) { bd = d; best = i; } } });
      if (best >= 0) small.set(best, [...(small.get(best) || []), { g: gi, h: hz }]);
    });
    const drop = new Set<number>();
    for (const [i, ls] of small) {
      const h = ls.filter(x => x.h).length, v = ls.length - h;
      const m = h === 1 && v === 0 ? '−' : h === 1 && v === 1 ? '+' : null;
      if (!m) continue;
      marks.set(i, m);
      ls.forEach(x => drop.add(x.g));
    }
    if (drop.size) graphics = graphics.filter((_, gi) => !drop.has(gi));
  }
  let body = boxOf(graphics) ?? [local[0][0] - 1, local[0][1] - 1, local[0][0] + 1, local[0][1] + 1];
  // stroke widths reach a little past the drawn lines: the box covers them (pins then pull its edges back)
  body = [body[0] - 0.15, body[1] - 0.15, body[2] + 0.15, body[3] + 0.15];
  if (body[2] - body[0] < 0.2) { body = [body[0] - 0.5, body[1], body[2] + 0.5, body[3]]; }
  if (body[3] - body[1] < 0.2) { body = [body[0], body[1] - 0.5, body[2], body[3] + 0.5]; }
  const pins: SymPin[] = local.map((at, i) => {
    const lead = leads[i] || [];
    const mid: Pt = [(body[0] + body[2]) / 2, (body[1] + body[3]) / 2];
    const end = lead.length >= 2 && (lead[lead.length - 1][0] !== at[0] || lead[lead.length - 1][1] !== at[1]) ? lead[lead.length - 1] : mid;
    const dx = end[0] - at[0], dy = end[1] - at[1];
    const side: PinSide = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'l' : 'r') : (dy >= 0 ? 't' : 'b');
    let length: number | undefined;
    if (lead.length >= 2 && end !== mid) { let L = 0; for (let k = 1; k < lead.length; k++) L += Math.hypot(lead[k][0] - lead[k - 1][0], lead[k][1] - lead[k - 1][1]); length = Math.round(L * 20) / 20; }
    const mark = marks.get(i);
    return { name: mark ?? names[i] ?? String(i + 1), number: String(i + 1), at: [at[0], at[1]], side, ...(length !== undefined ? { length } : {}), ...(marks.size && !mark ? { hideName: true } : {}) };
  });
  // every pin outside the body on its side: pull the body edge back to a pin inside it, stretch it along a pin beside it
  let [x0, y0, x1, y1] = body;
  for (const pn of pins) {
    const [x, y] = pn.at;
    if (pn.side === 'l') { x0 = Math.max(x0, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (pn.side === 'r') { x1 = Math.min(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (pn.side === 't') { y0 = Math.max(y0, y); x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
    if (pn.side === 'b') { y1 = Math.min(y1, y); x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
  }
  if (x1 <= x0) x1 = x0 + 0.5;
  if (y1 <= y0) y1 = y0 + 0.5;
  // pins that still do not sit on their side (stacked bodies such as a dual pot): take the side where the pin lies, or
  // pull the nearest body edge back to it; a few passes settle it
  const fits = (pn: SymPin) => {
    const [x, y] = pn.at;
    return pn.side === 'l' ? x <= x0 && y >= y0 && y <= y1 : pn.side === 'r' ? x >= x1 && y >= y0 && y <= y1 : pn.side === 't' ? y <= y0 && x >= x0 && x <= x1 : y >= y1 && x >= x0 && x <= x1;
  };
  for (let pass = 0; pass < 6 && pins.some(pn => !fits(pn)); pass++) {
    for (const pn of pins) {
      if (fits(pn)) continue;
      const [x, y] = pn.at;
      if (x <= x0 && y >= y0 && y <= y1) pn.side = 'l';
      else if (x >= x1 && y >= y0 && y <= y1) pn.side = 'r';
      else if (y <= y0 && x >= x0 && x <= x1) pn.side = 't';
      else if (y >= y1 && x >= x0 && x <= x1) pn.side = 'b';
      else {
        // beside a corner or inside the body: the edge nearest to the pin moves onto it
        const d = { l: Math.abs(x - x0), r: Math.abs(x1 - x), t: Math.abs(y - y0), b: Math.abs(y1 - y) };
        const sd = (Object.keys(d) as PinSide[]).sort((a, b) => d[a] - d[b])[0];
        pn.side = sd;
        if (sd === 'l') { x0 = Math.max(x0, Math.min(x, x1 - 0.25)); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        if (sd === 'r') { x1 = Math.min(x1, Math.max(x, x0 + 0.25)); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        if (sd === 't') { y0 = Math.max(y0, Math.min(y, y1 - 0.25)); x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
        if (sd === 'b') { y1 = Math.min(y1, Math.max(y, y0 + 0.25)); x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
      }
      delete pn.length;
    }
  }
  const sym: SymbolDoc = {
    bssym: 1, id, name: `${part.id} (own symbol)`, description: `Made from the ${info.name} symbol of ${part.id}`,
    body: [x0, y0, x1, y1], title, pinNames: isBox || marks.size ? 'inside' : 'hidden', pinNumbers: 'hidden', pins,
    ...(isBox ? {} : { graphics }),
  };
  return { sym, symPins: pins.map(p => p.number), base: local };
}

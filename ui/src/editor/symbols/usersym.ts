// User / part symbols (docs/SYMBOL_FORMAT.md): a JSON symbol (standalone .bssym, the `symbol` section of a .bspart,
// or embedded in a .bsc under `symbols`) turned into a SymDef, so it renders through the same pipeline
// (Pen, drawSymbol, geometry, current dots, voltage-coloured leads) as the built-in symbols.
import type { Pt } from '../../engine/types';
import type { Lead, SymDef, SymState } from './types';
import type { Pen, Style } from './pen';
import { textW } from './iclayout';

export type PinSide = 'l' | 'r' | 't' | 'b';
export const PIN_ROLES = ['in', 'out', 'bidir', 'tristate', 'passive', 'power_in', 'power_out', 'open_collector', 'open_emitter', 'nc', 'unspecified'] as const;
export type PinRole = typeof PIN_ROLES[number];
export const PIN_SHAPES = ['line', 'inverted', 'clock', 'inverted_clock'] as const;
export type PinShape = typeof PIN_SHAPES[number];

export interface SymPin {
  name: string;
  /** package pin number (string: BGA balls are "A1") */
  number: string;
  /** connection point, whole grid units (20 px) */
  at: [number, number];
  /** body side the pin sits on; the pin points away from the body on that side */
  side: PinSide;
  role?: PinRole;
  /** lead length in grid units from `at` towards the body (default: up to the body edge) */
  length?: number;
  shape?: PinShape;
  /** hide this pin's name (the number is still drawn) */
  hideName?: boolean;
  [k: string]: unknown;
}

export type SymGraphic =
  | { kind: 'line'; at: [number, number]; to: [number, number]; width?: number; dash?: boolean; [k: string]: unknown }
  | { kind: 'polyline'; pts: [number, number][]; closed?: boolean; width?: number; dash?: boolean; [k: string]: unknown }
  | { kind: 'rect'; at: [number, number]; to: [number, number]; width?: number; dash?: boolean; [k: string]: unknown }
  | { kind: 'circle'; at: [number, number]; r: number; width?: number; dash?: boolean; [k: string]: unknown }
  | { kind: 'arc'; at: [number, number]; r: number; start: number; end: number; width?: number; [k: string]: unknown }
  | { kind: 'text'; at: [number, number]; text: string; size?: number; align?: 'left' | 'center' | 'right'; weight?: number; style?: 'label' | 'value'; [k: string]: unknown };

export interface SymAnchor { at: [number, number]; align?: 'left' | 'center' | 'right' }

export interface SymVariant {
  name?: string;
  body?: [number, number, number, number];
  pins?: SymPin[];
  graphics?: SymGraphic[];
  title?: string | null;
}

export interface SymbolDoc {
  bssym?: 1;
  /** unique id (lowercase letters, digits, . _ -); a part refers to it with "symbol": "<id>" */
  id: string;
  name?: string;
  description?: string;
  /** body box [x0, y0, x1, y1] in grid units; every drawing stays inside it */
  body: [number, number, number, number];
  /** text in the middle of the body (null / "" = none) */
  title?: string | null;
  titleAt?: [number, number];
  /** "inside" (default) draws pin names inside the body next to each pin; "hidden" draws none */
  pinNames?: 'inside' | 'hidden';
  /** "outside" (default) draws pin numbers above the leads; "hidden" draws none */
  pinNumbers?: 'outside' | 'hidden';
  pins: SymPin[];
  /** body drawing; when absent the body box is drawn as a rectangle */
  graphics?: SymGraphic[];
  /** preferred place for the part's id + value block */
  labels?: { ref?: SymAnchor; value?: SymAnchor };
  variants?: Record<string, SymVariant>;
  [k: string]: unknown;
}

const G = 20;
export const PIN_NAME_SIZE = 10;
export const PIN_NUM_SIZE = 8;
export const TITLE_SIZE = 12;
type Rect = [number, number, number, number];

/** The symbol with a variant's overrides applied (unknown variant = the base symbol). */
export function symbolVariant(sym: SymbolDoc, variant?: string | null): SymbolDoc {
  const v = variant ? sym.variants?.[variant] : undefined;
  if (!v) return sym;
  return { ...sym, ...(v.body ? { body: v.body } : {}), ...(v.pins ? { pins: v.pins } : {}), ...(v.graphics ? { graphics: v.graphics } : {}), ...(v.title !== undefined ? { title: v.title } : {}) };
}

/* ------------------------------------------------------------ layout */
export interface PinLayout {
  pin: SymPin;
  /** connection point, local px */
  at: Pt;
  /** where the lead ends (body edge or `length`), local px */
  end: Pt;
  /** unit vector from the connection point into the body */
  dir: Pt;
  name: { x: number; y: number; align: 'left' | 'right' | 'center'; box: Rect } | null;
  num: { x: number; y: number; align: 'left' | 'right' | 'center'; box: Rect } | null;
}
export interface SymLayout {
  sym: SymbolDoc;
  body: Rect;
  pins: PinLayout[];
  title: { text: string; x: number; y: number; box: Rect } | null;
  /** everything painted except leads (graphics, names, numbers, title, pin marks), local px */
  bbox: Rect;
}

const DIRS: Record<PinSide, Pt> = { l: [1, 0], r: [-1, 0], t: [0, 1], b: [0, -1] };
const textBox = (x: number, y: number, w: number, h: number, align: 'left' | 'right' | 'center'): Rect =>
  align === 'left' ? [x, y - h / 2, x + w, y + h / 2] : align === 'right' ? [x - w, y - h / 2, x, y + h / 2] : [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
const grow = (a: Rect, b: Rect) => { a[0] = Math.min(a[0], b[0]); a[1] = Math.min(a[1], b[1]); a[2] = Math.max(a[2], b[2]); a[3] = Math.max(a[3], b[3]); };

/** Painted extent (local px) of one graphic, including half the stroke width. */
export function graphicBox(g: SymGraphic): Rect | null {
  const hw = ((g as any).width ?? 2) / 2;
  const P = (q: [number, number]): Pt => [q[0] * G, q[1] * G];
  const box = (pts: Pt[], pad: number): Rect => {
    const r: Rect = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of pts) grow(r, [p[0], p[1], p[0], p[1]]);
    return [r[0] - pad, r[1] - pad, r[2] + pad, r[3] + pad];
  };
  switch (g.kind) {
    case 'line': case 'rect': return box([P(g.at), P(g.to)], hw);
    case 'polyline': return g.pts?.length ? box(g.pts.map(P), hw) : null;
    case 'circle': { const c = P(g.at), r = g.r * G + hw; return [c[0] - r, c[1] - r, c[0] + r, c[1] + r]; }
    case 'arc': {
      const c = P(g.at), r = g.r * G;
      const a0 = (g.start * Math.PI) / 180, a1 = (g.end * Math.PI) / 180;
      const pts: Pt[] = [[c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)], [c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)]];
      let sweep = a1 - a0; while (sweep < 0) sweep += 2 * Math.PI;
      for (let k = -4; k <= 8; k++) { const a = (k * Math.PI) / 2; let d = a - a0; while (d < 0) d += 2 * Math.PI; if (d <= sweep) pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
      return box(pts, hw);
    }
    case 'text': {
      const size = (g.size ?? 0.5) * G, w = textW(g.text, size, (g.weight ?? 500) >= 600);
      return textBox(g.at[0] * G, g.at[1] * G, w, size * 1.2, g.align || 'center');
    }
  }
  return null;
}

const layouts = new WeakMap<SymbolDoc, SymLayout>();
export function symLayout(sym: SymbolDoc): SymLayout {
  const hit = layouts.get(sym);
  if (hit) return hit;
  const [bx0, by0, bx1, by1] = sym.body.map(v => v * G) as Rect;
  const body: Rect = [Math.min(bx0, bx1), Math.min(by0, by1), Math.max(bx0, bx1), Math.max(by0, by1)];
  const bbox: Rect = [body[0] - 1, body[1] - 1, body[2] + 1, body[3] + 1];
  const pins: PinLayout[] = sym.pins.map(pin => {
    const at: Pt = [pin.at[0] * G, pin.at[1] * G];
    const dir = DIRS[pin.side] || DIRS.l;
    let end: Pt;
    if (typeof pin.length === 'number') end = [at[0] + dir[0] * pin.length * G, at[1] + dir[1] * pin.length * G];
    else end = pin.side === 'l' ? [body[0], at[1]] : pin.side === 'r' ? [body[2], at[1]] : pin.side === 't' ? [at[0], body[1]] : [at[0], body[3]];
    const shape = pin.shape || 'line';
    const inset = shape === 'clock' || shape === 'inverted_clock' ? 9 : 5;
    let name: PinLayout['name'] = null, num: PinLayout['num'] = null;
    if (sym.pinNames !== 'hidden' && !pin.hideName && pin.role !== 'nc' && pin.name) {
      const w = textW(pin.name, PIN_NAME_SIZE), h = PIN_NAME_SIZE * 1.2;
      if (pin.side === 'l' || pin.side === 'r') {
        const x = end[0] + dir[0] * inset, align = pin.side === 'l' ? 'left' : 'right';
        name = { x, y: end[1], align, box: textBox(x, end[1], w, h, align) };
      } else {
        const y = end[1] + dir[1] * (inset + 4);
        name = { x: end[0], y, align: 'center', box: textBox(end[0], y, w, h, 'center') };
      }
    }
    if (sym.pinNumbers !== 'hidden' && pin.number) {
      const w = textW(pin.number, PIN_NUM_SIZE), h = PIN_NUM_SIZE * 1.2;
      const lead = Math.hypot(end[0] - at[0], end[1] - at[1]);
      const off = shape === 'inverted' || shape === 'inverted_clock' ? 4 : 0;
      if (pin.side === 'l' || pin.side === 'r') {
        const x = at[0] + dir[0] * Math.max(6, (lead - off) / 2), y = at[1] - 7;
        num = { x, y, align: 'center', box: textBox(x, y, w, h, 'center') };
      } else {
        const x = at[0] + 4, y = at[1] + dir[1] * Math.max(6, (lead - off) / 2);
        num = { x, y, align: 'left', box: textBox(x, y, w, h, 'left') };
      }
    }
    if (name) grow(bbox, name.box);
    if (num) grow(bbox, num.box);
    if (pin.role === 'nc') grow(bbox, [at[0] - 5, at[1] - 5, at[0] + 5, at[1] + 5]);
    if (shape !== 'line') grow(bbox, [end[0] - 8, end[1] - 8, end[0] + 8, end[1] + 8]);
    return { pin, at, end, dir, name, num };
  });
  let title: SymLayout['title'] = null;
  if (sym.title) {
    const x = (sym.titleAt ? sym.titleAt[0] * G : (body[0] + body[2]) / 2), y = (sym.titleAt ? sym.titleAt[1] * G : (body[1] + body[3]) / 2);
    const w = textW(sym.title, TITLE_SIZE, true), h = TITLE_SIZE * 1.2;
    title = { text: sym.title, x, y, box: textBox(x, y, w, h, 'center') };
    grow(bbox, title.box);
  }
  for (const g of sym.graphics || []) { const b = graphicBox(g); if (b) grow(bbox, b); }
  const out: SymLayout = { sym, body, pins, title, bbox };
  layouts.set(sym, out);
  return out;
}

/* ------------------------------------------------------------ audit */
export interface SymAudit { errors: string[]; warnings: string[] }
const isNum = (v: unknown) => typeof v === 'number' && isFinite(v);
const isPair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);
const overlap = (a: Rect, b: Rect) => a[0] < b[2] - 0.5 && a[2] > b[0] + 0.5 && a[1] < b[3] - 0.5 && a[3] > b[1] + 0.5;
const inside = (a: Rect, b: Rect, tol = 0.75) => a[0] >= b[0] - tol && a[1] >= b[1] - tol && a[2] <= b[2] + tol && a[3] <= b[3] + tol;

/**
 * Check a symbol against docs/SYMBOL_FORMAT.md. Errors make the symbol unusable (create_symbol rejects it);
 * warnings are layout problems the symbol editor shows live. Every message names the JSON path.
 */
export function auditSymbol(raw: any, packagePins?: string[]): SymAudit {
  const errors: string[] = [], warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { errors: ['symbol: expected a JSON object'], warnings };
  const sym = raw as SymbolDoc;
  if (typeof sym.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(sym.id)) errors.push(`id: ${JSON.stringify(sym.id)} is not a valid symbol id. Use lowercase letters, digits, ".", "_" and "-" (e.g. "lm5116")`);
  if (sym.bssym !== undefined && sym.bssym !== 1) errors.push(`bssym: version ${JSON.stringify(sym.bssym)} is not supported. This reader handles 1`);
  const b = sym.body;
  const bodyOk = Array.isArray(b) && b.length === 4 && b.every(isNum) && b[2] > b[0] && b[3] > b[1];
  if (!bodyOk) errors.push(`body: expected [x0, y0, x1, y1] in grid units with x1 > x0 and y1 > y0, got ${JSON.stringify(b)}`);
  if (!Array.isArray(sym.pins) || !sym.pins.length) { errors.push('pins: missing. A symbol needs at least one pin'); return { errors, warnings }; }
  const nums = new Map<string, number>(), spots = new Map<string, number>();
  sym.pins.forEach((p, i) => {
    const at = `pins[${i}]${p && typeof p.name === 'string' && p.name ? ` "${p.name}"` : ''}`;
    if (!p || typeof p !== 'object') { errors.push(`pins[${i}]: expected an object`); return; }
    if (typeof p.name !== 'string') errors.push(`${at}.name: missing. Every pin needs a name (use "" only for unnamed passive pins)`);
    if (typeof p.number !== 'string' || !p.number) errors.push(`${at}.number: missing. Every pin needs its package pin number as a string ("1", "A1")`);
    else {
      if (nums.has(p.number)) errors.push(`${at}.number: duplicate pin number "${p.number}" (also pins[${nums.get(p.number)}])`);
      nums.set(p.number, i);
      if (packagePins && packagePins.length && !packagePins.includes(p.number)) errors.push(`${at}.number: "${p.number}" is not a package pin. Package pins are ${packagePins.join(', ')}`);
    }
    if (!isPair(p.at)) { errors.push(`${at}.at: expected [x, y] in grid units, got ${JSON.stringify(p.at)}`); return; }
    if (!Number.isInteger(p.at[0]) || !Number.isInteger(p.at[1])) errors.push(`${at}.at: [${p.at[0]}, ${p.at[1]}] is off the 20 px grid. Pin positions must be whole grid units`);
    const k = p.at[0] + ',' + p.at[1];
    if (spots.has(k)) errors.push(`${at}.at: [${p.at[0]}, ${p.at[1]}] is already used by pins[${spots.get(k)}]. Two pins cannot share a point`);
    spots.set(k, i);
    if (!['l', 'r', 't', 'b'].includes(p.side)) errors.push(`${at}.side: ${JSON.stringify(p.side)} is not a side. Use "l", "r", "t" or "b"`);
    if (p.role !== undefined && !(PIN_ROLES as readonly string[]).includes(p.role)) errors.push(`${at}.role: ${JSON.stringify(p.role)} is not a pin role. Use one of ${PIN_ROLES.join(', ')}`);
    if (p.shape !== undefined && !(PIN_SHAPES as readonly string[]).includes(p.shape)) errors.push(`${at}.shape: ${JSON.stringify(p.shape)} is not a pin shape. Use one of ${PIN_SHAPES.join(', ')}`);
    if (p.length !== undefined && (!isNum(p.length) || p.length < 0)) errors.push(`${at}.length: expected a number of grid units ≥ 0, got ${JSON.stringify(p.length)}`);
    if (bodyOk && ['l', 'r', 't', 'b'].includes(p.side)) {
      const [x0, y0, x1, y1] = b;
      const [x, y] = p.at;
      const outside = p.side === 'l' ? x <= x0 : p.side === 'r' ? x >= x1 : p.side === 't' ? y <= y0 : y >= y1;
      const along = p.side === 'l' || p.side === 'r' ? y >= y0 && y <= y1 : x >= x0 && x <= x1;
      const sideName = { l: 'left', r: 'right', t: 'top', b: 'bottom' }[p.side];
      if (!outside || !along) errors.push(`${at}.at: [${x}, ${y}] is not on the ${sideName} side of the body ${JSON.stringify(b)}. A ${sideName} pin needs ${p.side === 'l' ? `x ≤ ${x0} and ${y0} ≤ y ≤ ${y1}` : p.side === 'r' ? `x ≥ ${x1} and ${y0} ≤ y ≤ ${y1}` : p.side === 't' ? `y ≤ ${y0} and ${x0} ≤ x ≤ ${x1}` : `y ≥ ${y1} and ${x0} ≤ x ≤ ${x1}`}`);
      else if (p.length === undefined && (p.side === 'l' ? x === x0 : p.side === 'r' ? x === x1 : p.side === 't' ? y === y0 : y === y1)) warnings.push(`${at}: the pin sits on the body edge, so it has no lead. Move it one grid unit out`);
    }
  });
  if (errors.length || !bodyOk) return { errors, warnings };
  const gs = sym.graphics;
  if (gs !== undefined && !Array.isArray(gs)) { errors.push('graphics: expected an array'); return { errors, warnings }; }
  (gs || []).forEach((g: any, i) => {
    const at = `graphics[${i}]`;
    if (!g || typeof g !== 'object') { errors.push(`${at}: expected an object`); return; }
    if (g.fill !== undefined && g.fill !== 'none' && g.fill !== false) errors.push(`${at}.fill: ${JSON.stringify(g.fill)} is not allowed. Symbols are outline only (fill "none")`);
    const need = (k: string, ok: boolean, what: string) => { if (!ok) errors.push(`${at}.${k}: expected ${what}, got ${JSON.stringify(g[k])}`); };
    switch (g.kind) {
      case 'line': case 'rect': need('at', isPair(g.at), '[x, y]'); need('to', isPair(g.to), '[x, y]'); break;
      case 'polyline': need('pts', Array.isArray(g.pts) && g.pts.length >= 2 && g.pts.every(isPair), 'at least two [x, y] points'); break;
      case 'circle': need('at', isPair(g.at), '[x, y]'); need('r', isNum(g.r) && g.r > 0, 'a radius > 0 in grid units'); break;
      case 'arc': need('at', isPair(g.at), '[x, y]'); need('r', isNum(g.r) && g.r > 0, 'a radius > 0'); need('start', isNum(g.start), 'an angle in degrees'); need('end', isNum(g.end), 'an angle in degrees'); break;
      case 'text': need('at', isPair(g.at), '[x, y]'); need('text', typeof g.text === 'string' && g.text.length > 0, 'a non-empty string'); break;
      default: errors.push(`${at}.kind: ${JSON.stringify(g.kind)} is not a graphic kind. Use line, polyline, rect, circle, arc or text`);
    }
    if (g.width !== undefined && !(isNum(g.width) && g.width > 0 && g.width <= 4)) errors.push(`${at}.width: stroke width ${JSON.stringify(g.width)} px is outside 0 to 4`);
    if (g.kind === 'text') {
      if (g.size !== undefined && !(isNum(g.size) && g.size > 0 && g.size <= 4)) errors.push(`${at}.size: text size ${JSON.stringify(g.size)} is not a number of grid units from 0 to 4`);
      if (g.weight !== undefined && !(isNum(g.weight) && g.weight >= 100 && g.weight <= 900)) errors.push(`${at}.weight: font weight ${JSON.stringify(g.weight)} is not a number from 100 to 900`);
      if (g.align !== undefined && !['left', 'center', 'right'].includes(g.align)) errors.push(`${at}.align: ${JSON.stringify(g.align)} is not left, center or right`);
    }
  });
  if (sym.labels?.ref && !isPair(sym.labels.ref.at)) errors.push(`labels.ref.at: expected [x, y], got ${JSON.stringify(sym.labels.ref.at)}`);
  if (sym.variants !== undefined && (typeof sym.variants !== 'object' || Array.isArray(sym.variants))) errors.push('variants: expected an object that maps variant ids to overrides');
  if (errors.length) return { errors, warnings };
  // layout: nothing painted outside the body box (except pin numbers and pin marks, which sit on the leads)
  const L = symLayout(sym);
  const bodyPx = L.body;
  (gs || []).forEach((g, i) => {
    const r = graphicBox(g);
    if (r && !inside(r, bodyPx, 1.25)) warnings.push(`graphics[${i}] (${g.kind}) is drawn outside the body box ${JSON.stringify(sym.body)}. Grow the body or move the drawing`);
  });
  const named: { what: string; box: Rect }[] = [];
  L.pins.forEach((pl, i) => {
    if (!pl.name) return;
    const what = `pin name "${pl.pin.name}" (pins[${i}])`;
    if (!inside(pl.name.box, bodyPx)) warnings.push(`${what} does not fit inside the body. Widen the body or shorten the name`);
    named.push({ what, box: pl.name.box });
  });
  if (L.title) { if (!inside(L.title.box, bodyPx)) warnings.push(`title "${L.title.text}" does not fit inside the body`); named.push({ what: `title "${L.title.text}"`, box: L.title.box }); }
  (gs || []).forEach((g, i) => { if (g.kind === 'text') named.push({ what: `text "${g.text}" (graphics[${i}])`, box: graphicBox(g)! }); });
  for (let i = 0; i < named.length; i++) for (let j = i + 1; j < named.length; j++)
    if (overlap(named[i].box, named[j].box)) warnings.push(`${named[i].what} overlaps ${named[j].what}. Move one of them or space the pins further apart`);
  const numbers = L.pins.filter(p => p.num);
  for (let i = 0; i < numbers.length; i++) for (let j = i + 1; j < numbers.length; j++)
    if (overlap(numbers[i].num!.box, numbers[j].num!.box)) warnings.push(`pin numbers "${numbers[i].pin.number}" and "${numbers[j].pin.number}" overlap. Space the pins further apart`);
  return { errors, warnings };
}

/* ------------------------------------------------------------ SymDef */
export interface PinMap {
  /** symbol pin index per device pin (device order) */
  main: number[];
  /** extra symbol pins tied to a device pin: [symbol pin index, device pin index] */
  aux: [number, number][];
}

/** Local pins (grid) of the device pins, in device order. */
export function mainPinsGrid(sym: SymbolDoc, map: PinMap): Pt[] { return map.main.map(i => [sym.pins[i].at[0], sym.pins[i].at[1]] as Pt); }

function strokeG(pen: Pen, g: SymGraphic, style: Style) {
  const P = (q: [number, number]) => [q[0] * G, q[1] * G] as const;
  const w = (g as any).width ?? 2, dash = (g as any).dash ? [4, 3] : undefined;
  pen.begin();
  switch (g.kind) {
    case 'line': { const a = P(g.at), b = P(g.to); pen.M(a[0], a[1]); pen.L(b[0], b[1]); break; }
    case 'rect': { const a = P(g.at), b = P(g.to); pen.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])); break; }
    case 'polyline': { g.pts.forEach((q, k) => { const p = P(q); if (k) pen.L(p[0], p[1]); else pen.M(p[0], p[1]); }); if (g.closed) pen.Z(); break; }
    case 'circle': { const c = P(g.at); pen.circle(c[0], c[1], g.r * G); break; }
    case 'arc': { const c = P(g.at); pen.A(c[0], c[1], g.r * G, (g.start * Math.PI) / 180, (g.end * Math.PI) / 180); break; }
    case 'text': {
      pen.text(g.text, g.at[0] * G, g.at[1] * G, { size: (Number(g.size) || 0.5) * G, weight: Math.min(900, Math.max(100, Number(g.weight) || 500)), align: g.align === 'left' || g.align === 'right' ? g.align : 'center', style: g.style === 'value' ? 'value' : 'label', centerM: g.centerM === true });
      return;
    }
  }
  pen.stroke(style, w, dash);
}

/**
 * 根据符号文档和器件引脚映射构建自定义符号的绘制定义。
 *
 * 背景：导入或用户绘制的逻辑符号可能包含反相圆圈、时钟输入和未使用引脚。
 * 引脚的外侧坐标与方向由 symLayout 统一计算；本函数只映射器件引脚编号，
 * 不改变符号文档中的图形、引脚名称、编号或电气连接。已映射引线、未使用
 * 普通引线、反相圆圈和时钟标记统一使用 2 px，避免与矩形主体线宽不一致。
 *
 * @param sym 符号文档，包含图形、引脚、主体和标题等本地坐标数据。
 * @param map 器件引脚映射；main 与 aux 将符号引脚序号映射到器件引脚序号。
 * @returns 可供 drawSymbol 使用的 SymDef，包括引线、包围盒和主体绘制函数。
 * @throws 符号布局数据损坏时可能由 symLayout 抛出异常；正常文档在加载时已完成校验或规范化。
 * @example
 * const def = userSymDef(logicSymbolDoc, { main: [0, 1, 2], aux: [] });
 * drawSymbol(pen, def, state);
 */
export function userSymDef(sym: SymbolDoc, map: PinMap): SymDef {
  const L = symLayout(sym);
  const devOf = new Map<number, number>();
  map.main.forEach((si, k) => devOf.set(si, k));
  for (const [si, k] of map.aux) devOf.set(si, k);
  const leadPts = (pl: PinLayout): Pt[] => {
    const sh = pl.pin.shape;
    // an inversion bubble sits at the body edge: the lead stops at the bubble
    const back = sh === 'inverted' || sh === 'inverted_clock' ? 8 : 0;
    return [pl.at, [pl.end[0] - pl.dir[0] * back, pl.end[1] - pl.dir[1] * back]];
  };
  return {
    leadWidth: 2,
    leads: () => {
      const out: Lead[] = [];
      L.pins.forEach((pl, si) => { const k = devOf.get(si); if (k !== undefined) out.push({ pin: k, pts: leadPts(pl) }); });
      return out;
    },
    bbox: () => [L.bbox[0], L.bbox[1], L.bbox[2], L.bbox[3]],
    draw(pen: Pen, _s: SymState) {
      if (sym.graphics) for (const g of sym.graphics) strokeG(pen, g, 'body');
      else { const [x0, y0, x1, y1] = L.body; pen.begin(); pen.rect(x0, y0, x1 - x0, y1 - y0); pen.stroke('body', 2); }
      L.pins.forEach((pl, si) => {
        const mapped = devOf.has(si);
        const [ax, ay] = pl.at;
        if (!mapped) {
          // pins the model does not use: grey lead; no-connect pins get an X instead of a connection point
          const pts = leadPts(pl);
          pen.begin(); pen.M(pts[0][0], pts[0][1]); pen.L(pts[1][0], pts[1][1]); pen.stroke('label', pl.pin.role === 'nc' ? 1.5 : 2);
          if (pl.pin.role === 'nc') { pen.begin(); pen.M(ax - 4, ay - 4); pen.L(ax + 4, ay + 4); pen.M(ax + 4, ay - 4); pen.L(ax - 4, ay + 4); pen.stroke('label', 1.5); }
        }
        const sh = pl.pin.shape;
        if (sh === 'inverted' || sh === 'inverted_clock') { pen.begin(); pen.circle(pl.end[0] - pl.dir[0] * 4, pl.end[1] - pl.dir[1] * 4, 4); pen.stroke('body', 2); }
        if (sh === 'clock' || sh === 'inverted_clock') {
          const [ex, ey] = pl.end, [dx, dy] = pl.dir, px = -dy, py = dx;
          pen.begin(); pen.M(ex + px * 5, ey + py * 5); pen.L(ex + dx * 7, ey + dy * 7); pen.L(ex - px * 5, ey - py * 5); pen.stroke('body', 2);
        }
        if (pl.name) pen.text(pl.pin.name, pl.name.x, pl.name.y, { size: PIN_NAME_SIZE, weight: 500, align: pl.name.align, style: 'label', along: true });
        if (pl.num) pen.text(pl.pin.number, pl.num.x, pl.num.y, { size: PIN_NUM_SIZE, weight: 500, align: pl.num.align, style: 'label', along: true });
      });
      if (L.title) pen.text(L.title.text, L.title.x, L.title.y, { size: TITLE_SIZE, weight: 700, style: 'value' });
    },
  };
}

/* ------------------------------------------------------------ registry */
const registry = new Map<string, SymbolDoc>();
let active: Record<string, SymbolDoc> | undefined;
/** Symbols embedded in the document being processed take precedence over the library registry. */
export function useDocSymbols(d: object | null | undefined) {
  const s = d && (d as any).symbols;
  active = s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, SymbolDoc>) : undefined;
}
export function findSymbol(id: string): SymbolDoc | undefined { return active?.[id] || registry.get(id); }
/** Register a symbol for every document (user library, built-in library, symbols embedded in opened files). */
export function registerSymbol(sym: SymbolDoc, override = true) { if (override || !registry.has(sym.id)) registry.set(sym.id, sym); }
export function registeredSymbols(): SymbolDoc[] { return [...registry.values()]; }

/* ------------------------------------------------------------ parts */
const norm = (s: string) => s.toLowerCase().replace(/−/g, '-').replace(/\s+/g, '');

/** Device pin -> symbol pin mapping for a part: `symPins` (device order, numbers or lists of numbers), else by name, else by order. */
export function pinMapFor(sym: SymbolDoc, devNames: string[], symPins?: unknown): PinMap | string {
  const byNum = new Map(sym.pins.map((p, i) => [p.number, i]));
  if (Array.isArray(symPins)) {
    if (symPins.length !== devNames.length) return `symPins has ${symPins.length} entries but the device has ${devNames.length} pins (${devNames.join(', ')})`;
    const main: number[] = [], aux: [number, number][] = [];
    for (let k = 0; k < symPins.length; k++) {
      const list = (Array.isArray(symPins[k]) ? symPins[k] : [symPins[k]]).map(String);
      if (!list.length) return `symPins[${k}] (${devNames[k]}) is empty. Give at least one symbol pin number`;
      for (let j = 0; j < list.length; j++) {
        const i = byNum.get(list[j]);
        if (i === undefined) return `symPins[${k}] (${devNames[k]}): symbol "${sym.id}" has no pin number "${list[j]}"; its pins are ${sym.pins.map(p => p.number).join(', ')}`;
        if (j === 0) main.push(i); else aux.push([i, k]);
      }
    }
    return { main, aux };
  }
  const byName = new Map<string, number>();
  sym.pins.forEach((p, i) => { const n = norm(p.name); if (!byName.has(n)) byName.set(n, i); });
  const named = devNames.map(n => byName.get(norm(n)));
  if (named.every(i => i !== undefined) && new Set(named).size === named.length) return { main: named as number[], aux: [] };
  const usable = sym.pins.map((p, i) => (p.role === 'nc' ? -1 : i)).filter(i => i >= 0);
  if (usable.length === devNames.length) return { main: usable, aux: [] };
  return `symbol "${sym.id}" pins (${sym.pins.map(p => p.name || p.number).join(', ')}) do not match the device pins (${devNames.join(', ')}); set "symPins" to list the symbol pin number of each device pin`;
}

interface Resolved { sym: SymbolDoc; map: PinMap; def: SymDef; local: Pt[] }
const defCache = new WeakMap<SymbolDoc, Map<string, Resolved | string>>();
/** Symbol of a part that carries "symbol": "<id>" (null for built-in symbols, an error string when it cannot be used). */
export function resolvePartSymbol(part: { symbol?: unknown; symVariant?: unknown; symPins?: unknown }, devNames: string[]): Resolved | string | null {
  if (typeof part.symbol !== 'string' || !part.symbol) return null;
  const base = findSymbol(part.symbol);
  if (!base) return `symbol "${part.symbol}" is not defined. Add it with {"op": "create_symbol"} or embed it under "symbols"`;
  let m = defCache.get(base);
  if (!m) defCache.set(base, m = new Map());
  const key = String(part.symVariant ?? '') + '|' + JSON.stringify(part.symPins ?? null) + '|' + devNames.join(',');
  const hit = m.get(key);
  if (hit) return hit;
  const sym = symbolVariant(base, typeof part.symVariant === 'string' ? part.symVariant : undefined);
  const map = pinMapFor(sym, devNames, part.symPins);
  const r: Resolved | string = typeof map === 'string' ? map : { sym, map, def: userSymDef(sym, map), local: mainPinsGrid(sym, map) };
  m.set(key, r);
  return r;
}

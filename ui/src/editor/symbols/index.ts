// Symbol library: one SymDef per type (families in this folder), the generic IC box for pin-table types,
// a fallback box for unknown types, and an SVG renderer of the same drawings (library tiles).
import type { Pt } from '../../engine/types';
import { CATALOG } from './catalog';
import { SvgPen, type Pen } from './pen';
import type { SymDef, SymState } from './types';
import { passive } from './passive';
import { sources } from './sources';
import { semis } from './semis';
import { analog } from './analog';
import { digital } from './digital';
import { icSymbol } from './ic';
import { xfmrWdg } from './xfmr-draw';

export * from './catalog';
export type { SymDef, SymState, Lead } from './types';
export { CanvasPen, SvgPen, type Pen, type Style, type CanvasTheme } from './pen';
export { ledRgb } from './semis';
export { icLayout, textW, type IcSpec, type IcPin } from './iclayout';
export { DUTY_TYPES } from './ic';

/** Optional drawings for extension types (AG7: ui/src/editor/symbols/ext-draw.ts exporting EXT_DRAW). Missing file = empty. */
const EXT_DRAW_MOD = import.meta.glob('./ext-draw.ts', { eager: true }) as Record<string, any>;
const EXT_DRAW: Record<string, SymDef> = (Object.values(EXT_DRAW_MOD)[0] as any)?.EXT_DRAW || {};
const DEFS: Record<string, SymDef> = { ...passive, xfmr_wdg: xfmrWdg, ...sources, ...semis, ...analog, ...digital, ...EXT_DRAW };

/** Fallback for unknown types: a box spanning the pins with the type name. */
export const fallbackSymbol: SymDef = {
  leads: s => {
    const [x0, y0, x1, y1] = fallbackBox(s);
    return s.pins.map((p, k) => ({ pin: k, pts: [p, [Math.max(x0, Math.min(x1, p[0])), Math.max(y0, Math.min(y1, p[1]))] as Pt] }));
  },
  bbox: s => fallbackBox(s),
  draw(pen, s) {
    const [x0, y0, x1, y1] = fallbackBox(s);
    pen.begin(); pen.rect(x0, y0, x1 - x0, y1 - y0); pen.stroke('body', 1.5, [4, 3]);
    pen.text(s.type, (x0 + x1) / 2, (y0 + y1) / 2, { size: 10, weight: 600, style: 'value' });
  },
};
function fallbackBox(s: SymState): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of s.pins) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  if (!isFinite(x0)) return [-20, -20, 20, 20];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const hw = Math.max(20, (x1 - x0) / 2 - 10), hh = Math.max(14, (y1 - y0) / 2 - 10);
  return [cx - hw, cy - hh, cx + hw, cy + hh];
}

export function symbolDef(type: string): SymDef {
  const d = DEFS[type];
  if (d) return d;
  if (CATALOG[type]?.ic) return icSymbol;
  if (CATALOG[type]?.twoPin) return twoPinBox;
  if (CATALOG[type]) return fixedBox;
  return fallbackSymbol;
}

/** Two-pin type without its own drawing: a small labelled box. */
export const twoPinBox: SymDef = {
  body: 36, half: 9,
  draw(pen, s) {
    pen.begin(); pen.rect(-18, -9, 36, 18); pen.stroke('body', 2);
    pen.text(s.type.slice(0, 6).toUpperCase(), 0, 0, { size: 8, weight: 700, style: 'value' });
  },
};
/** Fixed-pin type without its own drawing: a box inside the pin ring with orthogonal leads.
 * Pins on the top / bottom rows get vertical leads, pins on the left / right columns horizontal ones. */
function fixedBoxLayout(s: SymState): { box: [number, number, number, number]; ends: Pt[] } {
  const P = s.pins;
  if (!P.length) return { box: [-20, -20, 20, 20], ends: [] };
  const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const side = P.map(p => (p[1] === minY && maxY - minY >= 40 ? 't' : p[1] === maxY && maxY - minY >= 40 ? 'b' : p[0] === minX ? 'l' : p[0] === maxX ? 'r' : 'i'));
  let x0 = minX + 20, x1 = maxX - 20, y0 = minY + 20, y1 = maxY - 20;
  P.forEach((p, k) => { if (side[k] === 't' || side[k] === 'b') { x0 = Math.min(x0, p[0] - 10); x1 = Math.max(x1, p[0] + 10); } else if (side[k] !== 'i') { y0 = Math.min(y0, p[1] - 10); y1 = Math.max(y1, p[1] + 10); } });
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  if (x1 - x0 < 30) { x0 = Math.min(x0, cx - 15); x1 = Math.max(x1, cx + 15); }
  if (y1 - y0 < 24) { y0 = Math.min(y0, cy - 12); y1 = Math.max(y1, cy + 12); }
  const ends = P.map((p, k) => (side[k] === 't' ? [p[0], y0] : side[k] === 'b' ? [p[0], y1] : side[k] === 'l' ? [x0, p[1]] : side[k] === 'r' ? [x1, p[1]] : [p[0], p[1]]) as Pt);
  return { box: [x0, y0, x1, y1], ends };
}
export const fixedBox: SymDef = {
  leads: s => { const L = fixedBoxLayout(s); return s.pins.map((p, k) => ({ pin: k, pts: [p, L.ends[k]] })); },
  bbox: s => fixedBoxLayout(s).box,
  draw(pen, s) {
    const [x0, y0, x1, y1] = fixedBoxLayout(s).box;
    pen.begin(); pen.rect(x0, y0, x1 - x0, y1 - y0); pen.stroke('body', 2);
    pen.text(s.type.toUpperCase().slice(0, 10), (x0 + x1) / 2, (y0 + y1) / 2, { size: 10, weight: 700, style: 'value' });
  },
};

export function isTwoPin(type: string): boolean { return !!CATALOG[type]?.twoPin; }

/** Local bounding box (px) of the body; two-pin parts use body/half. */
export function symbolBBox(def: SymDef, s: SymState): [number, number, number, number] {
  // +2 px: half of the widest stroke, so the box covers every painted pixel (checked by dev.html?bboxaudit=1)
  const m = 2;
  let r: [number, number, number, number];
  if (def.body !== undefined) {
    if (def.box) r = def.box(s);
    else { const h = def.half ?? 10, b = Math.min(def.body, s.len) / 2; r = [-b, -h, b, h]; }
  } else r = def.bbox ? def.bbox(s) : [-20, -20, 20, 20];
  return [r[0] - m, r[1] - m, r[2] + m, r[3] + m];
}

/**
 * 按器件定义绘制引脚引线和符号主体。
 *
 * 背景：两端器件的引脚可能被用户拉伸，引线必须从 s.pins 对应的 ±s.len/2
 * 延伸到主体边缘；弧形电容板、变容二极管附加电容板等图形的实际连接位置
 * 并不总等于 ±body/2，因此允许通过 def.leadEnds 单独指定主体侧终点。
 * 本函数只向 Pen 追加路径，不修改引脚、参数、仿真状态或文档，也不直接访问文件。
 *
 * @param pen 画布或 SVG 画笔；颜色 0..n-1 表示各引脚的电气颜色。
 * @param def 器件绘制定义；body 存在时按两端器件处理，否则使用 leads。
 * @param s 当前符号状态，len 为两端引脚间距（px），pins 为本地坐标（px）。
 * @returns 无返回值；调用完成后所有引线路径和 def.draw 的主体路径均已写入 pen。
 * @throws 本函数不主动捕获或抛出异常；若自定义 leads/draw 读取缺失状态，
 *         可能按对应函数的约定抛出 TypeError，正常器件由 catalog 保证状态完整。
 * @example
 * const pen = new SvgPen(0.7);
 * const state = canonicalState('cap', 'polarized');
 * drawSymbol(pen, symbolDef('cap'), state);
 */
export function drawSymbol(pen: Pen, def: SymDef, s: SymState) {
  if (def.body !== undefined) {
    const h = s.len / 2, b = Math.min(def.body, s.len) / 2;
    const [leftEnd, rightStart] = def.leadEnds?.(s) ?? [-b, b];
    const x0 = Math.max(-h, Math.min(h, leftEnd));
    const x1 = Math.max(-h, Math.min(h, rightStart));
    if (x0 > -h) {
      pen.begin(); pen.M(-h, 0); pen.L(x0, 0); pen.stroke(0, def.leadWidth);
    }
    if (x1 < h) {
      pen.begin(); pen.M(x1, 0); pen.L(h, 0); pen.stroke(1, def.leadWidth);
    }
  } else if (def.leads) {
    for (const l of def.leads(s)) {
      if (!l.pts[0]) continue;
      pen.begin(); pen.M(l.pts[0][0], l.pts[0][1]);
      for (let k = 1; k < l.pts.length; k++) pen.L(l.pts[k][0], l.pts[k][1]);
      pen.stroke(l.style ?? l.pin, def.leadWidth);
    }
  }
  def.draw(pen, s);
}

/** Canonical symbol state for a type (library tiles, placement ghost). */
export function canonicalState(type: string, variant?: string, params?: Record<string, any>): SymState {
  const info = CATALOG[type];
  const p = { ...(info?.params || {}), ...(variant && info?.variantParams?.[variant] || {}), ...(params || {}) };
  if (info?.twoPin) {
    const def = symbolDef(type);
    const len = (def.body || 20) + 16;
    return { type, variant, p, len, pins: [[-len / 2, 0], [len / 2, 0]] };
  }
  const pins = (info ? info.pins(variant, p) : [[-2, 0], [2, 0]]).map(q => [q[0] * 20, q[1] * 20] as Pt);
  return { type, variant, p, len: 0, pins };
}

/** SVG markup of a symbol (stroke/fill currentColor), sized to its content. AG3 uses it for library tiles. */
export function symbolSvg(type: string, variant?: string, opts: { params?: Record<string, any>; width?: number; height?: number; strokeScale?: number } = {}): string {
  const s = canonicalState(type, variant, opts.params);
  const def = symbolDef(type);
  const pen = new SvgPen(opts.strokeScale ?? 0.7);
  drawSymbol(pen, def, s);
  const bb = symbolBBox(def, s);
  let x0 = bb[0], y0 = bb[1], x1 = bb[2], y1 = bb[3];
  for (const p of s.pins) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  const pad = 3;
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  // 太阳能电池的光箭头画在符号框之外（箭尾到 y≈-38），缩略图要把它纳入 viewBox，否则库里看不到箭头；
  // 只扩缩略图，symbolBBox 不变，画布上的选择框仍按原框显示。
  if (type === 'solar') y0 = Math.min(y0, -41);
  const w = x1 - x0, h = y1 - y0;
  const size = (opts.width ? ` width="${opts.width}"` : '') + (opts.height ? ` height="${opts.height}"` : '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${w} ${h}"${size} fill="none" stroke="currentColor" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${pen.out.join('')}</svg>`;
}

/** Every type in the catalog with its variants (for library panels). */
export function allSymbols(): { type: string; variant?: string; name: string }[] {
  const out: { type: string; variant?: string; name: string }[] = [];
  for (const t of Object.values(CATALOG)) {
    if (t.variants) for (const v of t.variants) out.push({ type: t.type, variant: v.id, name: `${t.name} · ${v.name}` });
    else out.push({ type: t.type, name: t.name });
  }
  return out;
}

/* ------------------------------------------------------------ user / part symbols (docs/SYMBOL_FORMAT.md) */
export * from './usersym';
import { resolvePartSymbol, registerSymbol as _reg } from './usersym';
import { CATALOG as _CAT, fitOrient as _fit, xform as _xf, type Orient as _O } from './catalog';

/** Device pin names of a part (catalog order), or "1".."n" for unknown types. */
export function devicePinNames(part: { type: string; variant?: string; p?: Record<string, any>; pins?: Pt[] }): string[] {
  const info = _CAT[part.type];
  if (info) return info.pinNames(part.variant, { ...info.params, ...(part.p || {}) });
  return (part.pins || []).map((_, i) => String(i + 1));
}
/** Custom symbol of a part ("symbol": "<id>"): null for built-in drawings, a string when it cannot be used (exact reason). */
export function partSymbol(part: { type: string; variant?: string; p?: Record<string, any>; symbol?: unknown; symVariant?: unknown; symPins?: unknown; pins?: Pt[] }) {
  if (typeof part.symbol !== 'string' || !part.symbol) return null;
  return resolvePartSymbol(part, devicePinNames(part));
}
/** Default pins for a new part at `at` (custom symbol when the part has one). Throws with the exact reason when its symbol is unusable. */
export function placePartPins(part: { type: string; variant?: string; p?: Record<string, any>; symbol?: unknown; symVariant?: unknown; symPins?: unknown }, at: Pt, o: _O = { r: 0, m: false }): Pt[] {
  const us = partSymbol(part);
  if (typeof us === 'string') throw new Error(us);
  const local = us ? us.local : (_CAT[part.type] ? _CAT[part.type].pins(part.variant, { ..._CAT[part.type].params, ...(part.p || {}) }) : [[-2, 0], [2, 0]] as Pt[]);
  return local.map(p => { const t = _xf(o, p); return [t[0] + at[0], t[1] + at[1]] as Pt; });
}
/** Extra symbol pins tied to a device pin (several GND pins, exposed pad): [grid point, device pin index]. */
export function auxPinPoints(part: { type: string; variant?: string; p?: Record<string, any>; symbol?: unknown; symVariant?: unknown; symPins?: unknown; pins: Pt[] }): [Pt, number][] {
  if (typeof part.symbol !== 'string') return [];
  const us = partSymbol(part);
  if (!us || typeof us === 'string' || !us.map.aux.length) return [];
  const fit = _fit(us.local, part.pins);
  if (!fit) return [];
  return us.map.aux.map(([si, k]) => { const q = us.sym.pins[si].at; const t = _xf(fit.o, [q[0], q[1]]); return [[t[0] + fit.off[0], t[1] + fit.off[1]] as Pt, k]; });
}
/** Register every symbol embedded in a document (and its loaded child sheets) without overriding library symbols. */
export function registerDocSymbols(d: any) {
  const s = d?.symbols;
  if (s && typeof s === 'object' && !Array.isArray(s)) for (const [id, sym] of Object.entries(s)) if (sym && typeof sym === 'object') _reg({ ...(sym as any), id: (sym as any).id || id }, false);
  for (const sh of d?.sheets || []) if (sh?.doc) registerDocSymbols(sh.doc);
}

/** SVG markup of a custom symbol (library tiles, the symbol editor previews); same drawing as on the canvas. */
export function symbolDocSvg(sym: import('./usersym').SymbolDoc, opts: { width?: number; height?: number; strokeScale?: number } = {}): string {
  const { userSymDef: mk, symLayout: lay } = _us;
  const map = { main: sym.pins.map((_, i) => i).filter(i => sym.pins[i].role !== 'nc'), aux: [] as [number, number][] };
  const def = mk(sym, map);
  const s: SymState = { type: 'subckt', p: {}, len: 0, pins: map.main.map(i => [sym.pins[i].at[0] * 20, sym.pins[i].at[1] * 20] as Pt) };
  const pen = new SvgPen(opts.strokeScale ?? 0.7);
  drawSymbol(pen, def, s);
  const bb = lay(sym).bbox;
  let x0 = bb[0], y0 = bb[1], x1 = bb[2], y1 = bb[3];
  for (const p of sym.pins) { x0 = Math.min(x0, p.at[0] * 20); y0 = Math.min(y0, p.at[1] * 20); x1 = Math.max(x1, p.at[0] * 20); y1 = Math.max(y1, p.at[1] * 20); }
  const pad = 3; x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  const size = (opts.width ? ` width="${opts.width}"` : '') + (opts.height ? ` height="${opts.height}"` : '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${x1 - x0} ${y1 - y0}"${size} fill="none" stroke="currentColor" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${pen.out.join('')}</svg>`;
}
import * as _us from './usersym';

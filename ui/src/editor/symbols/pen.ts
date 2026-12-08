// Pen: one drawing API for symbols, two backends (Canvas2D for the live schematic, SVG for library tiles).
// Coordinates are local world px (20 px = 1 grid unit). Colours are semantic styles resolved by the backend.

/** Pin index -> that pin's voltage colour; 'body' symbol body; 'label' small text; 'value' strong text;
 *  {g:[i,j], ...} linear gradient between pin colours; {glow:k} LED glow at strength k (0..1). */
export type Style =
  | number
  | 'body' | 'label' | 'value' | 'accent'
  | { g: [number, number]; x0: number; y0: number; x1: number; y1: number }
  | { glow: number; color?: string };

export interface TextOpts {
  size?: number; weight?: number; align?: 'left' | 'center' | 'right'; style?: Style;
  /** true: the text runs along its pin or edge and turns with the symbol (read left to right or bottom to top). Left out:
   *  a glyph or short word of at most 3 characters inside a symbol (the J of a connector, + and -, TEC) stays upright at
   *  every turn and mirror; longer text still runs along the symbol. */
  along?: boolean;
  /** 仅用于圆圈中的大写 M：按实际墨迹而非字体排版框居中。Canvas 读取墨迹度量，
   *  SVG 对 Barlow 的 central 基线采用实测的 -0.05em 补偿；不影响其他文字。 */
  centerM?: boolean;
}

/** Does this text stay upright under a turn? (`TextOpts.along`) */
export const staysUpright = (s: string, o: TextOpts) => o.along === undefined ? [...s].length <= 3 : !o.along;

export interface Pen {
  begin(): void;
  M(x: number, y: number): void;
  L(x: number, y: number): void;
  Q(cx: number, cy: number, x: number, y: number): void;
  /** arc like CanvasRenderingContext2D.arc (angles in radians, y down) */
  A(cx: number, cy: number, r: number, a0: number, a1: number, ccw?: boolean): void;
  Z(): void;
  rect(x: number, y: number, w: number, h: number): void;
  circle(cx: number, cy: number, r: number): void;
  stroke(style: Style, width?: number, dash?: number[]): void;
  fill(style: Style): void;
  /** text kept readable (never upside down / mirrored) whatever the part orientation */
  text(s: string, x: number, y: number, o?: TextOpts): void;
  /** draw fn with the local frame re-aligned to the screen axes around (cx, cy) (glyphs that should stay upright) */
  upright(cx: number, cy: number, fn: () => void): void;
}

/* ------------------------------------------------------------ canvas */
export interface CanvasTheme {
  pin: (k: number) => string;
  body: string; label: string; value: string; accent: string;
  font: string;
  /** LED rgb "239, 68, 68" by colour name */
  led: (color?: string) => string;
  ghost?: string;
}

export class CanvasPen implements Pen {
  constructor(public ctx: CanvasRenderingContext2D, public th: CanvasTheme) {}
  begin() { this.ctx.beginPath(); }
  M(x: number, y: number) { this.ctx.moveTo(x, y); }
  L(x: number, y: number) { this.ctx.lineTo(x, y); }
  Q(cx: number, cy: number, x: number, y: number) { this.ctx.quadraticCurveTo(cx, cy, x, y); }
  A(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false) { this.ctx.arc(cx, cy, r, a0, a1, ccw); }
  Z() { this.ctx.closePath(); }
  rect(x: number, y: number, w: number, h: number) { this.ctx.rect(x, y, w, h); }
  circle(cx: number, cy: number, r: number) { this.ctx.moveTo(cx + r, cy); this.ctx.arc(cx, cy, r, 0, Math.PI * 2); }
  resolve(s: Style): string | CanvasGradient {
    const th = this.th;
    if (th.ghost) return typeof s === 'object' && 'glow' in s ? 'rgba(0,0,0,0)' : th.ghost;
    if (typeof s === 'number') return th.pin(s);
    if (s === 'body') return th.body;
    if (s === 'label') return th.label;
    if (s === 'value') return th.value;
    if (s === 'accent') return th.accent;
    if ('glow' in s) return `rgba(${th.led(s.color)}, ${s.glow})`;
    const ca = th.pin(s.g[0]), cb = th.pin(s.g[1]);
    if (ca === cb) return ca;
    const g = this.ctx.createLinearGradient(s.x0, s.y0, s.x1, s.y1);
    g.addColorStop(0, ca); g.addColorStop(1, cb);
    return g;
  }
  stroke(style: Style, width = 2, dash?: number[]) {
    const c = this.ctx;
    c.strokeStyle = this.resolve(style);
    c.lineWidth = width;
    if (dash) c.setLineDash(dash);
    c.stroke();
    if (dash) c.setLineDash([]);
  }
  fill(style: Style) { this.ctx.fillStyle = this.resolve(style); this.ctx.fill(); }
  upright(cx: number, cy: number, fn: () => void) {
    const c = this.ctx;
    const m = c.getTransform();
    const px = m.a * cx + m.c * cy + m.e, py = m.b * cx + m.d * cy + m.f;
    const sc = Math.hypot(m.a, m.b);
    c.save();
    c.setTransform(sc, 0, 0, sc, px, py);
    c.translate(-cx, -cy);
    fn();
    c.restore();
  }
  text(s: string, x: number, y: number, o: TextOpts = {}) {
    const c = this.ctx;
    const m = c.getTransform();
    const px = m.a * x + m.c * y + m.e, py = m.b * x + m.d * y + m.f;
    const sc = Math.hypot(m.a, m.b);
    let bx = m.a / sc, by = m.b / sc;
    let align = o.align || 'center';
    if (staysUpright(s, o)) {
      // upright whatever the turn or mirror; left / right is the side the turned symbol puts there
      if (bx < -1e-6) align = align === 'left' ? 'right' : align === 'right' ? 'left' : align;
      bx = 1; by = 0;
    } else
    // readable: baseline reads left->right, or bottom->top when vertical
    if (bx < -1e-6 || (Math.abs(bx) < 1e-6 && by > 0)) {
      bx = -bx; by = -by;
      align = align === 'left' ? 'right' : align === 'right' ? 'left' : align;
    }
    c.save();
    c.setTransform(bx * sc, by * sc, -by * sc, bx * sc, px, py);
    const size = o.size || 10;
    c.font = `${o.weight || 500} ${size}px ${this.th.font}`;
    c.textAlign = align;
    // M 的墨迹补偿直接相对 alphabetic 基线计算；其他文字继续使用 middle 排版框基线。
    c.textBaseline = o.centerM && s === 'M' ? 'alphabetic' : 'middle';
    c.fillStyle = this.resolve(o.style || 'label');
    let dx = 0, dy = 0;
    if (o.centerM && s === 'M') {
      // Left/Right 是对齐点到墨迹左、右缘的距离；Ascent/Descent 分别是基线到墨迹上、下缘的距离。
      const m = c.measureText(s);
      dx = (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2;
      dy = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    }
    c.fillText(s, dx, dy);
    c.restore();
  }
}

/* ------------------------------------------------------------ svg */
const f = (v: number) => (Math.round(v * 100) / 100).toString();
// symbol files are user data: text and quotes escaped, every attribute value a formatted number (a crafted
// `weight: "500\"/><image onerror=…"` in a .bssym used to break out of the attribute and run script)
const esc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d);

export class SvgPen implements Pen {
  out: string[] = [];
  d = '';
  cx = 0; cy = 0;
  /** stroke widths are scaled by this (library tiles look best at ~0.7) */
  constructor(public widthScale = 0.7) {}
  begin() { this.d = ''; }
  M(x: number, y: number) { this.d += `M${f(x)} ${f(y)}`; this.cx = x; this.cy = y; }
  L(x: number, y: number) { this.d += `L${f(x)} ${f(y)}`; this.cx = x; this.cy = y; }
  Q(cx: number, cy: number, x: number, y: number) { this.d += `Q${f(cx)} ${f(cy)} ${f(x)} ${f(y)}`; this.cx = x; this.cy = y; }
  A(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false) {
    let sweep = a1 - a0;
    if (!ccw && sweep < 0) sweep += Math.PI * 2;
    if (ccw && sweep > 0) sweep -= Math.PI * 2;
    const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
    this.d += this.d ? `L${f(x0)} ${f(y0)}` : `M${f(x0)} ${f(y0)}`;
    // split into <= 180 degree pieces
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / Math.PI - 1e-9));
    for (let k = 1; k <= n; k++) {
      const a = a0 + (sweep * k) / n;
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
      this.d += `A${f(r)} ${f(r)} 0 0 ${ccw ? 0 : 1} ${f(x)} ${f(y)}`;
      this.cx = x; this.cy = y;
    }
  }
  Z() { this.d += 'Z'; }
  rect(x: number, y: number, w: number, h: number) { this.d += `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`; }
  circle(cx: number, cy: number, r: number) { this.d += `M${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 1 ${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 1 ${f(cx + r)} ${f(cy)}`; }
  stroke(style: Style, width = 2, dash?: number[]) {
    if (!this.d) return;
    if (typeof style === 'object' && 'glow' in style) return;
    this.out.push(`<path d="${this.d}" stroke-width="${f(width * this.widthScale)}"${dash ? ` stroke-dasharray="${dash.map(x => f(num(x, 0))).join(' ')}"` : ''}/>`);
  }
  fill(style: Style) {
    if (!this.d) return;
    if (typeof style === 'object' && 'glow' in style) return;
    this.out.push(`<path d="${this.d}" fill="currentColor" stroke="none"/>`);
  }
  upright(_cx: number, _cy: number, fn: () => void) { fn(); }
  text(s: string, x: number, y: number, o: TextOpts = {}) {
    const anchor = o.align === 'left' ? 'start' : o.align === 'right' ? 'end' : 'middle';
    const size = num(o.size, 10) || 10;
    // Chromium 的 SVG central 基线使 Barlow 大写 M 的墨迹中心下移约 0.05em。
    const inkDy = o.centerM && s === 'M' ? -size * 0.05 : 0;
    this.out.push(`<text x="${f(x)}" y="${f(y + inkDy)}" text-anchor="${anchor}" dominant-baseline="central" font-family="Barlow, sans-serif" font-weight="${f(num(o.weight, 500))}" font-size="${f(size)}" fill="currentColor" stroke="none">${esc(s)}</text>`);
  }
}

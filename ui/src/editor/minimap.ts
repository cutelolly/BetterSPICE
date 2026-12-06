// Minimap overlay: the whole sheet (parts as boxes, wires as hairlines) with the visible area as a rectangle.
// Click or drag in it to move the view. Shown automatically on big sheets (more than AUTO_PARTS parts);
// `minimapVisible` (true / false / null = auto) is the shell's toggle. No hotkey (M is the MOSFET key).
import { signal, effect } from '@preact/signals';
import * as C from '../state/circuit';
import type { Editor } from './editor';
import type { Geometry } from './geometry';
import { locale, t } from '@/i18n';

/** true / false = the user's choice; null = automatic (shown when the sheet has more than AUTO_PARTS parts). */
export const minimapVisible = signal<boolean | null>(null);
export const AUTO_PARTS = 300;
const W = 200, H = 140, PAD = 6;

const STYLE = `
.bs-editor .bs-minimap { position: absolute; right: 10px; bottom: 10px; z-index: 6; background: var(--surface); border: 1px solid var(--rule);
  border-radius: var(--radius-surface); padding: 0; display: grid; }
.bs-editor .bs-minimap canvas { display: block; width: ${W}px; height: ${H}px; cursor: pointer; position: static; }
.bs-editor .bs-minimap .bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 3px 4px 3px 8px; border-top: 1px solid var(--rule);
  font: 500 11px var(--font-sans); color: var(--muted); white-space: nowrap; }
.bs-editor .bs-minimap button, .bs-editor .bs-maptoggle { border: 1px solid var(--rule); border-radius: var(--radius-pill); background: var(--surface); color: var(--muted);
  font: 600 11px var(--font-sans); padding: 2px 9px; cursor: pointer; white-space: nowrap; }
.bs-editor .bs-minimap button:hover, .bs-editor .bs-maptoggle:hover { color: var(--text); border-color: var(--muted); }
.bs-editor .bs-maptoggle { position: absolute; right: 10px; bottom: 10px; z-index: 6; }
`;

export class Minimap {
  el: HTMLDivElement;
  canvas: HTMLCanvasElement;
  toggle: HTMLButtonElement;
  info: HTMLSpanElement;
  cache = document.createElement('canvas');
  cacheGeo: Geometry | null = null;
  cacheTheme = '';
  /** world px -> minimap px */
  k = 1; x0 = 0; y0 = 0;
  dirty = true;
  shown = false;
  dispose: () => void;

  constructor(public ed: Editor) {
    if (!document.getElementById('bs-minimap-style')) { const st = document.createElement('style'); st.id = 'bs-minimap-style'; st.textContent = STYLE; document.head.appendChild(st); }
    this.el = document.createElement('div');
    this.el.className = 'bs-minimap';
    this.el.style.display = 'none';
    this.el.setAttribute('aria-label', t('overview.sheet'));
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', t('overview.canvasAria'));
    const bar = document.createElement('div'); bar.className = 'bar';
    this.info = document.createElement('span');
    const hide = document.createElement('button'); hide.textContent = t('overview.hide'); hide.title = t('overview.hideTip');
    hide.addEventListener('click', () => { minimapVisible.value = false; });
    bar.append(this.info, hide);
    this.el.append(this.canvas, bar);
    this.toggle = document.createElement('button');
    this.toggle.className = 'bs-maptoggle'; this.toggle.textContent = t('overview'); this.toggle.title = t('overview.show');
    this.toggle.addEventListener('click', () => { minimapVisible.value = true; });
    ed.host.append(this.el, this.toggle);
    let dragging = false;
    const go = (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect();
      const wx = (e.clientX - r.left - this.x0) / this.k, wy = (e.clientY - r.top - this.y0) / this.k;
      const s = this.ed.scale;
      this.ed.setView(s, wx / 20, wy / 20);
      this.ed.anim = null;
      this.ed.writeView(); this.ed.viewChanged();
    };
    this.canvas.addEventListener('pointerdown', e => { dragging = true; this.canvas.setPointerCapture(e.pointerId); go(e); e.stopPropagation(); });
    this.canvas.addEventListener('pointermove', e => { if (dragging) go(e); });
    this.canvas.addEventListener('pointerup', () => { dragging = false; });
    this.dispose = effect(() => {
      minimapVisible.value; C.doc.value;
      // 非 Preact 创建的 DOM 不会自动随 locale 重渲染，因此在这里同步总览文本。
      locale.value;
      this.el.setAttribute('aria-label', t('overview.sheet'));
      this.canvas.setAttribute('aria-label', t('overview.canvasAria'));
      hide.textContent = t('overview.hide');
      hide.title = t('overview.hideTip');
      this.toggle.textContent = t('overview');
      this.toggle.title = t('overview.show');
      this.dirty = true;
      this.ed.needDraw = true;
    });
  }
  mark() { this.dirty = true; }
  destroy() { this.dispose(); this.el.remove(); this.toggle.remove(); }

  visible(geo: Geometry): boolean {
    const v = minimapVisible.peek();
    return v === null ? geo.parts.length > AUTO_PARTS : v;
  }

  /** Called every editor frame; repaints only after a view or document change. */
  draw(geo: Geometry) {
    const show = this.visible(geo) && !!geo.bounds;
    if (show !== this.shown) { this.shown = show; this.el.style.display = show ? '' : 'none'; this.dirty = true; }
    this.toggle.style.display = show || geo.parts.length < 2 ? 'none' : '';
    if (!show || !this.dirty) return;
    this.dirty = false;
    const d = window.devicePixelRatio || 1, T = this.ed.theme;
    if (this.canvas.width !== Math.round(W * d)) { this.canvas.width = Math.round(W * d); this.canvas.height = Math.round(H * d); }
    const b = geo.bounds!;
    const bw = Math.max(40, b[2] - b[0]), bh = Math.max(40, b[3] - b[1]);
    this.k = Math.min((W - 2 * PAD) / bw, (H - 2 * PAD) / bh);
    this.x0 = (W - bw * this.k) / 2 - b[0] * this.k; this.y0 = (H - bh * this.k) / 2 - b[1] * this.k;
    const themeKey = T.body + T.label + T.bg;
    if (this.cacheGeo !== geo || this.cacheTheme !== themeKey) {
      // the sheet drawing is cached per geometry: view changes only redraw the rectangle
      this.cacheGeo = geo; this.cacheTheme = themeKey;
      const c = this.cache; c.width = this.canvas.width; c.height = this.canvas.height;
      const x = c.getContext('2d')!;
      x.setTransform(d * this.k, 0, 0, d * this.k, d * this.x0, d * this.y0);
      x.fillStyle = T.bg; x.fillRect(b[0] - PAD / this.k, b[1] - PAD / this.k, bw + (2 * PAD) / this.k + W / this.k, bh + (2 * PAD) / this.k + H / this.k);
      x.strokeStyle = T.label; x.lineWidth = 1 / (this.k * d); x.beginPath();
      for (const w of C.doc.peek().wires) { x.moveTo(w[0] * 20, w[1] * 20); x.lineTo(w[2] * 20, w[3] * 20); }
      x.stroke();
      x.fillStyle = T.body; x.beginPath();
      const min = 1.2 / (this.k * d);
      for (const g of geo.parts) { const r = g.box; x.rect(r[0], r[1], Math.max(min, r[2] - r[0]), Math.max(min, r[3] - r[1])); }
      x.fill();
    }
    const ctx = this.canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = T.bg; ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.cache.width > 0 && this.cache.height > 0) ctx.drawImage(this.cache, 0, 0); // drawImage of a 0-sized canvas throws
    // visible area
    const [vx0, vy0] = this.ed.toWorld(0, 0), [vx1, vy1] = this.ed.toWorld(this.ed.w, this.ed.h);
    const rx = (this.x0 + vx0 * this.k) * d, ry = (this.y0 + vy0 * this.k) * d, rw = (vx1 - vx0) * this.k * d, rh = (vy1 - vy0) * this.k * d;
    ctx.strokeStyle = T.sel; ctx.lineWidth = 1.5 * d;
    ctx.strokeRect(Math.max(1, rx), Math.max(1, ry), Math.min(rw, this.canvas.width - 2), Math.min(rh, this.canvas.height - 2));
    ctx.globalAlpha = 0.12; ctx.fillStyle = T.sel; ctx.fillRect(rx, ry, rw, rh); ctx.globalAlpha = 1;
    const n = geo.parts.length;
    this.info.textContent = `${n.toLocaleString()} part${n === 1 ? '' : 's'} · ${Math.round(this.ed.scale * 100)}%`;
  }
}

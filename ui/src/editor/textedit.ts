// In-place editor for text notes on the schematic: the text is typed right where it is drawn, in its own font, size,
// weight, alignment and colour, and follows pan and zoom while open. A small format bar (size, bold, alignment) sits by
// the box. Enter starts a new line, Ctrl+Enter or a click elsewhere finishes, Esc cancels. The whole edit (text and
// format) is one undo step; a note emptied and finished is removed (also one undo step).
import * as C from '../state/circuit';
import type { Pt } from '../engine/types';
import { G } from './geometry';
import { DEFAULT_TEXT } from './extras';
import { graphicId } from './docops';
import { stepSize, noteOps, type NoteFormat, type Align } from './noteops';
import { registerInline } from './inline';

/** What the editor offers this module: its view transform, canvas, theme ink and a redraw. */
export interface TextEditView {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  scale: number; ox: number; oy: number;
  /** ink of a plain note / of an explanatory note, and the canvas font family */
  textInk(): { text: string; explain: string; font: string; accent: string };
  markDirty(): void;
}

const STYLE = `
.bs-note-clip { position: absolute; z-index: 8; overflow: hidden; pointer-events: none; }
.bs-note-edit { position: absolute; left: 0; top: 0; z-index: 2; pointer-events: auto; transform-origin: 0 0; margin: 0; padding: 0; border: 0;
  background: transparent; resize: none; overflow: hidden; white-space: pre; outline: none; box-sizing: content-box;
  caret-color: var(--accent-text); }
.bs-note-edit::placeholder { color: var(--muted); opacity: .75; }
.bs-note-frame { position: absolute; left: 0; top: 0; z-index: 1; transform-origin: 0 0; box-sizing: border-box; pointer-events: none; border: 1px dashed var(--accent);
  border-radius: 2px; background: color-mix(in srgb, var(--sch-bg, #0D0D0D) 88%, transparent); }
.bs-note-bar { position: absolute; z-index: 9; display: flex; align-items: center; gap: 2px; padding: 3px; white-space: nowrap;
  background: var(--surface); border: 1px solid var(--rule); border-radius: var(--radius-surface, 2px);
  font: 500 12px var(--font-sans); color: var(--text); box-shadow: 0 2px 8px rgba(0,0,0,.35); }
.bs-note-bar button { height: 24px; min-width: 24px; padding: 0 6px; border: 1px solid transparent; border-radius: 2px;
  background: none; color: var(--text); font: 600 12px var(--font-sans); cursor: pointer; }
.bs-note-bar button:hover { border-color: var(--rule); background: var(--sch-bg, transparent); }
.bs-note-bar button.on { border-color: var(--accent); color: var(--accent-text); }
.bs-note-bar button.done { color: var(--accent-text); }
.bs-note-bar .sz { min-width: 34px; text-align: center; font-variant-numeric: tabular-nums; color: var(--muted); }
.bs-note-bar .sep { width: 1px; height: 18px; margin: 0 3px; background: var(--rule); }
.bs-note-bar .hint { padding: 0 6px 0 4px; font-size: 11px; color: var(--muted); }
`;

let view: TextEditView | null = null;
/** The editor registers itself so menu commands can open the note editor. */
export function setTextEditView(v: TextEditView) { view = v; }

/** Index of the note being edited in the open sheet (the canvas does not draw it while the editor shows it), or -1. */
let editingIdx = -1;
export function editingNote(): number { return editingIdx; }
let current: { finish: (commit: boolean) => void } | null = null;
export function noteEditorOpen(): boolean { return !!current; }

/** Open the in-place editor on note `index` of the open sheet, or on a new note at grid point `at`. */
export function openNoteEditor(target: { index: number } | { at: Pt }): boolean {
  const v = view;
  if (!v || !v.host.isConnected) return false;
  current?.finish(true);
  const doc = C.doc.peek();
  const idx = 'index' in target ? target.index : -1;
  const was = idx >= 0 ? (doc.graphics || [])[idx] ?? null : null;
  if (idx >= 0 && was?.kind !== 'text') return false;
  const at: Pt = was ? [was.at[0], was.at[1]] : ('at' in target ? [target.at[0], target.at[1]] : [0, 0]);
  const at0: Pt = [at[0], at[1]];
  if (!document.getElementById('bs-note-edit-style')) {
    const st = document.createElement('style'); st.id = 'bs-note-edit-style'; st.textContent = STYLE; document.head.appendChild(st);
  }
  const f: NoteFormat = {
    size: was && typeof was.size === 'number' && was.size > 0 ? was.size : DEFAULT_TEXT,
    bold: !!was?.bold,
    align: was?.align === 'center' || was?.align === 'right' ? was.align : 'left',
  };
  const angle = was && typeof was.angle === 'number' ? was.angle : 0;
  const ink = v.textInk();
  const colour = was && typeof was.color === 'string' ? was.color : was?.explain ? ink.explain : ink.text;

  const frame = document.createElement('div'); frame.className = 'bs-note-frame';
  const ta = document.createElement('textarea'); ta.className = 'bs-note-edit';
  ta.value = String(was?.text ?? ''); ta.spellcheck = false; ta.wrap = 'off'; ta.rows = 1;
  ta.placeholder = 'Type a note';
  ta.setAttribute('aria-label', idx >= 0 ? 'Edit text note' : 'New text note');
  ta.style.color = colour;
  const bar = document.createElement('div'); bar.className = 'bs-note-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Text note format');
  const btn = (label: string, title: string, fn: () => void, cls = '') => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = title; b.setAttribute('aria-label', title);
    if (cls) b.className = cls;
    // keep the caret in the text: a button press must not take the focus (that would finish the edit)
    b.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
    b.addEventListener('click', e => { e.preventDefault(); fn(); });
    return b;
  };
  const sep = () => { const s = document.createElement('span'); s.className = 'sep'; return s; };
  const sz = document.createElement('span'); sz.className = 'sz'; sz.title = 'Text height in grid squares';
  const smaller = btn('A−', 'Smaller text', () => { f.size = stepSize(f.size, -1); layout(); });
  const larger = btn('A+', 'Larger text', () => { f.size = stepSize(f.size, 1); layout(); });
  const bold = btn('B', 'Bold', () => { f.bold = !f.bold; layout(); });
  // a new alignment lines the text up inside its block and leaves the block where it is (the anchor moves to the block's
  // left edge, middle or right edge): centring a note used to throw it half its width to the left
  const frac = (x: number) => Math.round(x * 1000) / 1000;
  const al = (['left', 'center', 'right'] as Align[]).map(a => btn(a[0].toUpperCase(), `Align ${a}`, () => {
    if (a === f.align) return;
    const tw = textWidth() / G, pos = (k: Align) => (k === 'center' ? tw / 2 : k === 'right' ? tw : 0);
    at[0] = frac(at[0] - pos(f.align) + pos(a));
    f.align = a; layout();
  }));
  const hint = document.createElement('span'); hint.className = 'hint'; hint.textContent = 'Ctrl+Enter done · Esc cancel';
  const done = btn('Done', 'Finish (Ctrl+Enter)', () => finish(true), 'done');
  bar.append(smaller, sz, larger, sep(), bold, sep(), ...al, sep(), hint, done);
  // the box is clipped to the schematic: a long note near the edge does not spill over the side panels
  const clip = document.createElement('div'); clip.className = 'bs-note-clip';
  clip.append(frame, ta);
  v.host.append(clip, bar);

  const measure = document.createElement('canvas').getContext('2d')!;
  let lastKey = '';
  /** width of the widest line in world px, as the canvas draws it */
  function textWidth() {
    const h = Math.max(4, f.size * G);
    measure.font = `${f.bold ? 700 : 500} ${h}px ${ink.font}`;
    return Math.max(...(ta.value || ta.placeholder).split('\n').map(l => measure.measureText(l).width), h * 0.6);
  }
  /** place the box over the note, at the current view; the text lives in world px and the view scales it */
  function layout(force = true) {
    const s = v!.scale, h = Math.max(4, f.size * G), lh = h * 1.2;
    const font = `${f.bold ? 700 : 500} ${h}px ${ink.font}`;
    const lines = (ta.value || ta.placeholder).split('\n');
    measure.font = font;
    const tw = Math.max(...lines.map(l => measure.measureText(l).width), h * 0.6);
    const room = Math.max(2, h * 0.3); // room for the caret past the last letter
    const padL = f.align === 'right' ? room : f.align === 'center' ? room / 2 : 0, padR = room - padL;
    const w = tw + room;
    const cr = v!.canvas.getBoundingClientRect(), hr = v!.host.getBoundingClientRect();
    const offX = cr.left - hr.left, offY = cr.top - hr.top;
    const key = [s, v!.ox, v!.oy, offX, offY, cr.width, cr.height, w, lines.length, font, f.align, at[0]].join('|');
    if (!force && key === lastKey) return;
    lastKey = key;
    // anchor in screen px; the text's left edge relative to the anchor by alignment (as drawGraphics places it)
    Object.assign(clip.style, { left: offX + 'px', top: offY + 'px', width: cr.width + 'px', height: cr.height + 'px' });
    const ax = v!.ox + at[0] * G * s, ay = v!.oy + at[1] * G * s;
    const dx = (f.align === 'center' ? -tw / 2 : f.align === 'right' ? -tw : 0) - padL;
    const dy = -lh / 2;
    const rot = angle ? ` rotate(${-angle}deg)` : '';
    Object.assign(ta.style, {
      font, lineHeight: lh + 'px', textAlign: f.align, width: tw + 'px', height: lines.length * lh + 'px',
      paddingLeft: padL + 'px', paddingRight: padR + 'px',
      transform: `translate(${ax}px, ${ay}px) scale(${s})${rot} translate(${dx}px, ${dy}px)`,
    });
    const pad = 4 / s;
    Object.assign(frame.style, {
      width: w + 2 * pad + 'px', height: lines.length * lh + 2 * pad + 'px', borderWidth: 1 / s + 'px',
      transform: `translate(${ax}px, ${ay}px) scale(${s})${rot} translate(${dx - pad}px, ${dy - pad}px)`,
    });
    sz.textContent = String(f.size);
    bold.classList.toggle('on', f.bold);
    al.forEach((b, k) => b.classList.toggle('on', f.align === (['left', 'center', 'right'] as Align[])[k]));
    // the format bar above the box (below it near the top edge), kept inside the schematic
    const left = offX + ax + (angle ? 0 : dx) * s - 4, top = offY + ay + dy * s - 4;
    const bw = bar.offsetWidth, bh = bar.offsetHeight;
    const above = top - bh - 6;
    const below = offY + ay + (dy + lines.length * lh) * s + 8;
    bar.style.left = Math.max(4, Math.min(left, hr.width - bw - 4)) + 'px';
    bar.style.top = Math.max(4, Math.min(above >= 4 ? above : below, hr.height - bh - 4)) + 'px';
  }

  let raf = 0;
  const follow = () => { if (!v.host.isConnected) { finish(true); return; } layout(false); raf = requestAnimationFrame(follow); };

  let closed = false;
  function finish(commit: boolean) {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('mousedown', outside, true);
    window.removeEventListener('keydown', escAnywhere, true);
    clip.remove(); bar.remove();
    if (current === me) current = null;
    editingIdx = -1;
    unregister();
    if (commit) {
      // the note may have moved in the list since (an agent edit): find it again by identity
      const list = C.doc.peek().graphics || [];
      const i = idx >= 0 ? (list[idx] === was ? idx : list.indexOf(was!)) : -1;
      if (idx < 0 || i >= 0) {
        const ops = noteOps(i, i >= 0 ? was : null, at, ta.value.replace(/\s+$/, ''), f);
        if (i >= 0 && ops.length && ops[0].op !== 'del' && (at[0] !== at0[0] || at[1] !== at0[1])) ops.push({ op: 'set', id: graphicId(i), key: 'at', value: [at[0], at[1]] });
        if (ops.length) C.applyOps(ops, 'user', { summary: idx < 0 ? 'Added a text note' : ops[0].op === 'del' ? 'Removed an emptied text note' : 'Edited a text note' });
      }
    }
    v!.markDirty();
  }
  const me = { finish };
  current = me;
  editingIdx = idx;
  const unregister = registerInline(bar, () => finish(true));

  ta.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    else if (e.key === 'Tab') e.preventDefault();
  });
  ta.addEventListener('input', () => layout());
  // the wheel over the box zooms and pans the schematic as it does elsewhere (the box follows)
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    v.canvas.dispatchEvent(new WheelEvent('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, bubbles: true, cancelable: true }));
  };
  ta.addEventListener('wheel', wheel, { passive: false });
  bar.addEventListener('wheel', wheel, { passive: false });
  bar.addEventListener('mousedown', e => { e.stopPropagation(); if (e.target === bar) e.preventDefault(); });
  // a click elsewhere finishes the note; a click on the schematic only finishes it (it does not also select or place)
  const openedAt = performance.now();
  const outside = (e: MouseEvent) => {
    if (performance.now() - openedAt < 250) return;
    const t = e.target as Node;
    if (ta.contains(t) || bar.contains(t)) return;
    if (t === v.canvas) { e.preventDefault(); e.stopPropagation(); }
    finish(true);
  };
  const escAnywhere = (e: KeyboardEvent) => { if (e.key === 'Escape' && e.target !== ta) { e.preventDefault(); e.stopPropagation(); finish(false); } };
  window.addEventListener('keydown', escAnywhere, true);
  setTimeout(() => { if (!closed) window.addEventListener('mousedown', outside, true); });
  // leaving the field (Ctrl+S, a menu taking the focus) keeps the text: finish it; switching windows does not
  ta.addEventListener('blur', () => {
    if (closed || !document.hasFocus()) return;
    // the click that opened the editor focuses the canvas right after: take the focus back instead
    if (performance.now() - openedAt < 300) { setTimeout(() => { if (!closed) ta.focus(); }); return; }
    finish(true);
  });

  layout();
  v.markDirty();
  raf = requestAnimationFrame(follow);
  const focus = () => { ta.focus(); const n = ta.value.length; ta.setSelectionRange(n, n); };
  focus();
  // the canvas takes focus on mousedown after this runs: focus the field again
  setTimeout(() => { if (!closed && document.activeElement !== ta) focus(); });
  requestAnimationFrame(() => { if (!closed && document.activeElement !== ta) focus(); });
  return true;
}

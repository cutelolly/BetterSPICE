// In-canvas inline text editor (net label names, value edits, text, sheet names): replaces window.prompt.
// One editor at a time, positioned at host-relative CSS px, design tokens only. Enter applies, Esc cancels,
// clicking elsewhere cancels. A validator can reject the text with a message shown under the field.
import { parseEng } from '../engine/format';
import { tr } from '../i18n/tr';

export interface InlineAsk {
  /** caption above the field, e.g. "Net label name" or "R1 resistance" */
  label: string;
  value: string;
  placeholder?: string;
  /** shown under the field while there is no error, e.g. "Enter to place · Esc to cancel" */
  hint?: string;
  /** return an error message to keep the editor open, or null when the text is fine */
  validate?: (text: string) => string | null;
  onCommit: (text: string) => void;
  onCancel?: () => void;
  /** select the whole value on open (default true) */
  selectAll?: boolean;
  /** monospace / uppercase hints for names */
  kind?: 'name' | 'value' | 'text';
}

const STYLE = `
.bs-inline { position: absolute; z-index: 8; display: grid; gap: 4px; min-width: 180px; max-width: 320px; padding: 8px 10px 7px;
  background: var(--surface); border: 1px solid var(--accent); border-radius: var(--radius-surface, 2px);
  font-family: var(--font-sans); color: var(--text); }
.bs-inline label { font-size: 10px; font-weight: 500; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bs-inline input { width: 100%; height: 28px; padding: 0 8px; border: 1px solid var(--rule); border-radius: var(--radius-surface, 2px);
  background: var(--sch-bg, var(--surface)); color: var(--text); font: 600 13px var(--font-sans); outline: none; }
.bs-inline input:focus { border-color: var(--accent); }
.bs-inline input.bad { border-color: var(--danger); }
.bs-inline .msg { font-size: 11px; line-height: 1.3; color: var(--muted); overflow-wrap: anywhere; }
.bs-inline .msg.bad { color: var(--danger); }
`;

let open: { el: HTMLElement; cancel: () => void } | null = null;

export function inlineOpen(): boolean { return !!open; }
/** Another in-place editor (the text note editor) takes the one-editor slot: opening any inline editor closes it with
 *  `close`. Returns the call that frees the slot. */
export function registerInline(el: HTMLElement, close: () => void): () => void {
  closeInline();
  const me = { el, cancel: close };
  open = me;
  return () => { if (open === me) open = null; };
}
export function closeInline() { open?.cancel(); }

/** Open the inline editor at host-relative CSS px (x, y = the anchor point; the box goes below-right, clamped to the host). */
export function inlineEdit(host: HTMLElement, x: number, y: number, a: InlineAsk): HTMLInputElement {
  if (!document.getElementById('bs-inline-style')) {
    const st = document.createElement('style'); st.id = 'bs-inline-style'; st.textContent = STYLE; document.head.appendChild(st);
  }
  closeInline();
  const el = document.createElement('div');
  el.className = 'bs-inline';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', a.label);
  const lab = document.createElement('label');
  lab.textContent = a.label;
  const inp = document.createElement('input');
  inp.value = a.value; inp.spellcheck = false; inp.autocomplete = 'off';
  if (a.placeholder) inp.placeholder = a.placeholder;
  inp.setAttribute('aria-label', a.label);
  const msg = document.createElement('div');
  msg.className = 'msg';
  // 未单独提供提示时也走翻译，避免右键重命名/数值编辑框底部仍显示英文操作说明。
  const hint = a.hint ?? tr('Enter to apply · Esc to cancel');
  msg.textContent = hint;
  lab.htmlFor = inp.id = 'bs-inline-' + Math.random().toString(36).slice(2, 8);
  el.append(lab, inp, msg);
  host.appendChild(el);
  const hr = host.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight;
  el.style.left = Math.max(4, Math.min(x + 8, hr.width - w - 4)) + 'px';
  el.style.top = Math.max(4, Math.min(y + 8, hr.height - h - 4)) + 'px';

  let done = false;
  const finish = () => {
    done = true;
    window.removeEventListener('mousedown', outside, true);
    window.removeEventListener('keydown', escAnywhere, true);
    el.remove();
    if (open?.el === el) open = null;
  };
  const cancel = () => { if (done) return; finish(); a.onCancel?.(); };
  const commit = () => {
    if (done) return;
    const t = inp.value.trim();
    const err = a.validate ? a.validate(t) : (t ? null : 'Type a value or press Esc.');
    if (err) { msg.textContent = err; msg.classList.add('bad'); inp.classList.add('bad'); inp.focus(); return; }
    finish();
    a.onCommit(t);
  };
  const openedAt = performance.now();
  // the click that opened the editor may still deliver its mouse events: ignore them
  const outside = (e: MouseEvent) => { if (performance.now() - openedAt > 300 && !el.contains(e.target as Node)) cancel(); };
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    // one field: Tab stays in it (it walked out into the app, and Esc then no longer closed the pop-up)
    else if (e.key === 'Tab') e.preventDefault();
  });
  // Esc closes the pop-up wherever the focus went (a click on the app's chrome, a screen reader moving it)
  const escAnywhere = (e: KeyboardEvent) => { if (e.key === 'Escape' && !el.contains(e.target as Node)) { e.preventDefault(); e.stopPropagation(); cancel(); } };
  window.addEventListener('keydown', escAnywhere, true);
  inp.addEventListener('input', () => { if (msg.classList.contains('bad')) { msg.classList.remove('bad'); inp.classList.remove('bad'); msg.textContent = hint; } });
  el.addEventListener('mousedown', e => e.stopPropagation());
  setTimeout(() => { if (!done) window.addEventListener('mousedown', outside, true); });
  open = { el, cancel };
  const focus = () => { inp.focus(); if (a.selectAll !== false) inp.select(); };
  focus();
  // the canvas takes focus on mousedown after this runs: focus the field again
  setTimeout(() => { if (!done && document.activeElement !== inp) focus(); });
  requestAnimationFrame(() => { if (!done && document.activeElement !== inp) focus(); });
  return inp;
}

/** Validator for net / label names: no spaces, not empty. */
export function validName(t: string): string | null {
  // 名称校验会被网络标签、原理图页和域名等多个右键流程复用，统一返回当前语言的错误说明。
  if (!t) return tr('Type a name or press Esc.');
  if (/\s/.test(t)) return tr('Names cannot contain spaces. Use _ instead.');
  return null;
}

/** Next name after `name`: NET1 → NET2, OUT → OUT_2. */
export function nextName(name: string): string {
  const m = /^(.*?)(\d+)$/.exec(name);
  return m ? m[1] + (Number(m[2]) + 1) : name + '_2';
}

/** The schematic host (set by the editor) for asks that have no canvas position (menu commands). */
let defaultHost: HTMLElement | null = null;
export function setInlineHost(h: HTMLElement) { defaultHost = h; }
/** Inline editor near the top centre of the schematic; falls back to nothing when no editor is mounted. */
export function inlineAsk(a: InlineAsk, at?: [number, number]): boolean {
  const h = defaultHost && defaultHost.isConnected ? defaultHost : null;
  if (!h) return false;
  const r = h.getBoundingClientRect();
  inlineEdit(h, at ? at[0] : r.width / 2 - 120, at ? at[1] : 48, a);
  return true;
}

/** Text after the number a value may carry: a unit (or `unit`, the field's own). Anything else is a typo. */
const VALUE_UNIT = /^(Ω|ohms?|Hz|F|H|V|A|W|s|S|%|°C?|dB)?$/i;
/** A value the user typed (parseEng), refusing text after the number that is not a unit: "4k7x" or "1meter" used to be
 *  taken as 4.7 k and 1 m without a word. NaN when refused, so the field's own "not a number" message shows. */
export function parseValue(text: string, unit = ''): number {
  // the field's own unit first ("200m" in a field in metres is 200 metres, "200mm" is 200 m + m; "5N" is not 5 nano)
  let t = String(text ?? '').trim().replace(/\s+/g, '');
  if (unit && t.endsWith(unit)) t = t.slice(0, -unit.length);
  const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(?:[mM][eE][gG]|[TGMkKmuUnNpPfµμRr])?\d*(.*)$/.exec(t);
  if (!m) return NaN;
  const tail = m[1];
  return VALUE_UNIT.test(tail) || (!!unit && tail.toLowerCase() === unit.toLowerCase()) ? parseEng(t) : NaN;
}
